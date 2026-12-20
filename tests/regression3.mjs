// Regression tests for the DOT/DUET third-round review of 480bdfc:
// default-member resurrection after restart, CLI approve must not auto-fill
// the latest version, batch confirm atomic list+quota re-check, deleted
// reviewer/assignee scope_hash recompute, wake.sh stop-marker write failure.
//
// Usage (dev server must be running with .dev.vars incl. ALLOW_E2E_ROOMS=true):
//   npm run dev               # terminal 1
//   npm run test:regression3  # terminal 2
// The restart check spawns its own wrangler dev on port 8793 with a temp
// persistence dir. Throwaway local tokens only; never point at production.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';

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
  console.error('[REGRESSION3] Missing tokens in env or .dev.vars');
  process.exit(2);
}
const RUN = Date.now();
let passed = 0;
function ok(name) { passed += 1; console.log(`  ok - ${name}`); }

async function req(p, { method = 'GET', token = null, body = null, room, base = BASE } = {}) {
  const sep = p.includes('?') ? '&' : '?';
  const url = `${base}${p}${room ? `${sep}room=${room}` : ''}`;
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
async function quotaUsed(room) {
  const snap = await req('/api/snapshot?limit=1', { token: SUP, room });
  return snap.json.room.daily_dispatches_used;
}
const expectedOf = (tasks) =>
  tasks.map((t) => ({ id: t.id, version: t.version, scope_hash: t.scope_hash }));

/* ---------- CLI approve never auto-fills the latest version ---------- */
function runCli(args) {
  return new Promise((resolve) => {
    execFile('python3', ['agent-kit/muse_cli.py', ...args], {
      env: {
        ...process.env,
        WAR_ROOM_URL: 'http://127.0.0.1:9',
        WAR_ROOM_TOKEN: 'dummy-token-for-cli-version-check',
      },
    }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  });
}
for (const args of [
  ['update-task', 'T-001', '--approve'],
  ['update-task', 'T-001', '--approve', '--expected-version', '3'],
  ['update-task', 'T-001', '--approve', '--expected-scope-hash', 'abc'],
  ['update-task', 'T-001', '--status', 'done'],
  ['update-task', 'T-001', '--status', 'done', '--expected-version', '3'],
]) {
  const r = await runCli(args);
  assert.equal(r.code, 2, `CLI refuses missing seen version: ${args.join(' ')} -> ${r.code} ${r.stderr}`);
  assert.ok(r.stderr.includes('requires BOTH'), r.stderr);
  assert.ok(r.stderr.includes('Nothing was sent'), r.stderr);
}
const cliSrc = fs.readFileSync('agent-kit/muse_cli.py', 'utf8');
assert.ok(!cliSrc.includes('Binding approval to'), 'no auto-bind-latest code path remains');
ok('CLI --approve/--status done without both seen-version fields stops, sends nothing');

/* ---------- batch: draft added during review refuses whole batch ---------- */
const room1 = `e2e-reg3a-${RUN}`;
const d1 = (await req('/api/tasks', {
  method: 'POST', token: A, room: room1,
  body: { title: 'draft one', assignee: 'muse_a', reviewer: 'muse_b' },
})).json.task;
const seenList = expectedOf([d1]);
// A new draft appears after the supervisor reviewed the list.
const d2 = (await req('/api/tasks', {
  method: 'POST', token: A, room: room1,
  body: { title: 'draft added later', assignee: 'muse_b', reviewer: 'muse_a' },
})).json.task;
const staleList = await req('/api/room/confirm', {
  method: 'POST', token: SUP, room: room1, body: { expected_tasks: seenList },
});
assert.equal(staleList.status, 409, 'list changed -> whole batch refused');
assert.equal(staleList.json.code, 'VERSION_CONFLICT');
assert.equal((await getTask(d1.id, SUP, room1)).status, 'proposed');
assert.equal((await getTask(d2.id, SUP, room1)).status, 'proposed');
assert.equal(await quotaUsed(room1), 0, 'failed batch deducts no quota');
const freshList = expectedOf([
  await getTask(d1.id, SUP, room1),
  await getTask(d2.id, SUP, room1),
]);
const okBatch = await req('/api/room/confirm', {
  method: 'POST', token: SUP, room: room1, body: { expected_tasks: freshList },
});
assert.equal(okBatch.status, 200);
assert.equal(await quotaUsed(room1), 2, 'successful batch deducts exactly its size');
ok('batch confirm: added draft refuses whole batch, no quota deducted; fresh list ok');

/* ---------- batch quota: overspend refused, concurrent batches capped ---------- */
const room2 = `e2e-reg3b-${RUN}`;
await req('/api/room/settings', {
  method: 'POST', token: SUP, room: room2, body: { max_daily_dispatches: 1 },
});
const q1 = (await req('/api/tasks', {
  method: 'POST', token: A, room: room2,
  body: { title: 'quota one', assignee: 'muse_a', reviewer: 'muse_b' },
})).json.task;
const q2 = (await req('/api/tasks', {
  method: 'POST', token: A, room: room2,
  body: { title: 'quota two', assignee: 'muse_b', reviewer: 'muse_a' },
})).json.task;
const overspend = await req('/api/room/confirm', {
  method: 'POST', token: SUP, room: room2, body: { expected_tasks: expectedOf([q1, q2]) },
});
assert.equal(overspend.status, 429, 'batch larger than quota refused');
assert.equal(overspend.json.code, 'DAILY_DISPATCH_LIMIT');
assert.equal((await getTask(q1.id, SUP, room2)).status, 'proposed');
assert.equal(await quotaUsed(room2), 0, 'overspend attempt deducts nothing');
ok('batch confirm: quota overspend 429, nothing dispatched, nothing deducted');

// Two topics, quota 1: simultaneous confirms, exactly one wins.
const room3 = `e2e-reg3c-${RUN}`;
await req('/api/room/settings', {
  method: 'POST', token: SUP, room: room3, body: { max_daily_dispatches: 1 },
});
const topic2 = (await req('/api/topics', {
  method: 'POST', token: SUP, room: room3, body: { title: 'second topic' },
})).json;
const topic2Id = topic2.topic_id || topic2.topic?.id;
assert.ok(topic2Id, `topic created: ${JSON.stringify(topic2).slice(0, 200)}`);
const c1 = (await req('/api/tasks', {
  method: 'POST', token: A, room: room3,
  body: { title: 'concurrent main', assignee: 'muse_a', reviewer: 'muse_b', topic_id: 'topic-main' },
})).json.task;
const c2 = (await req('/api/tasks', {
  method: 'POST', token: A, room: room3,
  body: { title: 'concurrent second', assignee: 'muse_b', reviewer: 'muse_a', topic_id: topic2Id },
})).json.task;
const [r1, r2] = await Promise.all([
  req('/api/room/confirm', {
    method: 'POST', token: SUP, room: room3,
    body: { topic_id: 'topic-main', expected_tasks: expectedOf([c1]) },
  }),
  req('/api/room/confirm', {
    method: 'POST', token: SUP, room: room3,
    body: { topic_id: topic2Id, expected_tasks: expectedOf([c2]) },
  }),
]);
const statuses = [r1.status, r2.status].sort();
assert.deepEqual(statuses, [200, 429], `exactly one concurrent batch wins: ${r1.status}/${r2.status}`);
assert.equal(await quotaUsed(room3), 1, 'concurrent batches never overspend quota');
const loserTask = r1.status === 429 ? c1 : c2;
assert.equal((await getTask(loserTask.id, SUP, room3)).status, 'proposed', 'loser batch not dispatched');
ok('batch confirm: simultaneous batches share quota atomically, loser 429 + no deduction');

/* ---------- deleted reviewer/assignee: scope_hash recomputed ---------- */
const room4 = `e2e-reg3d-${RUN}`;
await req('/api/members', {
  method: 'POST', token: SUP, room: room4, body: { name: 'Reviewer X', id: 'rev_x' },
});
const rd = (await req('/api/tasks', {
  method: 'POST', token: A, room: room4,
  body: { title: 'reviewer will vanish', assignee: 'muse_a', reviewer: 'rev_x' },
})).json.task;
await req('/api/members/rev_x', { method: 'DELETE', token: SUP, room: room4 });
const rdCur = await getTask(rd.id, SUP, room4);
assert.equal(rdCur.reviewer, null, 'deleted reviewer cleared');
const confirmAfterDelete = await req('/api/room/confirm', {
  method: 'POST', token: SUP, room: room4, body: { expected_tasks: expectedOf([rdCur]) },
});
assert.equal(confirmAfterDelete.status, 200,
  `draft confirmable after reviewer deletion (no stale scope_hash 409): ${confirmAfterDelete.text}`);
ok('deleted reviewer: scope_hash recomputed, draft confirms without manual re-save');

const room5 = `e2e-reg3e-${RUN}`;
await req('/api/members', {
  method: 'POST', token: SUP, room: room5, body: { name: 'Worker X', id: 'worker_x' },
});
const wd = (await req('/api/tasks', {
  method: 'POST', token: A, room: room5,
  body: { title: 'assignee will vanish', assignee: 'worker_x', reviewer: 'muse_b' },
})).json.task;
await req('/api/members/worker_x', { method: 'DELETE', token: SUP, room: room5 });
const wdCur = await getTask(wd.id, SUP, room5);
assert.equal(wdCur.assignee, 'deleted:worker_x', 'deleted assignee tombstoned');
const confirmGone = await req('/api/room/confirm', {
  method: 'POST', token: SUP, room: room5, body: { expected_tasks: expectedOf([wdCur]) },
});
assert.equal(confirmGone.status, 409);
assert.equal(confirmGone.json.code, 'ASSIGNEE_GONE',
  'hash recomputed (fails on assignee, not SCOPE_HASH_MISMATCH)');
ok('deleted assignee: scope_hash recomputed, confirm fails ASSIGNEE_GONE not hash mismatch');

/* ---------- wake.sh: stop-marker write failure is loud, non-zero ---------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'war-room-wake3-'));
const runtimePath = path.join(tmp, 'runtime.sh');
fs.writeFileSync(runtimePath, [
  'log() { echo "log:$1"; }',
  'silent() { echo "silent:$1"; }',
  'wake() { echo "wake:$1"; }',
  '',
].join('\n'));
const helperPath = path.join(tmp, 'muse_cli.py');
fs.writeFileSync(helperPath, [
  'import sys',
  'print("[ERROR] HTTP 401: unauthorized", file=sys.stderr)',
  'sys.exit(3)',
  '',
].join('\n'));
function runWake(stopFile) {
  return new Promise((resolve) => {
    execFile('bash', ['agent-kit/war-room-wake.sh'], {
      env: {
        ...process.env,
        HATCH_HOOK_RUNTIME: runtimePath,
        HATCH_HOOK_STATE_DIR: tmp,
        WAR_ROOM_CLI: helperPath,
        WAR_ROOM_URL: 'https://example.com',
        WAR_ROOM_TOKEN: 'dummy-token-for-wake-check',
        WAR_ROOM_STOP_FILE: stopFile,
      },
    }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  });
}
const badStop = await runWake(path.join(tmp, 'no-such-dir', 'auth_stop'));
assert.notEqual(badStop.code, 0, `marker write failure exits non-zero: ${badStop.stdout} ${badStop.stderr}`);
assert.ok(badStop.stderr.includes('stop marker could not be written'), badStop.stderr);
assert.ok(badStop.stdout.includes('log:auth_stop_write_failed'), badStop.stdout);
const goodStop = await runWake(path.join(tmp, 'auth_stop'));
assert.equal(goodStop.code, 0, 'writable marker still exits 0 silent');
assert.ok(fs.existsSync(path.join(tmp, 'auth_stop')), 'marker written when path writable');
fs.rmSync(tmp, { recursive: true, force: true });
ok('wake.sh: 401 marker write failure logs + exits non-zero; writable path unchanged');

/* ---------- deleted default member does not resurrect on restart ---------- */
const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'war-room-persist-'));
const RESTART_BASE = 'http://127.0.0.1:8793';
function startServer() {
  const child = spawn(
    path.resolve('node_modules/.bin/wrangler'),
    ['dev', '--port', '8793', '--ip', '127.0.0.1',
     '--persist-to', persistDir, '--inspector-port', '9231'],
    { env: { ...process.env, CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
  return child;
}
async function waitReady() {
  for (let i = 0; i < 120; i += 1) {
    try {
      const r = await req('/api/snapshot?limit=1', { token: SUP, base: RESTART_BASE });
      if (r.status === 200) return;
    } catch { /* not up yet */ }
    await new Promise((res) => setTimeout(res, 500));
  }
  throw new Error('restart-test server did not become ready');
}
async function stopServer(child) {
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((res) => child.once('exit', res)),
    new Promise((res) => setTimeout(res, 8000)),
  ]);
  try { child.kill('SIGKILL'); } catch { /* already gone */ }
}
const roomR = `e2e-reg3restart-${RUN}`;
let server = startServer();
try {
  await waitReady();
  const snap1 = await req('/api/snapshot?limit=1', { token: SUP, room: roomR, base: RESTART_BASE });
  assert.ok(snap1.json.room.agents.muse_a, 'muse_a seeded on first init');
  assert.ok(snap1.json.room.agents.muse_b, 'muse_b seeded on first init');
  const del = await req('/api/members/muse_b', {
    method: 'DELETE', token: SUP, room: roomR, base: RESTART_BASE,
  });
  assert.equal(del.status, 200, 'delete muse_b');
  const bAfterDelete = await req('/api/snapshot?limit=1', { token: B, room: roomR, base: RESTART_BASE });
  assert.equal(bAfterDelete.status, 401, 'deleted muse_b token rejected before restart');
  await stopServer(server);
  server = startServer();
  await waitReady();
  const snap2 = await req('/api/snapshot?limit=1', { token: SUP, room: roomR, base: RESTART_BASE });
  assert.ok(!snap2.json.room.agents.muse_b, 'muse_b does NOT resurrect after restart');
  assert.ok(snap2.json.room.agents.muse_a, 'muse_a unaffected by restart');
  const bAfterRestart = await req('/api/snapshot?limit=1', { token: B, room: roomR, base: RESTART_BASE });
  assert.equal(bAfterRestart.status, 401, 'original muse_b env token stays invalid after restart');
  const aAfterRestart = await req('/api/snapshot?limit=1', { token: A, room: roomR, base: RESTART_BASE });
  assert.equal(aAfterRestart.status, 200, 'muse_a token still works after restart');
  ok('deleted default member muse_b does not resurrect on restart; env token stays dead');
} finally {
  await stopServer(server);
  fs.rmSync(persistDir, { recursive: true, force: true });
}

console.log(`[REGRESSION3] all ${passed} checks passed`);
