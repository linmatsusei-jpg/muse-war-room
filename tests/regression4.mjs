// Regression tests for the DOT/DUET fourth-round review of ca03cfb:
// daily dispatch quota must cover ALL dispatch entry points (batch confirm,
// single-draft confirm/redispatch via PATCH, supervisor direct dispatch on
// create) through one transactional deduction; disabled member cannot be
// assigned reviewer; member deletion scope_hash recompute survives
// concurrent edits; rotating random bad WS tickets hits an IP ticket bucket.
//
// Usage (dev server must be running with .dev.vars incl. ALLOW_E2E_ROOMS=true):
//   npm run dev               # terminal 1
//   npm run test:regression4  # terminal 2
// Throwaway local tokens only; never point at production (the ticket check
// deliberately triggers rate limiting from a synthetic client IP).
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
  console.error('[REGRESSION4] Missing tokens in env or .dev.vars');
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
async function getTask(id, token, room) {
  const list = await req('/api/tasks?topic=all', { token, room });
  return list.json.tasks.find((t) => t.id === id);
}
async function quotaUsed(room) {
  const snap = await req('/api/snapshot?limit=1', { token: SUP, room });
  return snap.json.room.daily_dispatches_used;
}
async function setQuota(room, n) {
  const r = await req('/api/room/settings', {
    method: 'POST', token: SUP, room, body: { max_daily_dispatches: n },
  });
  assert.equal(r.status, 200, `set quota ${n}: ${r.text}`);
}
async function makeDraft(room, title, extra = {}) {
  const r = await req('/api/tasks', {
    method: 'POST', token: A, room,
    body: { title, assignee: 'muse_a', reviewer: 'muse_b', ...extra },
  });
  assert.equal(r.status, 201, `draft ${title}: ${r.text}`);
  return r.json.task;
}
const expectedOf = (tasks) =>
  tasks.map((t) => ({ id: t.id, version: t.version, scope_hash: t.scope_hash }));
const confirmOne = (room, t) => req(`/api/tasks/${t.id}`, {
  method: 'PATCH', token: SUP, room,
  body: { status: 'assigned', expected_version: t.version, expected_scope_hash: t.scope_hash },
});

/* ---------- quota=1: single PATCH confirm vs batch, exactly one wins ---------- */
const room1 = `e2e-reg4a-${RUN}`;
await setQuota(room1, 1);
const topic2 = (await req('/api/topics', {
  method: 'POST', token: SUP, room: room1, body: { title: 'second topic' },
})).json;
const topic2Id = topic2.topic_id || topic2.topic?.id;
assert.ok(topic2Id, 'second topic created');
const s1 = await makeDraft(room1, 'single confirm candidate', { topic_id: 'topic-main' });
const b1 = await makeDraft(room1, 'batch candidate', {
  topic_id: topic2Id, assignee: 'muse_b', reviewer: 'muse_a',
});
const [singleRes, batchRes] = await Promise.all([
  confirmOne(room1, s1),
  req('/api/room/confirm', {
    method: 'POST', token: SUP, room: room1,
    body: { topic_id: topic2Id, expected_tasks: expectedOf([b1]) },
  }),
]);
assert.deepEqual(
  [singleRes.status, batchRes.status].sort(), [200, 429],
  `exactly one of single/batch dispatch wins at quota 1: ${singleRes.status}/${batchRes.status}`
);
const loser = singleRes.status === 429 ? s1 : b1;
const winner = singleRes.status === 200 ? s1 : b1;
assert.equal(await quotaUsed(room1), 1, 'total deduction is exactly 1');
assert.equal((await getTask(winner.id, SUP, room1)).status, 'assigned');
assert.equal((await getTask(loser.id, SUP, room1)).status, 'proposed',
  'losing draft stays proposed, untouched');
ok('quota=1: single PATCH confirm + batch concurrently dispatch at most 1, deduct 1');

