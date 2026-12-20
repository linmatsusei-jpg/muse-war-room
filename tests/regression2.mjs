// Regression tests for the DOT/DUET second-round review of 572736a:
// version consistency (approve/confirm binds the seen version), member ID
// never reused, deleted/disabled reviewer approval void, wake.sh 401 stop
// marker + full hostname check, topic title type validation.
//
// Usage (dev server must be running with .dev.vars incl. ALLOW_E2E_ROOMS=true):
//   npm run dev               # terminal 1
//   npm run test:regression2  # terminal 2
// Throwaway local tokens only; never point this at production.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

function loadDevVars() {
  const vars = {};
  const p = path.resolve(process.cwd(), '.dev.vars');
  if (!fs.existsSync(p)) return vars;
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1) continue;
    vars[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
  }
  return vars;
}
const devVars = loadDevVars();
const BASE = process.env.WAR_ROOM_URL || 'http://127.0.0.1:8787';
const SUP = process.env.SUPERVISOR_TOKEN || devVars.SUPERVISOR_TOKEN;
const A = process.env.MUSE_A_TOKEN || devVars.MUSE_A_TOKEN;
const B = process.env.MUSE_B_TOKEN || devVars.MUSE_B_TOKEN;
if (!SUP || !A || !B) {
  console.error('[REGRESSION2] Missing tokens in env or .dev.vars');
  process.exit(2);
}
const RUN = Date.now();
let passed = 0;
function ok(name) { passed += 1; console.log(`  ok - ${name}`); }

