// Regression tests for DOT's findings on 8e57905: only explicit resume may
// leave PAUSED. Editing a confirmed task's scope while PAUSED must keep
// PAUSED (not AWAITING_CONFIRM); supervisor chat and /more must not clear
// the pause; dispatch phase switches (EXECUTING) commit in the same
// transaction as quota + task CAS + dispatch_seq + lease, so failures
// leave phase/quota/task all unchanged.
//
// Usage (dev server must be running with .dev.vars incl. ALLOW_E2E_ROOMS=true):
//   npm run dev               # terminal 1
//   npm run test:regression7  # terminal 2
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
  console.error('[REGRESSION7] Missing tokens in env or .dev.vars');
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
  return (await req('/api/tasks?topic=all', { token: SUP, room })).json.tasks;
}
async function getTask(id, room) {
  return (await listTasks(room)).find((t) => t.id === id);
}
async function snapshot(room) {
  return (await req('/api/snapshot?limit=1', { token: SUP, room })).json.room;
}
const patch = (room, id, token, body) =>
  req(`/api/tasks/${id}`, { method: 'PATCH', token, room, body });
const seen = (t) => ({ expected_version: t.version, expected_scope_hash: t.scope_hash });
const pause = (room) => req('/api/room/pause', { method: 'POST', token: SUP, room, body: {} });
const resume = (room) => req('/api/room/resume', { method: 'POST', token: SUP, room, body: {} });

/* ----- scope edit while PAUSED keeps PAUSED ----- */
const room1 = `e2e-reg7a-${RUN}`;
const direct = await req('/api/tasks', {
  method: 'POST', token: SUP, room: room1,
  body: {
    title: 'paused scope edit task', assignee: 'muse_a', reviewer: 'muse_b',
    confirm_immediately: true,
  },
});
assert.equal(direct.status, 201, `direct dispatch setup: ${direct.text}`);
const task1 = direct.json.task;
assert.equal((await snapshot(room1)).phase, 'EXECUTING', 'direct dispatch enters EXECUTING');
assert.equal((await snapshot(room1)).daily_dispatches_used, 1);

assert.equal((await pause(room1)).status, 200);
assert.equal((await snapshot(room1)).phase, 'PAUSED');

// Supervisor edits confirmed scope while paused: confirmation invalidates,
// task returns to draft, but phase must stay PAUSED.
const edit = await patch(room1, task1.id, SUP, { title: 'paused scope edit task v2' });
assert.equal(edit.status, 200, `scope edit while paused: ${edit.text}`);
assert.equal(edit.json.scope_invalidated, true, 'scope edit invalidates confirmation');
let cur = await getTask(task1.id, room1);
assert.equal(cur.status, 'proposed', 'scope edit returns task to draft');
assert.equal(cur.confirmed_by_supervisor, false);
assert.equal((await snapshot(room1)).phase, 'PAUSED',
  'scope edit while PAUSED keeps PAUSED (not AWAITING_CONFIRM)');
ok('PAUSED scope edit: confirmation invalidated, phase stays PAUSED');

// Supervisor chat while paused records but does not resume discussion.
const chat = await req('/api/messages', {
  method: 'POST', token: SUP, room: room1,
  body: { kind: 'chat', content: '暫停中留言', target: 'muse_a' },
});
assert.equal(chat.status, 200, `supervisor chat while paused: ${chat.text}`);
assert.equal((await snapshot(room1)).phase, 'PAUSED', 'supervisor chat keeps PAUSED');
ok('PAUSED supervisor chat: message recorded, phase stays PAUSED');

// /more while paused refuses and changes nothing.
const more = await req('/api/messages', {
  method: 'POST', token: SUP, room: room1,
  body: { kind: 'chat', content: '/more 4' },
});
assert.equal(more.status, 409, `/more while paused refused: ${more.text}`);
assert.equal(more.json.code, 'TOPIC_PAUSED');
assert.equal((await snapshot(room1)).phase, 'PAUSED', '/more keeps PAUSED');
ok('PAUSED /more: 409 TOPIC_PAUSED, phase unchanged');

// Dispatch still refused while paused, everything untouched.
const quotaBefore = (await snapshot(room1)).daily_dispatches_used;
const confirmPaused = await patch(room1, task1.id, SUP, { status: 'assigned', ...seen(cur) });
assert.equal(confirmPaused.status, 409);
assert.equal(confirmPaused.json.code, 'TOPIC_PAUSED');
cur = await getTask(task1.id, room1);
assert.equal(cur.status, 'proposed');
assert.equal((await snapshot(room1)).daily_dispatches_used, quotaBefore, 'no quota deducted');
assert.equal((await snapshot(room1)).phase, 'PAUSED');
ok('PAUSED dispatch after scope edit: 409, quota/task/phase untouched');

