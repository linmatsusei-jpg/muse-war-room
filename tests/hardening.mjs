// Hardening regression tests for the fork fixes (audit F1/F2/F4/F5/F6,
// export truncation, scope_hash reviewer, require-review).
//
// Usage (dev server must be running with .dev.vars incl. ALLOW_E2E_ROOMS=true):
//   npm run dev            # terminal 1
//   npm run test:hardening # terminal 2
// Tokens are read from env or .dev.vars, same as tests/e2e.mjs.
// Uses only throwaway local tokens; never point this at production
// (the auth rate-limit check intentionally fails auth 5 times).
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
  console.error('[HARDENING] Missing tokens in env or .dev.vars');
  process.exit(2);
}
const ROOM = `e2e-hard-${Date.now()}`;
let passed = 0;
function ok(name) { passed += 1; console.log(`  ok - ${name}`); }

async function req(p, { method = 'GET', token = null, body = null, headers = {}, room = ROOM } = {}) {
  const sep = p.includes('?') ? '&' : '?';
  const url = `${BASE}${p}${p.startsWith('/api/') && room !== null ? `${sep}room=${room}` : ''}`;
  const h = { ...headers };
  if (token) h['Authorization'] = `Bearer ${token}`;
  if (body !== null) h['Content-Type'] = 'application/json';
  const res = await fetch(url, { method, headers: h, body: body !== null ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status, text, json, headers: res.headers };
}

async function confirmAll(token) {
  const snap = await req('/api/snapshot?limit=10', { token });
  const expected = snap.json.tasks.filter((t) => t.status === 'proposed')
    .map((t) => ({ id: t.id, version: t.version, scope_hash: t.scope_hash }));
  return req('/api/room/confirm', { method: 'POST', token, body: { expected_tasks: expected } });
}

/* ---------- static checks (F1 onboarding, F5 login/fonts/headers) ---------- */
const appJs = fs.readFileSync('public/app.js', 'utf8');
const indexHtml = fs.readFileSync('public/index.html', 'utf8');
const headersFile = fs.readFileSync('public/_headers', 'utf8');
const readme = fs.readFileSync('README.md', 'utf8') + fs.readFileSync('README.en.md', 'utf8');

assert.ok(!appJs.includes('raw.githubusercontent.com/cheletomaleche/muse-war-room/main'),
  'app.js must not instruct downloading agent-kit from unpinned main');
assert.ok(!readme.includes('raw.githubusercontent.com/cheletomaleche/muse-war-room/main'),
  'README must not instruct downloading agent-kit from unpinned main');
assert.ok(!/function buildHumanInviteText\([^)]*plainToken/.test(appJs), 'human invite builder takes no token');
assert.ok(!/function buildAiOnboardingText\([^)]*plainToken/.test(appJs), 'AI onboarding builder takes no token');
ok('F1 invite/onboarding text carries no token, no unpinned download');

assert.ok(!indexHtml.includes('fonts.googleapis.com') && !indexHtml.includes('fonts.gstatic.com'),
  'no Google Fonts third-party load');
assert.ok(!/id="auth-remember"[^>]*checked/.test(indexHtml), 'remember-login unchecked by default');
assert.ok(!/localStorage\.setItem\(\s*(STORAGE_KEY|LEGACY_STORAGE_KEY)/.test(appJs),
  'token keys never written to localStorage (layout preset is fine)');
assert.ok(appJs.includes('sessionStorage.setItem'), 'remember uses sessionStorage only');
assert.ok(headersFile.includes('Content-Security-Policy'), '_headers carries CSP');
ok('F5 login storage, fonts, security headers file');

/* ---------- API checks ---------- */
const health = await req('/api/health', { room: null });
assert.equal(health.status, 200);
assert.ok((health.headers.get('content-security-policy') || '').includes("default-src 'self'"), 'API CSP header');
assert.equal(health.headers.get('x-frame-options'), 'DENY');
ok('F5 API responses carry security headers');

// F2 weak custom secrets rejected (short / weak pattern / low distinct chars)
for (const [label, weak] of [
  ['short', 'Ab3!xY9zQwErTy12'],
  ['weak-pattern', 'password-'.repeat(4) + 'Xy9!'],
  ['low-distinct', 'ab'.repeat(20)],
  ['repeat-run', 'Ab3!xY9z' + 'q'.repeat(30)],
]) {
  const r = await req('/api/members', {
    method: 'POST', token: SUP,
    body: { name: `weak-${label}`, role: 'test', custom_token: weak },
  });
  assert.equal(r.status, 400, `${label} secret must be rejected`);
  assert.equal(r.json.code, 'WEAK_TOKEN');
}
ok('F2 weak custom secrets rejected (length/pattern/entropy)');

// F4 message kind whitelist
const sysKind = await req('/api/messages', { method: 'POST', token: A, body: { content: 'fake system', kind: 'system' } });
assert.equal(sysKind.status, 400); assert.equal(sysKind.json.code, 'INVALID_KIND');
const memberDecision = await req('/api/messages', { method: 'POST', token: A, body: { content: 'fake decision', kind: 'decision' } });
assert.equal(memberDecision.status, 400); assert.equal(memberDecision.json.code, 'INVALID_KIND');
const bogusKind = await req('/api/messages', { method: 'POST', token: A, body: { content: 'x', kind: 'whatever' } });
assert.equal(bogusKind.status, 400);
ok('F4 kind whitelist (system never, decision supervisor-only)');

// F4 field length caps
const longTitle = await req('/api/tasks', {
  method: 'POST', token: SUP,
  body: { title: 't'.repeat(201), description: 'd', assignee: 'muse_a', reviewer: 'muse_b', deliverable: 'x' },
});
assert.equal(longTitle.status, 400); assert.equal(longTitle.json.code, 'FIELD_TOO_LONG');
const manyProposed = await req('/api/messages', {
  method: 'POST', token: A,
  body: {
    content: 'many', kind: 'proposal',
    proposed_tasks: Array.from({ length: 11 }, (_, i) => ({ title: `t${i}`, assignee: 'muse_a' })),
  },
});
assert.equal(manyProposed.status, 400); assert.equal(manyProposed.json.code, 'TOO_MANY_TASKS');
ok('F4 task field length caps + proposed_tasks cap');

// scope_hash includes reviewer: supervisor changing reviewer invalidates confirmation
const created = await req('/api/tasks', {
  method: 'POST', token: SUP,
  body: {
    title: 'hardening scope task', description: 'd', forbidden: 'f',
    assignee: 'muse_a', reviewer: 'muse_b', deliverable: 'report', confirm_immediately: true,
  },
});
assert.ok(created.status === 200 || created.status === 201, `create task status ${created.status}`);
const task = created.json.task || created.json.created_task || created.json.tasks?.[0];
assert.ok(task?.id, 'created task id');
assert.equal(task.confirmed_by_supervisor, true);
const hashBefore = task.scope_hash;
const reviewerEdit = await req(`/api/tasks/${task.id}`, {
  method: 'PATCH', token: SUP, body: { reviewer: 'supervisor' },
});
assert.equal(reviewerEdit.status, 200, JSON.stringify(reviewerEdit.json));
assert.equal(reviewerEdit.json.scope_invalidated, true, 'reviewer change must invalidate confirmation');
assert.equal(reviewerEdit.json.task.confirmed_by_supervisor, false);
assert.notEqual(reviewerEdit.json.task.scope_hash, hashBefore, 'scope_hash must change with reviewer');
ok('scope_hash includes reviewer; change invalidates confirmation');

// require_review_before_done (opt-in): assignee cannot jump straight to done
await req('/api/room/settings', { method: 'POST', token: SUP, body: { require_review_before_done: true } });
const reconfirm = await confirmAll(SUP);
assert.equal(reconfirm.status, 200);
const jumpDone = await req(`/api/tasks/${task.id}`, { method: 'PATCH', token: A, body: { status: 'done' } });
assert.equal(jumpDone.status, 409); assert.equal(jumpDone.json.code, 'REVIEW_REQUIRED');
await req('/api/room/settings', { method: 'POST', token: SUP, body: { require_review_before_done: false } });
ok('require_review_before_done blocks assignee done-skip when enabled');

// F4 dispatch_only blocks member writes (message + propose), supervisor unaffected
await req('/api/room/settings', { method: 'POST', token: SUP, body: { mode: 'dispatch_only' } });
const memberMsg = await req('/api/messages', { method: 'POST', token: A, body: { content: 'should be blocked' } });
assert.equal(memberMsg.status, 403); assert.equal(memberMsg.json.code, 'DISPATCH_ONLY');
const memberPropose = await req('/api/tasks', {
  method: 'POST', token: A,
  body: { title: 'sneaky', description: 'd', assignee: 'muse_a', reviewer: 'muse_b', deliverable: 'x' },
});
assert.equal(memberPropose.status, 403); assert.equal(memberPropose.json.code, 'DISPATCH_ONLY');
const supMsg = await req('/api/messages', { method: 'POST', token: SUP, body: { content: 'supervisor still posts' } });
assert.equal(supMsg.status, 200);
await req('/api/room/settings', { method: 'POST', token: SUP, body: { mode: 'discuss_and_dispatch' } });
ok('F4 dispatch_only blocks member message + task proposal writes');

// Export truncation signalling (structure + headers; true-case needs >1000 msgs)
const exp = await req('/api/export', { token: SUP });
assert.equal(exp.status, 200);
assert.ok(exp.json.truncated, 'export carries truncated block');
assert.equal(exp.json.truncated.messages, false);
assert.equal(exp.json.truncated.limits.messages, 1000);
assert.equal(exp.json.truncated.returned.messages, exp.json.messages.length);
const conv = await req('/api/export/conversation?format=md', { token: SUP });
assert.equal(conv.status, 200);
assert.equal(conv.headers.get('x-export-truncated'), '0');
assert.ok(Number(conv.headers.get('x-export-total-messages')) >= 1);
ok('export truncation flagged in JSON block + conversation headers');

// F3 partial: room state broadcast carries no token fingerprints
const snap = await req('/api/snapshot', { token: A });
assert.equal(snap.status, 200);
const agents = snap.json.room?.agents || {};
for (const [id, ag] of Object.entries(agents)) {
  assert.ok(!ag.token_fingerprint, `agent ${id} fingerprint must not broadcast to members`);
}
ok('F3 token fingerprints not broadcast in room state');

// F2 auth rate limiting: 5 failures with same fake token -> 429 + Retry-After.
// Runs last: the fingerprint bucket then blocks that fake token for 30s+.
const fake = 'fake-token-for-rate-limit-test-0123456789';
let last = null;
for (let i = 0; i < 5; i++) {
  last = await req('/api/auth/check', { token: fake });
  assert.equal(last.status, 401, `failure ${i + 1} should be 401`);
}
const blocked = await req('/api/auth/check', { token: fake });
assert.equal(blocked.status, 429, '6th attempt must be rate limited');
assert.equal(blocked.json.code, 'AUTH_RATE_LIMITED');
assert.ok(Number(blocked.headers.get('retry-after')) >= 1, 'Retry-After header present');
// A valid token from same IP is not blocked by the fingerprint bucket.
const valid = await req('/api/auth/check', { token: SUP });
assert.equal(valid.status, 200, 'valid auth unaffected by fake-token bucket');
ok('F2 auth rate limit 429 + Retry-After after 5 failures; valid token unaffected');

console.log(`[HARDENING] all ${passed} checks passed (room=${ROOM})`);