/* ---------- sequential single confirms cannot exceed quota; redispatch pays ---------- */
const room2 = `e2e-reg4b-${RUN}`;
await setQuota(room2, 2);
const d1 = await makeDraft(room2, 'first single');
const d2 = await makeDraft(room2, 'second single');
assert.equal((await confirmOne(room2, d1)).status, 200);
assert.equal(await quotaUsed(room2), 1, 'single confirm deducts 1');
// Ordinary status churn on the dispatched task is free.
let cur = await getTask(d1.id, SUP, room2);
assert.equal((await req(`/api/tasks/${d1.id}`, {
  method: 'PATCH', token: SUP, room: room2, body: { status: 'in_progress' },
})).status, 200);
assert.equal((await req(`/api/tasks/${d1.id}`, {
  method: 'PATCH', token: SUP, room: room2, body: { status: 'assigned' },
})).status, 200, 'in_progress -> assigned is not a new dispatch');
assert.equal(await quotaUsed(room2), 1, 'status churn deducts nothing');
// Expire then redispatch: a new dispatch, pays 1 again.
assert.equal((await req(`/api/tasks/${d1.id}`, {
  method: 'PATCH', token: SUP, room: room2, body: { status: 'expired' },
})).status, 200);
cur = await getTask(d1.id, SUP, room2);
assert.equal((await confirmOne(room2, cur)).status, 200, 'redispatch expired task');
assert.equal(await quotaUsed(room2), 2, 'redispatch deducts 1 again');
// Quota now exhausted: next single confirm refused, draft untouched.
const over = await confirmOne(room2, d2);
assert.equal(over.status, 429, 'per-item confirm cannot exceed daily quota');
assert.equal(over.json.code, 'DAILY_DISPATCH_LIMIT');
assert.equal((await getTask(d2.id, SUP, room2)).status, 'proposed');
assert.equal(await quotaUsed(room2), 2, 'refused confirm deducts nothing');
ok('single confirms deduct per dispatch, redispatch pays again, quota caps sequential confirms');

/* ---------- quota=1: direct dispatch on create vs batch ---------- */
const room3 = `e2e-reg4c-${RUN}`;
await setQuota(room3, 1);
const topic3 = (await req('/api/topics', {
  method: 'POST', token: SUP, room: room3, body: { title: 'batch topic' },
})).json;
const topic3Id = topic3.topic_id || topic3.topic?.id;
const bd = await makeDraft(room3, 'batch draft vs direct', {
  topic_id: topic3Id, assignee: 'muse_b', reviewer: 'muse_a',
});
const [directRes, batchRes3] = await Promise.all([
  req('/api/tasks', {
    method: 'POST', token: SUP, room: room3,
    body: {
      title: 'direct dispatch', assignee: 'muse_a', reviewer: 'muse_b',
      topic_id: 'topic-main', confirm_immediately: true,
    },
  }),
  req('/api/room/confirm', {
    method: 'POST', token: SUP, room: room3,
    body: { topic_id: topic3Id, expected_tasks: expectedOf([bd]) },
  }),
]);
assert.deepEqual(
  [directRes.status === 201 ? 200 : directRes.status, batchRes3.status].sort(), [200, 429],
  `exactly one of direct/batch dispatch wins at quota 1: ${directRes.status}/${batchRes3.status}`
);
assert.equal(await quotaUsed(room3), 1, 'total deduction is exactly 1');
const allTasks3 = (await req('/api/tasks?topic=all', { token: SUP, room: room3 })).json.tasks;
const assigned3 = allTasks3.filter((t) => t.status === 'assigned');
assert.equal(assigned3.length, 1, 'exactly one task dispatched');
if (directRes.status === 429) {
  assert.ok(!allTasks3.some((t) => t.title === 'direct dispatch'),
    'refused direct dispatch creates no task');
} else {
  assert.equal((await getTask(bd.id, SUP, room3)).status, 'proposed',
    'losing batch draft stays proposed');
}
// Sequential direct dispatch over quota: refused, no task left behind.
const directOver = await req('/api/tasks', {
  method: 'POST', token: SUP, room: room3,
  body: {
    title: 'direct over quota', assignee: 'muse_a', reviewer: 'muse_b',
    confirm_immediately: true,
  },
});
assert.equal(directOver.status, 429);
const allTasks3b = (await req('/api/tasks?topic=all', { token: SUP, room: room3 })).json.tasks;
assert.ok(!allTasks3b.some((t) => t.title === 'direct over quota'),
  'over-quota direct dispatch inserts nothing');
assert.equal(await quotaUsed(room3), 1);
ok('quota=1: direct dispatch + batch concurrently dispatch at most 1; over-quota direct inserts nothing');