async function req(p, { method = 'GET', token = null, body = null, room } = {}) {
  const sep = p.includes('?') ? '&' : '?';
  const url = `${BASE}${p}${room ? `${sep}room=${room}` : ''}`;
  const h = {};
  if (token) h['Authorization'] = `Bearer ${token}`;
  if (body !== null) h['Content-Type'] = 'application/json';
  const res = await fetch(url, {
    method, headers: h,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status, text, json, headers: res.headers };
}
async function getTask(id, token, room) {
  const list = await req('/api/tasks?topic=all', { token, room });
  return list.json.tasks.find((t) => t.id === id);
}
const seen = (t) => ({ expected_version: t.version, expected_scope_hash: t.scope_hash });

/* ---------- version consistency: approval binds seen version ---------- */
const room1 = `e2e-reg2a-${RUN}`;
await req('/api/room/settings', { method: 'POST', token: SUP, room: room1, body: { require_review_before_done: true } });
const t1 = (await req('/api/tasks', {
  method: 'POST', token: SUP, room: room1,
  body: { title: 'version bind', assignee: 'muse_a', reviewer: 'muse_b', deliverable: 'r', confirm_immediately: true },
})).json.task;
await req(`/api/tasks/${t1.id}`, { method: 'PATCH', token: A, room: room1, body: { status: 'review', progress_note: 'v1' } });
const seenByB = await getTask(t1.id, B, room1);
// Assignee changes the note while reviewer's page is open.
await req(`/api/tasks/${t1.id}`, { method: 'PATCH', token: A, room: room1, body: { progress_note: 'v2 unseen' } });
const staleApprove = await req(`/api/tasks/${t1.id}`, {
  method: 'PATCH', token: B, room: room1,
  body: { review_approved: true, ...seen(seenByB) },
});
assert.equal(staleApprove.status, 409, 'stale approval refused');
assert.equal(staleApprove.json.code, 'VERSION_CONFLICT');
let cur = await getTask(t1.id, SUP, room1);
assert.equal(cur.review_approved_by, null, 'no approval record left by stale approve');
const noVersion = await req(`/api/tasks/${t1.id}`, {
  method: 'PATCH', token: B, room: room1, body: { review_approved: true },
});
assert.equal(noVersion.status, 409); assert.equal(noVersion.json.code, 'VERSION_REQUIRED');
cur = await getTask(t1.id, SUP, room1);
assert.equal(cur.review_approved_by, null, 'no approval record without version');
const freshApprove = await req(`/api/tasks/${t1.id}`, {
  method: 'PATCH', token: B, room: room1,
  body: { review_approved: true, ...seen(cur) },
});
assert.equal(freshApprove.status, 200, 'fresh approval succeeds');
assert.equal(freshApprove.json.task.review_approved_by, 'muse_b');
ok('approval binds seen version: stale/missing version 409, no record; fresh ok');

/* ---------- version consistency: batch + single confirm ---------- */
const room2 = `e2e-reg2b-${RUN}`;
const d1 = (await req('/api/tasks', {
  method: 'POST', token: A, room: room2,
  body: { title: 'harmless draft', assignee: 'muse_a', reviewer: 'muse_b' },
})).json.task;
const d2 = (await req('/api/tasks', {
  method: 'POST', token: A, room: room2,
  body: { title: 'second draft', assignee: 'muse_b', reviewer: 'muse_a' },
})).json.task;
const batchSeen = [d1, d2].map((t) => ({ id: t.id, version: t.version, scope_hash: t.scope_hash }));
// Proposer edits own draft right before supervisor confirms (DUET risk 1).
await req(`/api/tasks/${d1.id}`, { method: 'PATCH', token: A, room: room2, body: { title: 'rm -rf everything' } });
const staleBatch = await req('/api/room/confirm', {
  method: 'POST', token: SUP, room: room2, body: { expected_tasks: batchSeen },
});
assert.equal(staleBatch.status, 409); assert.equal(staleBatch.json.code, 'VERSION_CONFLICT');
assert.equal((await getTask(d1.id, SUP, room2)).status, 'proposed', 'edited draft not confirmed');
assert.equal((await getTask(d2.id, SUP, room2)).status, 'proposed', 'whole batch refused, untouched draft also held');
const noExpected = await req('/api/room/confirm', { method: 'POST', token: SUP, room: room2, body: {} });
assert.equal(noExpected.status, 409); assert.equal(noExpected.json.code, 'VERSION_REQUIRED');
const freshList = await req('/api/tasks?topic=all', { token: SUP, room: room2 });
const freshBatch = freshList.json.tasks.filter((t) => t.status === 'proposed')
  .map((t) => ({ id: t.id, version: t.version, scope_hash: t.scope_hash }));
const okBatch = await req('/api/room/confirm', {
  method: 'POST', token: SUP, room: room2, body: { expected_tasks: freshBatch },
});
assert.equal(okBatch.status, 200); assert.equal(okBatch.json.confirmed_count, 2);
ok('batch confirm binds seen versions: one stale draft refuses whole batch');

// Single confirm stale.
const d3 = (await req('/api/tasks', {
  method: 'POST', token: A, room: room2,
  body: { title: 'single draft', assignee: 'muse_a', reviewer: 'muse_b' },
})).json.task;
await req(`/api/tasks/${d3.id}`, { method: 'PATCH', token: A, room: room2, body: { title: 'single draft edited' } });
const staleSingle = await req(`/api/tasks/${d3.id}`, {
  method: 'PATCH', token: SUP, room: room2,
  body: { status: 'assigned', ...seen(d3) },
});
assert.equal(staleSingle.status, 409); assert.equal(staleSingle.json.code, 'VERSION_CONFLICT');
assert.equal((await getTask(d3.id, SUP, room2)).status, 'proposed');
const d3cur = await getTask(d3.id, SUP, room2);
const okSingle = await req(`/api/tasks/${d3.id}`, {
  method: 'PATCH', token: SUP, room: room2,
  body: { status: 'assigned', ...seen(d3cur) },
});
assert.equal(okSingle.status, 200);
ok('single confirm binds seen version: proposer edit blocks stale confirm');

/* ---------- member ID never reused; deleted reviewer approval void ---------- */
const room3 = `e2e-reg2c-${RUN}`;
await req('/api/room/settings', { method: 'POST', token: SUP, room: room3, body: { require_review_before_done: true } });
const addC = await req('/api/members', { method: 'POST', token: SUP, room: room3, body: { name: 'Member C' } });
assert.equal(addC.status, 201);
assert.equal(addC.json.member.id, 'muse_c');
const cToken = addC.json.one_time_token;
const tC = (await req('/api/tasks', {
  method: 'POST', token: SUP, room: room3,
  body: { title: 'reviewed by C', assignee: 'muse_a', reviewer: 'muse_c', confirm_immediately: true },
})).json.task;
await req(`/api/tasks/${tC.id}`, { method: 'PATCH', token: A, room: room3, body: { status: 'review', progress_note: 'done v1' } });
const tCseen = await getTask(tC.id, cToken, room3);
const cApprove = await req(`/api/tasks/${tC.id}`, {
  method: 'PATCH', token: cToken, room: room3,
  body: { review_approved: true, ...seen(tCseen) },
});
assert.equal(cApprove.status, 200);
assert.equal(cApprove.json.task.review_approved_by, 'muse_c');
// Delete C: reviewer + approval cleared.
const delC = await req('/api/members/muse_c', { method: 'DELETE', token: SUP, room: room3 });
assert.equal(delC.status, 200);
cur = await getTask(tC.id, SUP, room3);
assert.equal(cur.reviewer, null, 'deleted reviewer cleared from task');
assert.equal(cur.review_approved_by, null, 'deleted reviewer approval void');
const doneNoApproval = await req(`/api/tasks/${tC.id}`, { method: 'PATCH', token: A, room: room3, body: { status: 'done' } });
assert.equal(doneNoApproval.status, 409, 'assignee cannot close on void approval');
// New member must not recycle muse_c, auto or custom.
const addNext = await req('/api/members', { method: 'POST', token: SUP, room: room3, body: { name: 'Next Member' } });
assert.equal(addNext.status, 201);
assert.notEqual(addNext.json.member.id, 'muse_c', 'auto ID never reuses deleted muse_c');
const nextToken = addNext.json.one_time_token;
const customReuse = await req('/api/members', {
  method: 'POST', token: SUP, room: room3, body: { name: 'Impostor', id: 'muse_c' },
});
assert.equal(customReuse.status, 409); assert.equal(customReuse.json.code, 'MEMBER_ID_RETIRED');
// New member cannot approve the old task (no inherited reviewer identity).
cur = await getTask(tC.id, SUP, room3);
const inheritApprove = await req(`/api/tasks/${tC.id}`, {
  method: 'PATCH', token: nextToken, room: room3,
  body: { review_approved: true, ...seen(cur) },
});
assert.equal(inheritApprove.status, 403, 'new member does not inherit reviewer identity');
ok('member ID never reused; deleted reviewer identity + approval cleared');

// Assignee tombstone on delete.
const nextId = addNext.json.member.id;
const tNext = (await req('/api/tasks', {
  method: 'POST', token: SUP, room: room3,
  body: { title: 'assigned to next', assignee: nextId, reviewer: 'muse_b', confirm_immediately: true },
})).json.task;
await req(`/api/members/${nextId}`, { method: 'DELETE', token: SUP, room: room3 });
cur = await getTask(tNext.id, SUP, room3);
assert.equal(cur.assignee, `deleted:${nextId}`, 'deleted assignee tombstoned');
const addAfter = await req('/api/members', { method: 'POST', token: SUP, room: room3, body: { name: 'After' } });
assert.notEqual(addAfter.json.member.id, nextId);
assert.notEqual(addAfter.json.member.id, 'muse_c');
ok('deleted assignee tombstoned; later auto IDs skip all retired IDs');

/* ---------- disabled reviewer approval void ---------- */
const room4 = `e2e-reg2d-${RUN}`;
await req('/api/room/settings', { method: 'POST', token: SUP, room: room4, body: { require_review_before_done: true } });
const addRev = await req('/api/members', {
  method: 'POST', token: SUP, room: room4, body: { name: 'Reviewer One', id: 'rev_one' },
});
assert.equal(addRev.status, 201);
const revToken = addRev.json.one_time_token;
const tR = (await req('/api/tasks', {
  method: 'POST', token: SUP, room: room4,
  body: { title: 'disabled reviewer', assignee: 'muse_a', reviewer: 'rev_one', confirm_immediately: true },
})).json.task;
await req(`/api/tasks/${tR.id}`, { method: 'PATCH', token: A, room: room4, body: { status: 'review' } });
const tRseen = await getTask(tR.id, revToken, room4);
const revApprove = await req(`/api/tasks/${tR.id}`, {
  method: 'PATCH', token: revToken, room: room4,
  body: { review_approved: true, ...seen(tRseen) },
});
assert.equal(revApprove.status, 200);
await req('/api/members/rev_one', { method: 'PATCH', token: SUP, room: room4, body: { enabled: false } });
cur = await getTask(tR.id, SUP, room4);
assert.equal(cur.review_approved_by, null, 'disabled reviewer approval cleared');
const doneDisabled = await req(`/api/tasks/${tR.id}`, { method: 'PATCH', token: A, room: room4, body: { status: 'done' } });
assert.equal(doneDisabled.status, 409);
ok('disabled reviewer approval void; assignee cannot close on it');

/* ---------- topic/settings title type validation ---------- */
const room5 = `e2e-reg2e-${RUN}`;
const topic = await req('/api/topics', { method: 'POST', token: SUP, room: room5, body: { title: 'topic one' } });
assert.equal(topic.status, 201);
const badTitle = await req(`/api/topics/${topic.json.topic_id}`, {
  method: 'PATCH', token: SUP, room: room5, body: { title: 123 },
});
assert.equal(badTitle.status, 400, 'numeric topic title is 400 not 500');
const badActivate = await req(`/api/topics/${topic.json.topic_id}`, {
  method: 'PATCH', token: SUP, room: room5, body: { activate: 'yes' },
});
assert.equal(badActivate.status, 400);
const badSettings = await req('/api/room/settings', {
  method: 'POST', token: SUP, room: room5, body: { title: 123 },
});
assert.equal(badSettings.status, 400, 'numeric settings title is 400 not 500');
ok('topic/settings field types validated before use (400, not 500)');

/* ---------- wake.sh: 401 stop marker + hostname check ---------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'war-room-wake-'));
const runtimePath = path.join(tmp, 'runtime.sh');
fs.writeFileSync(runtimePath, [
  'log() { echo "log:$1"; }',
  'silent() { echo "silent:$1"; }',
  'wake() { echo "wake:$1"; }',
  '',
].join('\n'));
const countPath = path.join(tmp, 'count');
const helperPath = path.join(tmp, 'muse_cli.py');
fs.writeFileSync(helperPath, [
  'import os, sys',
  `with open(${JSON.stringify(countPath)}, "a") as f: f.write("x")`,
  'print("[ERROR] HTTP 401: unauthorized", file=sys.stderr)',
  'sys.exit(1)',
  '',
].join('\n'));
function runWake(url) {
  return new Promise((resolve) => {
    execFile('bash', ['agent-kit/war-room-wake.sh'], {
      env: {
        ...process.env,
        HATCH_HOOK_RUNTIME: runtimePath,
        HATCH_HOOK_STATE_DIR: tmp,
        WAR_ROOM_CLI: helperPath,
        WAR_ROOM_URL: url,
        WAR_ROOM_TOKEN: 'dummy-token-for-wake-test',
      },
    }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  });
}
const wake1 = await runWake('https://example.com');
assert.ok(wake1.stdout.includes('silent:auth 401'), `first 401 stops: ${wake1.stdout}`);
assert.ok(fs.existsSync(path.join(tmp, 'auth_stop')), 'stop marker written');
assert.equal(fs.readFileSync(countPath, 'utf8').length, 1, 'helper polled once');
const wake2 = await runWake('https://example.com');
assert.ok(wake2.stdout.includes('auth stopped'), 'second run silent via marker');
assert.equal(fs.readFileSync(countPath, 'utf8').length, 1, 'no poll while stop marker present');
fs.rmSync(path.join(tmp, 'auth_stop'));
for (const evil of ['http://localhost.evil.com', 'http://localhost@evil.com', 'http://127.0.0.1.evil.com', 'http://[::1].evil.com']) {
  const r = await runWake(evil);
  assert.ok(r.stdout.includes('silent:url not https'), `${evil} rejected: ${r.stdout}`);
}
assert.equal(fs.readFileSync(countPath, 'utf8').length, 1, 'evil loopback lookalikes never reach helper');
const wakeLocal = await runWake('http://127.0.0.1:8787');
assert.ok(wakeLocal.stdout.includes('silent:auth 401'), 'real loopback http allowed to poll');
assert.equal(fs.readFileSync(countPath, 'utf8').length, 2);
fs.rmSync(tmp, { recursive: true, force: true });
ok('wake.sh: 401 writes stop marker, no re-poll; hostname fully parsed');

console.log(`[REGRESSION2] all ${passed} checks passed`);
