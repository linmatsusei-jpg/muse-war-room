// Regression tests for DUET's low-risk finding on ee57a73: dispatching
// while a topic is PAUSED silently switched it to EXECUTING, clearing the
// supervisor's pause. All dispatch entries (single confirm, redispatch,
// batch confirm, direct dispatch) must refuse with 409 TOPIC_PAUSED,
// deduct no quota, leave tasks untouched, and keep the topic PAUSED until
// the supervisor explicitly resumes it.
//
// Usage (dev server must be running with .dev.vars incl. ALLOW_E2E_ROOMS=true):
//   npm run dev               # terminal 1
//   npm run test:regression6  # terminal 2
// Throwaway local tokens only; never point at production.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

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
  console.error('[REGRESSION6] Missing tokens in env or .dev.vars');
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
  return { status: res.status, text, json };
}
async function listTasks(room) {
  const list = await req('/api/tasks?topic=all', { token: SUP, room });
  return list.json.tasks;
}
async function getTask(id, room) {
  return (await listTasks(room)).find((t) => t.id === id);
}
async function snapshot(room) {
  const snap = await req('/api/snapshot?limit=1', { token: SUP, room });
  return snap.json.room;
}
const patch = (room, id, token, body) =>
  req(`/api/tasks/${id}`, { method: 'PATCH', token, room, body });
const seen = (t) => ({ expected_version: t.version, expected_scope_hash: t.scope_hash });
const pause = (room) => req('/api/room/pause', { method: 'POST', token: SUP, room, body: {} });
const resume = (room) => req('/api/room/resume', { method: 'POST', token: SUP, room, body: {} });
function assertPausedRefusal(r, label) {
  assert.equal(r.status, 409, `${label} refused while PAUSED: ${r.text}`);
  assert.equal(r.json.code, 'TOPIC_PAUSED', `${label} code`);
}

/* ----- single confirm + batch + direct refused while PAUSED ----- */
const room1 = `e2e-reg6a-${RUN}`;
const draft = (await req('/api/tasks', {
  method: 'POST', token: A, room: room1,
  body: { title: 'paused single draft', assignee: 'muse_a', reviewer: 'muse_b' },
})).json.task;
assert.equal((await pause(room1)).status, 200);
assert.equal((await snapshot(room1)).phase, 'PAUSED');

const single = await patch(room1, draft.id, SUP, { status: 'assigned', ...seen(draft) });
assertPausedRefusal(single, 'single confirm');
let cur = await getTask(draft.id, room1);
assert.equal(cur.status, 'proposed', 'single confirm refusal leaves draft proposed');
assert.equal(cur.version, draft.version, 'single confirm refusal leaves version untouched');
assert.equal(cur.dispatch_seq, 0, 'single confirm refusal does not dispatch');
assert.equal((await snapshot(room1)).daily_dispatches_used, 0, 'no quota deducted');
assert.equal((await snapshot(room1)).phase, 'PAUSED', 'topic stays PAUSED after single confirm');
ok('PAUSED single confirm: 409 TOPIC_PAUSED, draft/quota/phase untouched');

const batch = await req('/api/room/confirm', {
  method: 'POST', token: SUP, room: room1,
  body: { expected_tasks: [{ id: draft.id, version: draft.version, scope_hash: draft.scope_hash }] },
});
assertPausedRefusal(batch, 'batch confirm');
cur = await getTask(draft.id, room1);
assert.equal(cur.status, 'proposed', 'batch refusal leaves draft proposed');
assert.equal(cur.version, draft.version, 'batch refusal leaves version untouched');
assert.equal((await snapshot(room1)).daily_dispatches_used, 0, 'batch refusal deducts nothing');
assert.equal((await snapshot(room1)).phase, 'PAUSED', 'topic stays PAUSED after batch confirm');
ok('PAUSED batch confirm: 409 TOPIC_PAUSED, draft/quota/phase untouched');

const beforeCount = (await listTasks(room1)).length;
const direct = await req('/api/tasks', {
  method: 'POST', token: SUP, room: room1,
  body: {
    title: 'paused direct dispatch', assignee: 'muse_a', reviewer: 'muse_b',
    confirm_immediately: true,
  },
});
assertPausedRefusal(direct, 'direct dispatch');
assert.equal((await listTasks(room1)).length, beforeCount, 'direct refusal creates no task');
assert.equal((await snapshot(room1)).daily_dispatches_used, 0, 'direct refusal deducts nothing');
assert.equal((await snapshot(room1)).phase, 'PAUSED', 'topic stays PAUSED after direct dispatch');
ok('PAUSED direct dispatch: 409 TOPIC_PAUSED, no task created, quota/phase untouched');