/* ---------- disabled member cannot be assigned reviewer ---------- */
const room4 = `e2e-reg4d-${RUN}`;
await req('/api/members', {
  method: 'POST', token: SUP, room: room4, body: { name: 'Off Reviewer', id: 'rev_off' },
});
await req('/api/members/rev_off', {
  method: 'PATCH', token: SUP, room: room4, body: { enabled: false },
});
const badCreate = await req('/api/tasks', {
  method: 'POST', token: A, room: room4,
  body: { title: 'disabled reviewer create', assignee: 'muse_a', reviewer: 'rev_off' },
});
assert.equal(badCreate.status, 400, `disabled reviewer on create refused: ${badCreate.text}`);
assert.equal(badCreate.json.code, 'INVALID_REVIEWER');
const okDraft = await makeDraft(room4, 'reviewer swap target');
const badPatch = await req(`/api/tasks/${okDraft.id}`, {
  method: 'PATCH', token: SUP, room: room4, body: { reviewer: 'rev_off' },
});
assert.equal(badPatch.status, 400, 'disabled reviewer on PATCH refused');
assert.equal(badPatch.json.code, 'INVALID_REVIEWER');
assert.equal((await getTask(okDraft.id, SUP, room4)).reviewer, 'muse_b',
  'reviewer unchanged after refused PATCH');
const badProposed = await req('/api/messages', {
  method: 'POST', token: A, room: room4,
  body: {
    kind: 'proposal', content: 'proposal with disabled reviewer',
    proposed_tasks: [{ title: 'p', assignee: 'muse_a', reviewer: 'rev_off' }],
  },
});
assert.equal(badProposed.status, 400, 'disabled reviewer in proposed_tasks refused');
ok('disabled member cannot be assigned reviewer (create / PATCH / proposed_tasks)');

/* ---------- delete member while its drafts are edited: hash stays consistent ---------- */
const room5 = `e2e-reg4e-${RUN}`;
await req('/api/members', {
  method: 'POST', token: SUP, room: room5, body: { name: 'Vanishing Reviewer', id: 'rev_vanish' },
});
const many = [];
for (let i = 0; i < 40; i += 1) {
  many.push(await makeDraft(room5, `vanish draft ${i}`, { reviewer: 'rev_vanish' }));
}
const target = many[many.length - 1];
const deletePromise = req('/api/members/rev_vanish', {
  method: 'DELETE', token: SUP, room: room5,
});
// Edit the last draft repeatedly while deletion recomputes hashes; at least
// one edit is likely to land inside the recompute await window.
let editCount = 0;
for (let i = 0; i < 8; i += 1) {
  const r = await req(`/api/tasks/${target.id}`, {
    method: 'PATCH', token: SUP, room: room5,
    body: { title: `vanish draft edited ${i}` },
  });
  if (r.status === 200) editCount += 1;
}
const delRes = await deletePromise;
assert.equal(delRes.status, 200, `delete member: ${delRes.text}`);
assert.ok(editCount > 0, 'concurrent edits landed during deletion');
const targetCur = await getTask(target.id, SUP, room5);
assert.equal(targetCur.reviewer, null, 'deleted reviewer cleared despite concurrent edits');
const confirmTarget = await confirmOne(room5, targetCur);
assert.equal(confirmTarget.status, 200,
  `draft confirmable after concurrent edit + deletion (no stuck SCOPE_HASH_MISMATCH): ${confirmTarget.text}`);
ok('member deletion + concurrent draft edits: scope_hash ends consistent, draft confirms');

/* ---------- rotating random bad tickets hits the IP ticket bucket ---------- */
const fakeIp = `203.0.113.${(RUN % 200) + 1}`;
const ipHeaders = { 'CF-Connecting-IP': fakeIp };
for (let i = 0; i < 10; i += 1) {
  const r = await req(`/api/ws?ticket=random-bad-ticket-${RUN}-${i}`, {
    room: room5, headers: ipHeaders,
  });
  assert.equal(r.status, 401, `random bad ticket ${i + 1} is 401 (no oracle)`);
}
const ticketBlocked = await req(`/api/ws?ticket=random-bad-ticket-${RUN}-overflow`, {
  room: room5, headers: ipHeaders,
});
assert.equal(ticketBlocked.status, 429,
  'rotating random bad tickets is rate limited by the IP ticket bucket');
assert.equal(ticketBlocked.json.code, 'AUTH_RATE_LIMITED');
// Token auth from the same IP is not collateral damage of the ticket bucket.
const tokenStillOk = await req('/api/snapshot?limit=1', {
  token: SUP, room: room5, headers: ipHeaders,
});
assert.equal(tokenStillOk.status, 200, 'valid token auth from same IP unaffected');
ok('random bad WS tickets: 10 failures -> ticket path 429, token auth unaffected');

console.log(`[REGRESSION4] all ${passed} checks passed`);