// Explicit resume, then dispatch switches to EXECUTING and pays quota.
assert.equal((await resume(room1)).status, 200);
assert.notEqual((await snapshot(room1)).phase, 'PAUSED');
const confirm = await patch(room1, task1.id, SUP, { status: 'assigned', ...seen(cur) });
assert.equal(confirm.status, 200, `confirm after resume: ${confirm.text}`);
cur = await getTask(task1.id, room1);
assert.equal(cur.status, 'assigned');
assert.equal((await snapshot(room1)).phase, 'EXECUTING', 'dispatch after resume -> EXECUTING');
assert.equal((await snapshot(room1)).daily_dispatches_used, quotaBefore + 1);
ok('after explicit resume, dispatch enters EXECUTING and pays quota');

/* ----- dispatch failure leaves phase/quota/task unchanged (atomic) ----- */
const room2 = `e2e-reg7b-${RUN}`;
await req('/api/room/settings', {
  method: 'POST', token: SUP, room: room2, body: { max_daily_dispatches: 1 },
});
const first = await req('/api/tasks', {
  method: 'POST', token: SUP, room: room2,
  body: {
    title: 'quota atomic first', assignee: 'muse_a', reviewer: 'muse_b',
    confirm_immediately: true,
  },
});
assert.equal(first.status, 201, `first direct: ${first.text}`);
assert.equal((await snapshot(room2)).phase, 'EXECUTING');
assert.equal((await snapshot(room2)).daily_dispatches_used, 1);
// Finish it so topic returns to IDLE, then a quota-failed dispatch must
// not switch phase back to EXECUTING nor create/deduct anything.
assert.equal(
  (await patch(room2, first.json.task.id, SUP, { status: 'done', ...seen(first.json.task) })).status,
  200
);
const phaseBeforeFail = (await snapshot(room2)).phase;
const countBefore = (await listTasks(room2)).length;
const failed = await req('/api/tasks', {
  method: 'POST', token: SUP, room: room2,
  body: {
    title: 'quota atomic second', assignee: 'muse_a', reviewer: 'muse_b',
    confirm_immediately: true,
  },
});
assert.equal(failed.status, 429, `quota-exhausted direct dispatch: ${failed.text}`);
assert.equal((await listTasks(room2)).length, countBefore, 'failed dispatch creates no task');
assert.equal((await snapshot(room2)).daily_dispatches_used, 1, 'failed dispatch deducts nothing');
assert.equal((await snapshot(room2)).phase, phaseBeforeFail,
  'failed dispatch leaves phase unchanged (phase switch is in the same transaction)');
ok('quota-failed dispatch: phase/quota/tasks all unchanged');

/* ----- batch dispatch phase switch observable + paused batch ----- */
const room3 = `e2e-reg7c-${RUN}`;
const draft3 = (await req('/api/tasks', {
  method: 'POST', token: A, room: room3,
  body: { title: 'batch phase draft', assignee: 'muse_a', reviewer: 'muse_b' },
})).json.task;
assert.equal((await pause(room3)).status, 200);
const batchPaused = await req('/api/room/confirm', {
  method: 'POST', token: SUP, room: room3,
  body: {
    expected_tasks: [{
      id: draft3.id, version: draft3.version, scope_hash: draft3.scope_hash,
    }],
  },
});
assert.equal(batchPaused.status, 409);
assert.equal(batchPaused.json.code, 'TOPIC_PAUSED');
assert.equal((await snapshot(room3)).phase, 'PAUSED');
assert.equal((await snapshot(room3)).daily_dispatches_used, 0);
assert.equal((await resume(room3)).status, 200);
const batch = await req('/api/room/confirm', {
  method: 'POST', token: SUP, room: room3,
  body: {
    expected_tasks: [{
      id: draft3.id, version: draft3.version, scope_hash: draft3.scope_hash,
    }],
  },
});
assert.equal(batch.status, 200, `batch after resume: ${batch.text}`);
assert.equal((await snapshot(room3)).phase, 'EXECUTING', 'batch dispatch -> EXECUTING');
assert.equal((await snapshot(room3)).daily_dispatches_used, 1);
ok('batch: PAUSED refused untouched, after resume EXECUTING + quota');

console.log(`[REGRESSION7] all ${passed} checks passed`);
