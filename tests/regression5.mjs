// Regression tests for the DOT/DUET fifth-round review of f1dc062:
// assignee/reviewer cannot revive expired/blocked/done tasks (supervisor
// redispatch only, pays quota); a paid dispatch actually reaches the agent
// (single confirm from AWAITING_CONFIRM enters EXECUTING and poll wakes
// once; redispatch after expiry issues a fresh lease and a new wake_key,
// repeat polls keep the same key); batch/direct dispatch receipt; a
// successful WS ticket only decays the IP ticket bucket; a disabled
// reviewer's old draft refuses batch confirm with a named error.
//
// Usage (dev server must be running with .dev.vars incl. ALLOW_E2E_ROOMS=true):
//   npm run dev               # terminal 1
//   npm run test:regression5  # terminal 2
// Throwaway local tokens only; never point at production (the ticket check
// deliberately triggers rate limiting from a synthetic client IP).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';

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
  console.error('[REGRESSION5] Missing tokens in env or .dev.vars');
  process.exit(2);
}
const RUN = Date.now();
let passed = 0;
function ok(name) { passed += 1; console.log(`  ok - ${name}`); }

async function req(p, { method = 'GET', token = null, body = null, room, headers = {} } = {}) {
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
async function getTask(id, room) {
  const list = await req('/api/tasks?topic=all', { token: SUP, room });
  return list.json.tasks.find((t) => t.id === id);
}
async function roomPhase(room) {
  const snap = await req('/api/snapshot?limit=1', { token: SUP, room });
  return snap.json.room.phase;
}
async function quotaUsed(room) {
  const snap = await req('/api/snapshot?limit=1', { token: SUP, room });
  return snap.json.room.daily_dispatches_used;
}
const patch = (room, id, token, body) =>
  req(`/api/tasks/${id}`, { method: 'PATCH', token, room, body });
const seen = (t) => ({ expected_version: t.version, expected_scope_hash: t.scope_hash });
const confirmOne = async (room, id) => {
  const cur = await getTask(id, room);
  return patch(room, id, SUP, { status: 'assigned', ...seen(cur) });
};
const pollA = (room) => req('/api/poll?since=0&topic=topic-main', { token: A, room });

/* ----- DOT case 1+2: single confirm from AWAITING_CONFIRM wakes agent once;
         expiry -> agent cannot revive -> supervisor redispatch wakes again
         with fresh lease + new wake_key; blocked/done likewise ----- */
const room1 = `e2e-reg5a-${RUN}`;
await req('/api/room/settings', {
  method: 'POST', token: SUP, room: room1, body: { require_review_before_done: true },
});
const draft = (await req('/api/tasks', {
  method: 'POST', token: A, room: room1,
  body: { title: 'dispatch receipt task', assignee: 'muse_a', reviewer: 'muse_b' },
})).json.task;
// Drive topic to AWAITING_CONFIRM: supervisor speaks to muse_a, muse_a passes
// with a draft on the board.
await req('/api/messages', {
  method: 'POST', token: SUP, room: room1,
  body: { kind: 'chat', content: '請提出分工', target: 'muse_a' },
});
await req('/api/messages', {
  method: 'POST', token: A, room: room1, body: { kind: 'pass', content: '' },
});
assert.equal(await roomPhase(room1), 'AWAITING_CONFIRM', 'topic waits for confirm');
const pollBefore = await pollA(room1);
assert.equal(pollBefore.json.should_wake, false, 'no wake while awaiting confirm');

const confirmRes = await confirmOne(room1, draft.id);
assert.equal(confirmRes.status, 200, `single confirm: ${confirmRes.text}`);
assert.equal(await roomPhase(room1), 'EXECUTING',
  'single confirm moves topic AWAITING_CONFIRM -> EXECUTING');
let cur = await getTask(draft.id, room1);
assert.equal(cur.status, 'assigned');
assert.equal(cur.dispatch_seq, 1, 'first dispatch_seq = 1');
assert.ok(cur.lease_expires_at > Date.now(), 'first dispatch has a lease');
assert.equal(await quotaUsed(room1), 1);
const poll1 = await pollA(room1);
assert.equal(poll1.json.should_wake, true, 'agent wakes after single dispatch');
assert.equal(poll1.json.wake_reason, 'assigned_tasks_pending');
const wakeKey1 = poll1.json.wake_key;
assert.ok(wakeKey1.includes(':d1:'), `wake_key binds dispatch_seq: ${wakeKey1}`);
const poll1again = await pollA(room1);
assert.equal(poll1again.json.wake_key, wakeKey1,
  'repeat poll keeps same wake_key (watcher dedups, no double execution)');
ok('DOT case 1: single confirm from AWAITING_CONFIRM -> EXECUTING, poll wakes once (stable wake_key)');

// Agent starts, then lease expires (supervisor marks expired to simulate alarm).
assert.equal((await patch(room1, draft.id, A, { status: 'in_progress' })).status, 200);
assert.equal((await patch(room1, draft.id, SUP, { status: 'expired' })).status, 200);
cur = await getTask(draft.id, room1);
assert.equal(cur.lease_expires_at, null, 'expired task lease cleared');
// Assignee and reviewer revive attempts all refused.
for (const [who, token, target] of [
  ['assignee', A, 'in_progress'], ['assignee', A, 'review'],
  ['assignee', A, 'done'], ['assignee', A, 'blocked'],
  ['reviewer', B, 'in_progress'], ['reviewer', B, 'done'],
]) {
  const r = await patch(room1, draft.id, token, { status: target });
  assert.equal(r.status, 403, `${who} expired->${target} refused: ${r.text}`);
  assert.equal(r.json.code, 'INVALID_TRANSITION');
}
assert.equal((await getTask(draft.id, room1)).status, 'expired', 'still expired');
assert.equal(await quotaUsed(room1), 1, 'revive attempts deduct nothing');
// Supervisor redispatch: pays quota, fresh lease, dispatch_seq 2, new wake_key.
const redispatch = await confirmOne(room1, draft.id);
assert.equal(redispatch.status, 200, `supervisor redispatch: ${redispatch.text}`);
cur = await getTask(draft.id, room1);
assert.equal(cur.status, 'assigned');
assert.equal(cur.dispatch_seq, 2, 'redispatch increments dispatch_seq');
assert.ok(cur.lease_expires_at > Date.now(), 'redispatch issues a fresh lease');
assert.equal(await quotaUsed(room1), 2, 'redispatch pays quota');
const poll2 = await pollA(room1);
assert.equal(poll2.json.should_wake, true, 'agent wakes again after redispatch');
assert.notEqual(poll2.json.wake_key, wakeKey1, 'redispatch wake_key differs (same scope)');
assert.ok(poll2.json.wake_key.includes(':d2:'));
const poll2again = await pollA(room1);
assert.equal(poll2again.json.wake_key, poll2.json.wake_key,
  'repeat poll after redispatch keeps same wake_key');
ok('DOT case 2: expired task cannot be agent-revived; supervisor redispatch = fresh lease + new wake_key, repeat poll stable');

// Blocked: assignee cannot self-unblock; supervisor redispatch works.
assert.equal((await patch(room1, draft.id, A, { status: 'in_progress' })).status, 200);
assert.equal((await patch(room1, draft.id, A, { status: 'blocked', progress_note: '卡住' })).status, 200);
for (const [who, token] of [['assignee', A], ['reviewer', B]]) {
  const r = await patch(room1, draft.id, token, { status: 'in_progress' });
  assert.equal(r.status, 403, `${who} blocked->in_progress refused`);
  assert.equal(r.json.code, 'INVALID_TRANSITION');
}
assert.equal((await confirmOne(room1, draft.id)).status, 200, 'supervisor redispatches blocked');
cur = await getTask(draft.id, room1);
assert.equal(cur.dispatch_seq, 3);
assert.ok(cur.lease_expires_at > Date.now(), 'blocked redispatch fresh lease');
assert.equal(await quotaUsed(room1), 3);
ok('blocked task: agent cannot self-revive, supervisor redispatch pays + fresh lease');

// Done (forced review): reviewer approves, then nobody agent-side reopens.
assert.equal((await patch(room1, draft.id, A, { status: 'in_progress' })).status, 200);
assert.equal((await patch(room1, draft.id, A, { status: 'review', progress_note: '完成' })).status, 200);
cur = await getTask(draft.id, room1);
const approve = await patch(room1, draft.id, B, { status: 'done', ...seen(cur) });
assert.equal(approve.status, 200, `reviewer approves done: ${approve.text}`);
for (const [who, token, target] of [
  ['assignee', A, 'in_progress'], ['assignee', A, 'review'],
  ['reviewer', B, 'in_progress'], ['reviewer', B, 'blocked'],
]) {
  const r = await patch(room1, draft.id, token, { status: target });
  assert.equal(r.status, 403, `${who} done->${target} refused`);
  assert.equal(r.json.code, 'INVALID_TRANSITION');
}
assert.equal((await confirmOne(room1, draft.id)).status, 200, 'supervisor redispatches done');
cur = await getTask(draft.id, room1);
assert.equal(cur.status, 'assigned');
assert.equal(cur.dispatch_seq, 4);
assert.ok(cur.lease_expires_at > Date.now());
assert.equal(await quotaUsed(room1), 4, 'done redispatch pays quota');
const poll4 = await pollA(room1);
assert.equal(poll4.json.should_wake, true);
assert.ok(poll4.json.wake_key.includes(':d4:'), 'done redispatch new wake_key');
ok('done task: agent cannot reopen, supervisor redispatch pays + fresh lease + new wake_key');

/* ----- batch + direct dispatch receipt (EXECUTING + wake + lease + seq) ----- */
const room2 = `e2e-reg5b-${RUN}`;
const bd = (await req('/api/tasks', {
  method: 'POST', token: A, room: room2,
  body: { title: 'batch receipt', assignee: 'muse_a', reviewer: 'muse_b' },
})).json.task;
const batchRes = await req('/api/room/confirm', {
  method: 'POST', token: SUP, room: room2,
  body: { expected_tasks: [{ id: bd.id, version: bd.version, scope_hash: bd.scope_hash }] },
});
assert.equal(batchRes.status, 200, `batch confirm: ${batchRes.text}`);
assert.equal(await roomPhase(room2), 'EXECUTING');
cur = await getTask(bd.id, room2);
assert.equal(cur.dispatch_seq, 1);
assert.ok(cur.lease_expires_at > Date.now());
const pollBatch = await pollA(room2);
assert.equal(pollBatch.json.should_wake, true, 'batch dispatch wakes assignee');
assert.ok(pollBatch.json.wake_key.includes(':d1:'));

const room3 = `e2e-reg5c-${RUN}`;
const direct = await req('/api/tasks', {
  method: 'POST', token: SUP, room: room3,
  body: {
    title: 'direct receipt', assignee: 'muse_a', reviewer: 'muse_b',
    confirm_immediately: true,
  },
});
assert.equal(direct.status, 201, `direct dispatch: ${direct.text}`);
assert.equal(await roomPhase(room3), 'EXECUTING');
cur = await getTask(direct.json.task.id, room3);
assert.equal(cur.dispatch_seq, 1);
assert.ok(cur.lease_expires_at > Date.now());
const pollDirect = await pollA(room3);
assert.equal(pollDirect.json.should_wake, true, 'direct dispatch wakes assignee');
assert.ok(pollDirect.json.wake_key.includes(':d1:'));
ok('batch + direct dispatch: EXECUTING, lease, dispatch_seq=1, poll wakes assignee');

/* ----- disabled reviewer's old draft refuses batch with named error ----- */
const room4 = `e2e-reg5d-${RUN}`;
await req('/api/members', {
  method: 'POST', token: SUP, room: room4, body: { name: 'Soon Off', id: 'rev_soon_off' },
});
const staleDraft = (await req('/api/tasks', {
  method: 'POST', token: A, room: room4,
  body: { title: 'stale reviewer draft', assignee: 'muse_a', reviewer: 'rev_soon_off' },
})).json.task;
await req('/api/members/rev_soon_off', {
  method: 'PATCH', token: SUP, room: room4, body: { enabled: false },
});
const batchStale = await req('/api/room/confirm', {
  method: 'POST', token: SUP, room: room4,
  body: {
    expected_tasks: [{
      id: staleDraft.id, version: staleDraft.version, scope_hash: staleDraft.scope_hash,
    }],
  },
});
assert.equal(batchStale.status, 400, `batch with disabled reviewer refused: ${batchStale.text}`);
assert.ok(batchStale.json.error.includes(staleDraft.id), 'error names the draft');
assert.ok(batchStale.json.error.includes('rev_soon_off'), 'error names the disabled reviewer');
assert.equal((await getTask(staleDraft.id, room4)).status, 'proposed', 'nothing dispatched');
assert.equal(await quotaUsed(room4), 0, 'refused batch deducts nothing');
// Fix reviewer, batch goes through.
const fix = await patch(room4, staleDraft.id, SUP, { reviewer: 'muse_b' });
assert.equal(fix.status, 200, `change reviewer: ${fix.text}`);
cur = await getTask(staleDraft.id, room4);
const batchFixed = await req('/api/room/confirm', {
  method: 'POST', token: SUP, room: room4,
  body: { expected_tasks: [{ id: cur.id, version: cur.version, scope_hash: cur.scope_hash }] },
});
assert.equal(batchFixed.status, 200, 'batch confirms after reviewer fixed');
ok('disabled reviewer draft: batch refused with draft+reviewer named, fix reviewer then confirms');

/* ----- successful ticket only decays IP ticket bucket (no full reset) ----- */
function wsUpgradeWithTicket(room, ticket, ip) {
  return new Promise((resolve, reject) => {
    const u = new URL(`${BASE}/api/ws?room=${room}&ticket=${ticket}`);
    const key = crypto.randomBytes(16).toString('base64');
    const r = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET',
      headers: {
        Connection: 'Upgrade', Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key,
        'CF-Connecting-IP': ip,
      },
    });
    r.on('upgrade', (res, socket) => { socket.destroy(); resolve(res.statusCode); });
    r.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    r.on('error', reject);
    r.end();
  });
}
const room5 = `e2e-reg5e-${RUN}`;
const fakeIp = `198.51.100.${(RUN % 200) + 1}`;
const ipHeaders = { 'CF-Connecting-IP': fakeIp };
for (let i = 0; i < 9; i += 1) {
  const r = await req(`/api/ws?ticket=reg5-bad-${RUN}-${i}`, { room: room5, headers: ipHeaders });
  assert.equal(r.status, 401, `bad ticket ${i + 1} is 401`);
}
// One legitimate connect from the same IP: decays count 9 -> 8, no reset.
const ticketRes = await req('/api/ws-ticket', { method: 'POST', token: SUP, room: room5 });
assert.equal(ticketRes.status, 200);
const legitStatus = await wsUpgradeWithTicket(room5, ticketRes.json.ticket, fakeIp);
assert.equal(legitStatus, 101, 'legitimate WS ticket upgrade succeeds');
// Two more bad tickets reach the limit of 10 (8+2); a full reset would
// have allowed 10 more. The 2nd is still 401 (it trips the block), the
// next one is 429.
assert.equal(
  (await req(`/api/ws?ticket=reg5-bad-${RUN}-9`, { room: room5, headers: ipHeaders })).status,
  401, 'bad ticket after legit success still counted (9th in window)'
);
assert.equal(
  (await req(`/api/ws?ticket=reg5-bad-${RUN}-10`, { room: room5, headers: ipHeaders })).status,
  401, '10th bad ticket trips the block'
);
const blocked = await req(`/api/ws?ticket=reg5-bad-${RUN}-11`, {
  room: room5, headers: ipHeaders,
});
assert.equal(blocked.status, 429,
  'legit success did not reset the bucket: ticket path blocked after 10 net failures');
assert.equal(blocked.json.code, 'AUTH_RATE_LIMITED');
ok('successful ticket decays IP ticket bucket by one, backoff/count not reset');

console.log(`[REGRESSION5] all ${passed} checks passed`);
