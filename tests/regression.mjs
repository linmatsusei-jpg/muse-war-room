// Regression tests for the DOT/DUET review findings on f37dcbd:
// review approval split, draft ownership, WS-ticket rate limiting,
// reviewer validation, proposed_tasks type validation (no half-writes),
// agent-kit redirect refusal + watcher 401 stop, export truncation true path.
//
// Usage (dev server must be running with .dev.vars incl. ALLOW_E2E_ROOMS=true):
//   npm run dev              # terminal 1
//   npm run test:regression  # terminal 2
// Throwaway local tokens only; never point this at production.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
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
  console.error('[REGRESSION] Missing tokens in env or .dev.vars');
  process.exit(2);
}
const RUN = Date.now();
let passed = 0;
function ok(name) { passed += 1; console.log(`  ok - ${name}`); }

async function req(p, { method = 'GET', token = null, body = null, headers = {}, room } = {}) {
  const sep = p.includes('?') ? '&' : '?';
  const url = `${BASE}${p}${room ? `${sep}room=${room}` : ''}`;
  const h = { ...headers };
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

async function approveSeen(id, token, room, extra = {}) {
  const list = await req('/api/tasks?topic=all', { token, room });
  const t = list.json.tasks.find((x) => x.id === id);
  return req(`/api/tasks/${id}`, { method: 'PATCH', token, room,
    body: { review_approved: true, expected_version: t.version, expected_scope_hash: t.scope_hash, ...extra } });
}
async function patchSeen(id, token, room, body) {
  const list = await req('/api/tasks?topic=all', { token, room });
  const t = list.json.tasks.find((x) => x.id === id);
  return req(`/api/tasks/${id}`, { method: 'PATCH', token, room,
    body: { ...body, expected_version: t.version, expected_scope_hash: t.scope_hash } });
}

/* ---------- static checks ---------- */
const indexTs = fs.readFileSync('src/index.ts', 'utf8');
const headersFile = fs.readFileSync('public/_headers', 'utf8');
const appJs = fs.readFileSync('public/app.js', 'utf8');
const readmes = fs.readFileSync('README.md', 'utf8') + fs.readFileSync('README.en.md', 'utf8');
const wakeSh = fs.readFileSync('agent-kit/war-room-wake.sh', 'utf8');
// Share package excludes internal HANDOFF_*.md; check them only if present.
const handoffs = ['agent-kit/HANDOFF_MUSE_A.md', 'agent-kit/HANDOFF_MUSE_B.md']
  .filter((f) => fs.existsSync(f))
  .map((f) => fs.readFileSync(f, 'utf8'))
  .join('');

assert.ok(headersFile.includes("connect-src 'self';"), 'CSP connect-src narrowed to self (assets)');
assert.ok(indexTs.includes("connect-src 'self';"), 'CSP connect-src narrowed to self (API)');
assert.ok(!headersFile.includes('ws: wss:') && !indexTs.includes('ws: wss:'), 'no broad ws:/wss: CSP');
ok('CSP connect-src is self only');

assert.ok(!readmes.includes('deploy.workers.cloudflare.com'), 'no unpinned upstream deploy button');
assert.ok(!readmes.includes('github.com/cheletomaleche/muse-war-room.git'), 'no unpinned upstream clone');
assert.ok(appJs.includes('agent-kit/muse_watcher.py'), 'onboarding hash list includes muse_watcher.py');
assert.ok(readmes.includes('agent-kit/muse_watcher.py'), 'README hash list includes muse_watcher.py');
ok('deploy/onboarding pinned to audited fork; watcher hash listed');

assert.ok(!wakeSh.includes('warroom.py'), 'wake script has no unverified fallback helper');
assert.ok(wakeSh.includes('url_is_allowed'), 'wake script parses URL hostname');
assert.ok(wakeSh.includes('auth_stop'), 'wake script writes 401 stop marker');
assert.ok(!handoffs || handoffs.includes('提示詞注入'), 'handoffs document prompt-injection boundary');
assert.ok(indexTs.includes('parsedOrigin !== url.origin'), 'Access compares full origin');
assert.ok(indexTs.includes('!origin ||'), 'Access rejects missing Origin');
ok('wake fallback removed; injection boundary + Access origin documented in code');

/* ---------- reviewer validation ---------- */
const room1 = `e2e-reg1-${RUN}`;
for (const [label, reviewer] of [
  ['self-review', 'muse_a'],
  ['unknown-member', 'nobody_here'],
  ['too-long', 'x'.repeat(200_000)],
  ['wrong-type', 42],
]) {
  const r = await req('/api/tasks', {
    method: 'POST', token: SUP, room: room1,
    body: { title: `bad reviewer ${label}`, assignee: 'muse_a', reviewer },
  });
  assert.equal(r.status, 400, `${label} reviewer rejected`);
  assert.ok(['INVALID_REVIEWER', 'FIELD_TOO_LONG'].includes(r.json.code), `${label} code`);
}
ok('reviewer validation: self/unknown/too-long/wrong-type rejected');

/* ---------- proposed_tasks type validation, no half-writes ---------- */
const before = await req('/api/snapshot?limit=10', { token: SUP, room: room1 });
const msgBefore = before.json.messages.length;
const taskBefore = before.json.tasks.length;
for (const [label, proposed] of [
  ['not-array', 'nope'],
  ['entry-not-object', ['nope']],
  ['title-wrong-type', [{ title: 123, assignee: 'muse_a' }]],
  ['desc-wrong-type', [{ title: 't', assignee: 'muse_a', description: { x: 1 } }]],
  ['assignee-unknown', [{ title: 't', assignee: 'ghost' }]],
  ['reviewer-self', [{ title: 't', assignee: 'muse_a', reviewer: 'muse_a' }]],
  ['second-entry-bad', [
    { title: 'good', assignee: 'muse_a', reviewer: 'muse_b' },
    { title: 'bad', assignee: 'muse_a', reviewer: 'muse_a' },
  ]],
]) {
  const r = await req('/api/messages', {
    method: 'POST', token: A, room: room1,
    body: { content: `bad proposed ${label}`, kind: 'proposal', proposed_tasks: proposed },
  });
  assert.equal(r.status, 400, `${label} proposed_tasks rejected with 400`);
}
const after = await req('/api/snapshot?limit=10', { token: SUP, room: room1 });
assert.equal(after.json.messages.length, msgBefore, 'no message left behind by bad proposed_tasks');
assert.equal(after.json.tasks.length, taskBefore, 'no task left behind by bad proposed_tasks');
ok('proposed_tasks fully validated before write; no half-written data');

/* ---------- draft ownership + dispatch_only ---------- */
const draft = await req('/api/tasks', {
  method: 'POST', token: A, room: room1,
  body: { title: 'A draft', description: 'd', assignee: 'muse_a', reviewer: 'muse_b' },
});
assert.equal(draft.status, 201);
const draftId = draft.json.task.id;
const steal = await req(`/api/tasks/${draftId}`, {
  method: 'PATCH', token: B, room: room1, body: { title: 'B rewrote this' },
});
assert.equal(steal.status, 403); assert.equal(steal.json.code, 'DRAFT_FORBIDDEN');
const ownEdit = await req(`/api/tasks/${draftId}`, {
  method: 'PATCH', token: A, room: room1, body: { title: 'A draft v2' },
});
assert.equal(ownEdit.status, 200);
await req('/api/room/settings', { method: 'POST', token: SUP, room: room1, body: { mode: 'dispatch_only' } });
const dispatchDraft = await req(`/api/tasks/${draftId}`, {
  method: 'PATCH', token: A, room: room1, body: { title: 'A draft v3' },
});
assert.equal(dispatchDraft.status, 403); assert.equal(dispatchDraft.json.code, 'DISPATCH_ONLY');
await req('/api/room/settings', { method: 'POST', token: SUP, room: room1, body: { mode: 'discuss_and_dispatch' } });
ok('draft ownership enforced; dispatch_only members cannot touch drafts');

/* ---------- review approval split ---------- */
const room2 = `e2e-reg2-${RUN}`;
await req('/api/room/settings', { method: 'POST', token: SUP, room: room2, body: { require_review_before_done: true } });
const t1 = (await req('/api/tasks', {
  method: 'POST', token: SUP, room: room2,
  body: { title: 'approval flow', assignee: 'muse_a', reviewer: 'muse_b', deliverable: 'report', confirm_immediately: true },
})).json.task;
await req(`/api/tasks/${t1.id}`, { method: 'PATCH', token: A, room: room2, body: { status: 'in_progress' } });
const jump = await req(`/api/tasks/${t1.id}`, { method: 'PATCH', token: A, room: room2, body: { status: 'done' } });
assert.equal(jump.status, 409); assert.equal(jump.json.code, 'REVIEW_REQUIRED');
await req(`/api/tasks/${t1.id}`, { method: 'PATCH', token: A, room: room2, body: { status: 'review', progress_note: 'v1 done' } });
const selfDone = await req(`/api/tasks/${t1.id}`, { method: 'PATCH', token: A, room: room2, body: { status: 'done' } });
assert.equal(selfDone.status, 409); assert.equal(selfDone.json.code, 'REVIEW_APPROVAL_REQUIRED');
const selfApprove = await req(`/api/tasks/${t1.id}`, { method: 'PATCH', token: A, room: room2, body: { review_approved: true } });
assert.equal(selfApprove.status, 403); assert.equal(selfApprove.json.code, 'REVIEW_FORBIDDEN');
const approved = await approveSeen(t1.id, B, room2);
assert.equal(approved.status, 200);
assert.equal(approved.json.task.review_approved_by, 'muse_b');
assert.equal(approved.json.task.review_approved_scope_hash, approved.json.task.scope_hash);
assert.ok(approved.json.task.review_approved_version_hash, 'approval bound to version hash');
// Assignee changing the progress note after approval invalidates it.
const noteChange = await req(`/api/tasks/${t1.id}`, { method: 'PATCH', token: A, room: room2, body: { progress_note: 'v2 changed after approval' } });
assert.equal(noteChange.json.task.review_approved_by, null, 'note change clears approval');
const doneAfterChange = await req(`/api/tasks/${t1.id}`, { method: 'PATCH', token: A, room: room2, body: { status: 'done' } });
assert.equal(doneAfterChange.status, 409);
await approveSeen(t1.id, B, room2);
const doneOk = await req(`/api/tasks/${t1.id}`, { method: 'PATCH', token: A, room: room2, body: { status: 'done' } });
assert.equal(doneOk.status, 200); assert.equal(doneOk.json.task.status, 'done');
ok('submit != approve: self-approval blocked, approval bound to scope+version, change forces re-review');

// Reviewer empty -> supervisor is the approver; assignee still cannot self-close.
const t2 = (await req('/api/tasks', {
  method: 'POST', token: SUP, room: room2,
  body: { title: 'no reviewer', assignee: 'muse_a', reviewer: null, confirm_immediately: true },
})).json.task;
await req(`/api/tasks/${t2.id}`, { method: 'PATCH', token: A, room: room2, body: { status: 'review' } });
const noReviewerSelf = await req(`/api/tasks/${t2.id}`, { method: 'PATCH', token: A, room: room2, body: { status: 'done' } });
assert.equal(noReviewerSelf.status, 409);
const supDone = await patchSeen(t2.id, SUP, room2, { status: 'done' });
assert.equal(supDone.status, 200);
assert.equal(supDone.json.task.review_approved_by, 'supervisor');
ok('empty reviewer: supervisor approves, assignee cannot self-close');

// Scope change after approval clears approval and confirmation.
const t3 = (await req('/api/tasks', {
  method: 'POST', token: SUP, room: room2,
  body: { title: 'scope change', description: 'orig', assignee: 'muse_a', reviewer: 'muse_b', confirm_immediately: true },
})).json.task;
await req(`/api/tasks/${t3.id}`, { method: 'PATCH', token: A, room: room2, body: { status: 'review' } });
await approveSeen(t3.id, B, room2);
const scopeEdit = await req(`/api/tasks/${t3.id}`, { method: 'PATCH', token: SUP, room: room2, body: { description: 'expanded' } });
assert.equal(scopeEdit.json.scope_invalidated, true);
assert.equal(scopeEdit.json.task.review_approved_by, null);
assert.equal(scopeEdit.json.task.status, 'proposed');
ok('scope change after approval invalidates approval + confirmation');

/* ---------- export truncation true paths (JSON messages + audit) ---------- */
const room3 = `e2e-reg3-${RUN}`;
for (let i = 0; i < 1001; i++) {
  const r = await req('/api/messages', {
    method: 'POST', token: SUP, room: room3,
    body: { content: `seed ${i}`, client_msg_id: `seed-${RUN}-${i}` },
  });
  assert.equal(r.status, 200, `seed message ${i}`);
}
const exp3 = await req('/api/export', { token: SUP, room: room3 });
assert.equal(exp3.json.truncated.messages, true, 'JSON export flags message truncation');
assert.equal(exp3.json.truncated.returned.messages, 1000);
assert.ok(exp3.json.truncated.totals.messages >= 1001);
const conv3 = await req('/api/export/conversation?format=md', { token: SUP, room: room3 });
assert.equal(conv3.headers.get('x-export-truncated'), '0', 'conversation under 10000 not truncated');
ok('export truncation true path: JSON messages >1000 flagged');

const room4 = `e2e-reg4-${RUN}`;
for (let i = 0; i < 51; i++) {
  const r = await req('/api/messages', {
    method: 'POST', token: SUP, room: room4,
    body: {
      content: `audit seed ${i}`, kind: 'proposal', client_msg_id: `audit-${RUN}-${i}`,
      proposed_tasks: Array.from({ length: 10 }, (_, j) => ({
        title: `seed task ${i}-${j}`, assignee: 'muse_a', reviewer: 'muse_b',
      })),
    },
  });
  assert.equal(r.status, 200, `audit seed ${i}`);
}
const exp4 = await req('/api/export', { token: SUP, room: room4 });
assert.equal(exp4.json.truncated.audit_events, true, 'JSON export flags audit truncation');
assert.equal(exp4.json.truncated.returned.audit_events, 500);
assert.ok(exp4.json.truncated.totals.audit_events > 500);
ok('export truncation true path: JSON audit >500 flagged');

/* ---------- agent-kit redirect refusal + watcher 401 stop ---------- */
function runPython(script, args, env) {
  return new Promise((resolve) => {
    execFile('python3', [script, ...args], { env: { ...process.env, ...env } }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  });
}
let targetHits = 0;
const redirectServer = http.createServer((reqRes, res) => {
  if (reqRes.url.startsWith('/target')) { targetHits += 1; res.writeHead(200); res.end('{}'); return; }
  res.writeHead(302, { Location: '/target' }); res.end();
});
await new Promise((r) => redirectServer.listen(0, '127.0.0.1', r));
const redirectPort = redirectServer.address().port;
const cliRes = await runPython('agent-kit/muse_cli.py', ['poll', '--since', '0'], {
  WAR_ROOM_URL: `http://127.0.0.1:${redirectPort}`,
  WAR_ROOM_TOKEN: 'dummy-token-for-redirect-test-0123456789',
});
redirectServer.close();
assert.equal(cliRes.code, 1, 'CLI fails on redirect instead of following');
assert.ok(cliRes.stderr.includes('302'), 'CLI reports redirect status');
assert.equal(targetHits, 0, 'redirect target never receives the token');
ok('agent-kit refuses redirects (token never carried to new host)');

let pollHits = 0;
const authServer = http.createServer((reqRes, res) => {
  pollHits += 1;
  res.writeHead(401, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: false, code: 'UNAUTHORIZED' }));
});
await new Promise((r) => authServer.listen(0, '127.0.0.1', r));
const authPort = authServer.address().port;
const watcherRes = await runPython('agent-kit/muse_watcher.py', ['--once', '--state-file', `/tmp/war-room-watcher-state-${RUN}.json`], {
  WAR_ROOM_URL: `http://127.0.0.1:${authPort}`,
  WAR_ROOM_TOKEN: 'dummy-token-for-watcher-test-0123456789',
});
authServer.close();
assert.equal(watcherRes.code, 3, 'watcher exits 3 on 401');
assert.equal(pollHits, 1, 'watcher does not retry after 401');
ok('watcher stops on 401 instead of feeding the IP rate-limit bucket');