// Explicit resume re-enables dispatch.
assert.equal((await resume(room1)).status, 200);
assert.notEqual((await snapshot(room1)).phase, 'PAUSED', 'resume leaves PAUSED');
const confirmAfterResume = await patch(room1, draft.id, SUP, { status: 'assigned', ...seen(draft) });
assert.equal(confirmAfterResume.status, 200, `confirm after resume: ${confirmAfterResume.text}`);
cur = await getTask(draft.id, room1);
assert.equal(cur.status, 'assigned');
assert.equal(cur.dispatch_seq, 1);
assert.equal((await snapshot(room1)).daily_dispatches_used, 1, 'dispatch after resume pays quota');
assert.equal((await snapshot(room1)).phase, 'EXECUTING', 'dispatch after resume enters EXECUTING');
ok('after explicit resume, single confirm dispatches normally');

/* ----- redispatch refused while PAUSED ----- */
const room2 = `e2e-reg6b-${RUN}`;
const directOk = await req('/api/tasks', {
  method: 'POST', token: SUP, room: room2,
  body: {
    title: 'paused redispatch task', assignee: 'muse_a', reviewer: 'muse_b',
    confirm_immediately: true,
  },
});
assert.equal(directOk.status, 201, `direct dispatch setup: ${directOk.text}`);
const task2 = directOk.json.task;
assert.equal((await patch(room2, task2.id, SUP, { status: 'expired' })).status, 200);
cur = await getTask(task2.id, room2);
assert.equal(cur.status, 'expired');
assert.equal(cur.dispatch_seq, 1);
assert.equal((await snapshot(room2)).daily_dispatches_used, 1);

assert.equal((await pause(room2)).status, 200);
const redispatch = await patch(room2, task2.id, SUP, { status: 'assigned', ...seen(cur) });
assertPausedRefusal(redispatch, 'redispatch');
const afterRefusal = await getTask(task2.id, room2);
assert.equal(afterRefusal.status, 'expired', 'redispatch refusal leaves task expired');
assert.equal(afterRefusal.version, cur.version, 'redispatch refusal leaves version untouched');
assert.equal(afterRefusal.dispatch_seq, 1, 'redispatch refusal does not re-dispatch');
assert.equal(afterRefusal.lease_expires_at, null, 'redispatch refusal issues no lease');
assert.equal((await snapshot(room2)).daily_dispatches_used, 1, 'redispatch refusal deducts nothing');
assert.equal((await snapshot(room2)).phase, 'PAUSED', 'topic stays PAUSED after redispatch');
ok('PAUSED redispatch: 409 TOPIC_PAUSED, task/quota/phase untouched');

assert.equal((await resume(room2)).status, 200);
const redispatchAfterResume = await patch(room2, task2.id, SUP, {
  status: 'assigned', ...seen(afterRefusal),
});
assert.equal(redispatchAfterResume.status, 200, `redispatch after resume: ${redispatchAfterResume.text}`);
cur = await getTask(task2.id, room2);
assert.equal(cur.status, 'assigned');
assert.equal(cur.dispatch_seq, 2, 'redispatch after resume increments dispatch_seq');
assert.ok(cur.lease_expires_at > Date.now(), 'redispatch after resume issues fresh lease');
assert.equal((await snapshot(room2)).daily_dispatches_used, 2, 'redispatch after resume pays quota');
assert.equal((await snapshot(room2)).phase, 'EXECUTING');
ok('after explicit resume, redispatch dispatches normally');

/* ----- batch confirm works after resume ----- */
const room3 = `e2e-reg6c-${RUN}`;
const batchDraft = (await req('/api/tasks', {
  method: 'POST', token: A, room: room3,
  body: { title: 'paused batch draft', assignee: 'muse_a', reviewer: 'muse_b' },
})).json.task;
assert.equal((await pause(room3)).status, 200);
assertPausedRefusal(await req('/api/room/confirm', {
  method: 'POST', token: SUP, room: room3,
  body: {
    expected_tasks: [{
      id: batchDraft.id, version: batchDraft.version, scope_hash: batchDraft.scope_hash,
    }],
  },
}), 'batch confirm (room3)');
assert.equal((await resume(room3)).status, 200);
const batchAfterResume = await req('/api/room/confirm', {
  method: 'POST', token: SUP, room: room3,
  body: {
    expected_tasks: [{
      id: batchDraft.id, version: batchDraft.version, scope_hash: batchDraft.scope_hash,
    }],
  },
});
assert.equal(batchAfterResume.status, 200, `batch after resume: ${batchAfterResume.text}`);
cur = await getTask(batchDraft.id, room3);
assert.equal(cur.status, 'assigned');
assert.equal(cur.dispatch_seq, 1);
assert.equal((await snapshot(room3)).daily_dispatches_used, 1);
assert.equal((await snapshot(room3)).phase, 'EXECUTING');
ok('after explicit resume, batch confirm dispatches normally');

console.log(`[REGRESSION6] all ${passed} checks passed`);
