import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function loadDevVars() {
  const vars = {};
  const devVarsPath = path.resolve(process.cwd(), '.dev.vars');
  if (!fs.existsSync(devVarsPath)) return vars;
  for (const line of fs.readFileSync(devVarsPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    vars[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return vars;
}

const devVars = loadDevVars();
const BASE = process.env.WAR_ROOM_URL || 'http://127.0.0.1:8787';
const SUP_TOKEN = process.env.SUPERVISOR_TOKEN || devVars.SUPERVISOR_TOKEN;
const A_TOKEN = process.env.MUSE_A_TOKEN || devVars.MUSE_A_TOKEN;
const B_TOKEN = process.env.MUSE_B_TOKEN || devVars.MUSE_B_TOKEN;

if (!SUP_TOKEN || !A_TOKEN || !B_TOKEN) {
  console.error('[E2E] Missing SUPERVISOR_TOKEN / MUSE_A_TOKEN / MUSE_B_TOKEN in env or .dev.vars');
  process.exit(2);
}

const ROOM = `e2e-${Date.now()}`;

async function req(p, { method = 'GET', token = null, body = null, headers = {}, room = ROOM } = {}) {
  const sep = p.includes('?') ? '&' : '?';
  const url = `${BASE}${p}${p.startsWith('/api/') && room !== null ? `${sep}room=${room}` : ''}`;
  const h = { ...headers };
  if (token) h['Authorization'] = `Bearer ${token}`;
  if (body !== null) h['Content-Type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers: h,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-json
  }
  return { status: res.status, text, json };
}

async function confirmAll(token) {
  const snap = await req('/api/snapshot?limit=10', { token });
  const expected = snap.json.tasks.filter((t) => t.status === 'proposed')
    .map((t) => ({ id: t.id, version: t.version, scope_hash: t.scope_hash }));
  return req('/api/room/confirm', { method: 'POST', token, body: { expected_tasks: expected } });
}
async function patchSeen(id, token, body) {
  const snap = await req('/api/snapshot?limit=10', { token });
  const t = snap.json.tasks.find((x) => x.id === id);
  return req(`/api/tasks/${id}`, { method: 'PATCH', token, body: { ...body, expected_version: t.version, expected_scope_hash: t.scope_hash } });
}

async function run() {
  console.log(`[E2E] Testing hardened War Room against ${BASE} (room=${ROOM})`);

  // 1. Minimal health check (no internal config leakage)
  const health = await req('/api/health', { room: null });
  assert.equal(health.status, 200);
  assert.deepEqual(health.json, { ok: true }, '/api/health must not expose internal config flags');

  // 2. P0-2: Spoofed Cloudflare Access email header MUST BE REJECTED
  const spoofedCfEmail = await req('/api/snapshot', {
    headers: { 'Cf-Access-Authenticated-User-Email': 'owner@example.com' },
  });
  assert.equal(spoofedCfEmail.status, 401, 'Raw Cf-Access-Authenticated-User-Email header must never authenticate');

  const fakeJwt = await req('/api/snapshot', {
    headers: {
      'Cf-Access-Authenticated-User-Email': 'owner@example.com',
      'Cf-Access-Jwt-Assertion': 'eyJhbGciOiJSUzI1NiIsImtpZCI6ImZha2UifQ.eyJlbWFpbCI6Im93bmVyQGV4YW1wbGUuY29tIn0.ZmFrZQ',
    },
  });
  assert.equal(fakeJwt.status, 401, 'Forged Cf-Access-Jwt-Assertion must be rejected');

  // 3. P1-2: Room ACL whitelist rejects arbitrary room names even with valid supervisor token
  const unauthorizedRoom = await req('/api/snapshot', {
    token: SUP_TOKEN,
    room: 'unauthorized-secret-room',
  });
  assert.equal(unauthorizedRoom.status, 403, 'Arbitrary room outside ALLOWED_ROOMS must return 403');
  assert.equal(unauthorizedRoom.json.code, 'ROOM_FORBIDDEN');

  // 4. Role spoofing & permission checks
  const spoofedRole = await req('/api/snapshot', { headers: { 'X-WarRoom-Role': 'supervisor' } });
  assert.equal(spoofedRole.status, 401);

  assert.equal((await req('/api/room/confirm', { method: 'POST', token: A_TOKEN })).status, 403);
  assert.equal((await req('/api/audit', { token: A_TOKEN })).status, 403);
  assert.equal((await req('/api/export', { token: B_TOKEN })).status, 403);

  // 5. One-time WebSocket ticket + live stream
  const ticketRes = await req('/api/ws-ticket', { method: 'POST', token: SUP_TOKEN });
  assert.equal(ticketRes.status, 200);
  const wsEvents = [];
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/api/ws?room=${ROOM}&ticket=${ticketRes.json.ticket}`);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WS timeout')), 5000);
    ws.addEventListener('message', (ev) => {
      const frame = JSON.parse(ev.data);
      wsEvents.push(frame);
      if (frame.type === 'snapshot') {
        clearTimeout(timer);
        resolve();
      }
    });
    ws.addEventListener('error', reject);
  });
  assert.equal((await req(`/api/ws?ticket=${ticketRes.json.ticket}`)).status, 401, 'WS ticket must be single-use');

  // 6. Controlled discussion -> proposal with forbidden scope -> confirm
  const start = await req('/api/messages', {
    method: 'POST',
    token: SUP_TOKEN,
    body: { content: '@all 請規劃資安檢核分工草案' },
  });
  assert.equal(start.json.room.phase, 'DISCUSSING');
  assert.equal(start.json.room.next_speaker, 'muse_a');

  await req('/api/messages', {
    method: 'POST',
    token: A_TOKEN,
    body: {
      content: '我擬好分工草案，@MuseB 請看。',
      target: 'muse_b',
      client_msg_id: 'a-1',
    },
  });

  const propRes = await req('/api/messages', {
    method: 'POST',
    token: B_TOKEN,
    body: {
      content: '同意分工並補上禁止事項，請監督者確認。',
      kind: 'proposal',
      target: 'supervisor',
      ready_for_confirm: true,
      proposed_tasks: [
        {
          title: '核對 Cloudflare Access JWT',
          description: '確認 RS256 驗簽與 AUD 檢查',
          forbidden: '禁止關閉 JWT 驗證或開啟匿名存取',
          assignee: 'muse_a',
          reviewer: 'muse_b',
          deliverable: '驗證紀錄',
        },
        {
          title: '壓測限流與租約過期',
          description: '驗證 429 與 alarm 過期邏輯',
          forbidden: '禁止發送真實外部通知',
          assignee: 'muse_b',
          reviewer: 'muse_a',
          deliverable: '測試報表',
        },
      ],
    },
  });
  assert.equal(propRes.json.room.phase, 'AWAITING_CONFIRM');
  const origHash = propRes.json.created_tasks[0].scope_hash;
  assert.ok(origHash && origHash.length >= 16, 'Task must have SHA-256 scope_hash');

  // Confirm tasks
  const confirm = await confirmAll(SUP_TOKEN);
  assert.equal(confirm.status, 200);
  assert.equal(confirm.json.room.phase, 'EXECUTING');
  assert.equal(confirm.json.room.daily_dispatches_used, 2);
  assert.equal(confirm.json.tasks[0].confirmed_scope_hash, origHash);
  assert.ok(confirm.json.tasks[0].lease_expires_at > Date.now(), 'Confirmed task must have lease_expires_at');

  // 7. P1-1: Agent CANNOT tamper with title, description, forbidden, or deliverable of a confirmed task!
  const tamperTitle = await req('/api/tasks/T-001', {
    method: 'PATCH',
    token: A_TOKEN,
    body: { title: '偷改成其他任務' },
  });
  assert.equal(tamperTitle.status, 403, 'Agent must not edit confirmed task title');
  assert.equal(tamperTitle.json.code, 'SCOPE_LOCKED');

  const tamperDeliverable = await req('/api/tasks/T-001', {
    method: 'PATCH',
    token: A_TOKEN,
    body: { deliverable: '偷改交付物' },
  });
  assert.equal(tamperDeliverable.status, 403, 'Agent must not edit confirmed task deliverable');
  assert.equal(tamperDeliverable.json.code, 'SCOPE_LOCKED');

  const tamperForbidden = await req('/api/tasks/T-001', {
    method: 'PATCH',
    token: A_TOKEN,
    body: { forbidden: '' },
  });
  assert.equal(tamperForbidden.status, 403, 'Agent must not clear forbidden rules');
  assert.equal(tamperForbidden.json.code, 'SCOPE_LOCKED');

  // 8. P1-1 Content-bound confirmation: Supervisor editing confirmed task scope invalidates confirmation!
  const supScopeEdit = await req('/api/tasks/T-002', {
    method: 'PATCH',
    token: SUP_TOKEN,
    body: { description: '擴大測試範圍到全端點' },
  });
  assert.equal(supScopeEdit.status, 200);
  assert.equal(supScopeEdit.json.scope_invalidated, true, 'Editing confirmed task scope must invalidate confirmation');
  assert.equal(supScopeEdit.json.task.status, 'proposed');
  assert.equal(supScopeEdit.json.task.confirmed_by_supervisor, false);
  assert.equal(supScopeEdit.json.task.confirmed_scope_hash, null);
  assert.equal(supScopeEdit.json.room.phase, 'AWAITING_CONFIRM');

  // Re-confirm T-002 and finish both tasks
  const reconfirm = await confirmAll(SUP_TOKEN);
  assert.equal(reconfirm.status, 200);
  assert.equal(reconfirm.json.confirmed_count, 1);

  await req('/api/tasks/T-001', { method: 'PATCH', token: A_TOKEN, body: { status: 'in_progress', progress_note: '執行中' } });
  await req('/api/tasks/T-001', { method: 'PATCH', token: A_TOKEN, body: { status: 'review', progress_note: '送複核' } });
  await patchSeen('T-001', B_TOKEN, { status: 'done', progress_note: '複核通過' });
  const doneT2 = await patchSeen('T-002', B_TOKEN, { status: 'done', progress_note: '完成' });
  assert.equal(doneT2.json.room.phase, 'IDLE');

  // 9. Adaptive polling interval check (IDLE >= 30_000ms)
  const idlePoll = await req('/api/poll?since=0', { token: A_TOKEN });
  assert.equal(idlePoll.json.should_wake, false);
  assert.ok(idlePoll.json.suggested_poll_ms >= 30_000, 'IDLE poll interval must back off to >=30s');

  // 10. Dispatch-only mode suppresses AI discussion wake & hides chat from agents
  const modeRes = await req('/api/room/settings', {
    method: 'POST',
    token: SUP_TOKEN,
    body: { mode: 'dispatch_only' },
  });
  assert.equal(modeRes.json.room.mode, 'dispatch_only');

  const chatInDispatchOnly = await req('/api/messages', {
    method: 'POST',
    token: SUP_TOKEN,
    body: { content: '@all 純派單模式下這句話不該喚醒 AI 互聊' },
  });
  assert.equal(chatInDispatchOnly.json.room.phase, 'IDLE', 'dispatch_only mode must not trigger DISCUSSING');
  const pollInDispatchOnly = await req('/api/poll?since=0', { token: A_TOKEN });
  assert.equal(pollInDispatchOnly.json.should_wake, false);
  assert.equal(pollInDispatchOnly.json.unread_messages.length, 0, 'dispatch_only hides chat messages from agents');

  // 11. Audit log & JSON export
  const auditRes = await req('/api/audit', { token: SUP_TOKEN });
  assert.equal(auditRes.status, 200);
  assert.ok(auditRes.json.events.some((e) => e.action === 'scope_changed_confirmation_invalidated'));

  const exportRes = await req('/api/export', { token: SUP_TOKEN });
  assert.equal(exportRes.status, 200);
  assert.ok(exportRes.json.audit_events.length >= 4);

  // 12. Per-agent sliding-window rate limit (12 msgs/min -> 13th returns 429)
  await req('/api/room/settings', { method: 'POST', token: SUP_TOKEN, body: { mode: 'discuss_and_dispatch' } });
  let rateLimited = false;
  for (let i = 0; i < 14; i++) {
    const r = await req('/api/messages', {
      method: 'POST',
      token: A_TOKEN,
      body: { content: `rate-check-${i}` },
    });
    if (r.status === 429 && r.json?.code === 'RATE_LIMITED') {
      rateLimited = true;
      break;
    }
  }
  assert.equal(rateLimited, true, 'Agent exceeding 12 messages/min must hit 429 RATE_LIMITED');

  // 13. Supervisor custom nickname + title badge & message quote + delete
  const supProfile = await req('/api/room/settings', {
    method: 'POST',
    token: SUP_TOKEN,
    body: { supervisor_name: '阿明', supervisor_title: '管理員' },
  });
  assert.equal(supProfile.status, 200);
  assert.equal(supProfile.json.room.supervisor_name, '阿明');
  assert.equal(supProfile.json.room.supervisor_title, '管理員');

  const origMsg = await req('/api/messages', {
    method: 'POST',
    token: SUP_TOKEN,
    body: { content: '這是原始指令，請引用這一段核對' },
  });
  assert.equal(origMsg.json.message.sender_name, '阿明');

  const quotedMsg = await req('/api/messages', {
    method: 'POST',
    token: B_TOKEN,
    body: { content: '收到，已引用原指令', reply_to_id: origMsg.json.message.id },
  });
  assert.equal(quotedMsg.status, 200);
  assert.equal(quotedMsg.json.message.meta.reply_to_id, origMsg.json.message.id);
  assert.equal(quotedMsg.json.message.meta.reply_to_sender, '阿明');

  // Agent cannot delete messages (403); Supervisor can delete cleanly
  const agentDelMsg = await req(`/api/messages/${quotedMsg.json.message.id}`, {
    method: 'DELETE',
    token: B_TOKEN,
  });
  assert.equal(agentDelMsg.status, 403);
  const supDelMsg = await req(`/api/messages/${quotedMsg.json.message.id}`, {
    method: 'DELETE',
    token: SUP_TOKEN,
  });
  assert.equal(supDelMsg.status, 200);

  // 14. Multi-topic tabs: independent isolated pages until Supervisor deletes
  const defaultTopicId = supProfile.json.room.active_topic_id;
  const newTopic = await req('/api/topics', {
    method: 'POST',
    token: SUP_TOKEN,
    body: { title: '第二議題獨立頁' },
  });
  assert.equal(newTopic.status, 201);
  const topic2Id = newTopic.json.topic_id;
  assert.notEqual(topic2Id, defaultTopicId);
  assert.equal(newTopic.json.tasks.length, 0, 'New topic must start with clean empty task board');

  // Old topic messages & tasks must remain intact!
  const oldSnap = await req(`/api/snapshot?topic=${defaultTopicId}`, { token: SUP_TOKEN });
  assert.ok(oldSnap.json.tasks.length >= 2, 'Old topic tasks must persist untouched');
  assert.ok(oldSnap.json.messages.length >= 2, 'Old topic messages must persist untouched');

  // Agent cannot delete topic (403); Supervisor can delete topic 2
  assert.equal(
    (await req(`/api/topics/${topic2Id}`, { method: 'DELETE', token: B_TOKEN })).status,
    403
  );
  const delTopic2 = await req(`/api/topics/${topic2Id}`, { method: 'DELETE', token: SUP_TOKEN });
  assert.equal(delTopic2.status, 200);
  assert.equal(delTopic2.json.active_topic_id, defaultTopicId);

  // Cannot delete the very last remaining topic
  const delLast = await req(`/api/topics/${defaultTopicId}`, { method: 'DELETE', token: SUP_TOKEN });
  assert.equal(delLast.status, 400);
  assert.equal(delLast.json.code, 'LAST_TOPIC');

  // 15. Unlimited participants + role-aware login perspective
  const addC = await req('/api/members', {
    method: 'POST',
    token: SUP_TOKEN,
    body: { name: 'Muse C', role: '合規與法務', color: 'indigo' },
  });
  assert.equal(addC.status, 201);
  const cId = addC.json.member.id;
  const cToken = addC.json.one_time_token;
  assert.ok(cToken && cToken.length >= 24, 'New member must receive high-entropy one-time token');

  const cCheck = await req('/api/auth/check', { token: cToken });
  assert.equal(cCheck.status, 200);
  assert.equal(cCheck.json.authenticated, true);
  assert.equal(cCheck.json.me.id, cId);
  assert.equal(cCheck.json.me.is_supervisor, false);
  assert.equal(cCheck.json.me.color, 'indigo');

  // Non-supervisor cannot call security-status or member management
  assert.equal((await req('/api/security-status', { token: cToken })).status, 403);
  assert.equal((await req('/api/members', { method: 'POST', token: cToken, body: { name: 'Evil' } })).status, 403);

  // 16. Dynamic token replacement immediately revokes old token and never leaks plaintext
  const customBToken = 'custom-rotated-muse-b-secret-2026-xyz';
  const rotateB = await req('/api/members/muse_b/token', {
    method: 'POST',
    token: SUP_TOKEN,
    body: { mode: 'custom', custom_token: customBToken },
  });
  assert.equal(rotateB.status, 200);

  // Old env MUSE_B_TOKEN MUST now fail with 401!
  assert.equal(
    (await req('/api/auth/check', { token: B_TOKEN })).status,
    401,
    'Old MUSE_B_TOKEN must be revoked immediately upon custom rotation'
  );
  // New rotated token MUST authenticate as muse_b!
  const newBCheck = await req('/api/auth/check', { token: customBToken });
  assert.equal(newBCheck.status, 200);
  assert.equal(newBCheck.json.me.id, 'muse_b');

  // 17. /api/security-status returns fingerprints ONLY, NEVER plaintext secrets
  const secRes = await req('/api/security-status', { token: SUP_TOKEN });
  assert.equal(secRes.status, 200);
  assert.ok(!secRes.text.includes(SUP_TOKEN), 'security-status must never leak SUPERVISOR_TOKEN');
  assert.ok(!secRes.text.includes(customBToken), 'security-status must never leak rotated token');
  assert.ok(!secRes.text.includes(cToken), 'security-status must never leak member token');
  assert.ok(secRes.json.security.supervisor_token_fingerprint.startsWith('sha256:'));

  // Reset muse_b back to env fallback & verify original B_TOKEN works again
  const resetB = await req('/api/members/muse_b/token', {
    method: 'POST',
    token: SUP_TOKEN,
    body: { mode: 'reset_env' },
  });
  assert.equal(resetB.status, 200);
  assert.equal((await req('/api/auth/check', { token: B_TOKEN })).status, 200);

  // 18. Default title 'Muse Amigos', 5 interactive modes + mode_guidance, ui_theme, and live rename sync
  assert.equal(resetB.json.room.title, 'Muse Amigos', 'Default room title must be Muse Amigos');
  const themeModeRes = await req('/api/room/settings', {
    method: 'POST',
    token: SUP_TOKEN,
    body: { title: 'Muse Amigos VIP', mode: 'debate_review', ui_theme: 'midnight' },
  });
  assert.equal(themeModeRes.status, 200);
  assert.equal(themeModeRes.json.room.title, 'Muse Amigos VIP');
  assert.equal(themeModeRes.json.room.mode, 'debate_review');
  assert.equal(themeModeRes.json.room.ui_theme, 'midnight');

  const pollDebate = await req('/api/poll?since=0', { token: B_TOKEN });
  assert.equal(pollDebate.status, 200);
  assert.ok(pollDebate.json.mode_guidance.includes('紅藍攻防'), 'Poll must deliver mode_guidance');

  const renameB = await req('/api/members/muse_b', {
    method: 'PATCH',
    token: SUP_TOKEN,
    body: { name: '小橘' },
  });
  assert.equal(renameB.status, 200);
  assert.equal(renameB.json.room.agents.muse_b.name, '小橘');
  const msgsAfterRename = await req('/api/messages?limit=50', { token: SUP_TOKEN });
  assert.ok(
    msgsAfterRename.json.messages.filter((m) => m.sender === 'muse_b').every((m) => m.sender_name === '小橘'),
    'Renaming a member must backfill messages.sender_name'
  );

  ws.close();
  console.log(`[E2E] ALL 18 HARDENED SECURITY & WORKFLOW TESTS PASSED! (${wsEvents.length} WS frames verified)`);
}

run().catch((err) => {
  console.error('[E2E] FAILED:', err);
  process.exit(1);
});