/* ---------- WS ticket: ticket-only auth + rate limiting (runs last) ---------- */
const room5 = `e2e-reg5-${RUN}`;
const ticketRes = await req('/api/ws-ticket', { method: 'POST', token: SUP, room: room5 });
assert.equal(ticketRes.status, 200);
const legit = await req(`/api/ws?ticket=${ticketRes.json.ticket}`, { room: room5 });
assert.equal(legit.status, 426, 'valid ticket reaches upgrade check');
const reuse = await req(`/api/ws?ticket=${ticketRes.json.ticket}`, { room: room5 });
assert.equal(reuse.status, 401, 'ticket is single-use');
const badTicket = 'deadbeef'.repeat(6);
for (let i = 0; i < 5; i++) {
  // Even with a VALID supervisor token attached, a bad ticket is 401:
  // ticket-only auth, no token oracle, and failures count toward limiting.
  const r = await req(`/api/ws?ticket=${badTicket}`, { token: SUP, room: room5 });
  assert.equal(r.status, 401, `bad ticket attempt ${i + 1} is 401 (not 426)`);
}
const blocked = await req(`/api/ws?ticket=${badTicket}`, { token: SUP, room: room5 });
assert.equal(blocked.status, 429, 'bad-ticket attempts are rate limited');
assert.equal(blocked.json.code, 'AUTH_RATE_LIMITED');
const validStill = await req('/api/auth/check', { token: SUP, room: room5 });
assert.equal(validStill.status, 200, 'valid token auth unaffected');
ok('WS ticket is ticket-only, failures rate-limited, no status-code oracle');

console.log(`[REGRESSION] all ${passed} checks passed`);
