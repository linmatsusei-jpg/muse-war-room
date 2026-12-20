import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const vars = {};
for (const line of fs.readFileSync(path.resolve('.dev.vars'), 'utf8').split('\n')) {
  const eq = line.indexOf('=');
  if (eq > 0) vars[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
}
const BASE = process.env.WAR_ROOM_URL || 'http://127.0.0.1:8787';
const ROOM = `e2e-bridge-${Date.now()}`;
const SUP = vars.SUPERVISOR_TOKEN, A = vars.MUSE_A_TOKEN, B = vars.MUSE_B_TOKEN;

async function req(p, { method = 'GET', token = null, body = null } = {}) {
  const sep = p.includes('?') ? '&' : '?';
  const res = await fetch(`${BASE}${p}${sep}room=${ROOM}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, text, json };
}
const mcp = (token, method, params, id = 1) =>
  req('/api/mcp', { method: 'POST', token, body: { jsonrpc: '2.0', id, method, params } });

// wake-signal: public, opaque, stable, changes on supervisor message only
const s1 = await req('/api/wake-signal');
assert.equal(s1.status, 200);
assert.match(s1.json.signal, /^[0-9a-f]{32}$/);
const s2 = await req('/api/wake-signal');
assert.equal(s2.json.signal, s1.json.signal, 'stable when nothing changes');
await req('/api/messages', { method: 'POST', token: A, body: { content: 'agent chatter' } });
const s3 = await req('/api/wake-signal');
assert.equal(s3.json.signal, s1.json.signal, 'agent message does not change signal');
await req('/api/messages', { method: 'POST', token: SUP, body: { content: 'supervisor instruction' } });
const s4 = await req('/api/wake-signal');
assert.notEqual(s4.json.signal, s1.json.signal, 'supervisor message changes signal');
console.log('ok - wake-signal public/opaque/stable/supervisor-only');

// MCP auth + protocol
assert.equal((await mcp(null, 'initialize', {})).status, 401);
assert.equal((await mcp(SUP, 'initialize', {})).status, 403, 'supervisor rejected on MCP');
const init = await mcp(B, 'initialize', { protocolVersion: '2025-06-18' });
assert.equal(init.json.result.protocolVersion, '2025-06-18');
const notif = await req('/api/mcp', {
  method: 'POST', token: B,
  body: { jsonrpc: '2.0', method: 'notifications/initialized' },
});
assert.equal(notif.status, 202);
assert.equal((await req('/api/mcp', { token: B })).status, 405, 'GET 405');
const tools = await mcp(B, 'tools/list', {});
assert.deepEqual(
  tools.json.result.tools.map((t) => t.name),
  ['room_status', 'room_messages', 'room_post', 'room_propose', 'task_update_own', 'review_submit']);
console.log('ok - MCP auth/protocol/tools list (no supervisor tools)');

// MCP tools: status, post idempotent, propose, update own, review submit
const status = await mcp(B, 'tools/call', { name: 'room_status', arguments: {} });
assert.equal(status.json.result.isError, false);
assert.match(status.json.result.content[0].text, /"me":"muse_b"/);
await mcp(B, 'tools/call', { name: 'room_post', arguments: { content: 'hello from mcp', idempotency_key: 'k1' } });
await mcp(B, 'tools/call', { name: 'room_post', arguments: { content: 'hello from mcp', idempotency_key: 'k1' } });
const msgs = await req('/api/messages?limit=50', { token: SUP });
assert.equal(msgs.json.messages.filter((m) => m.content === 'hello from mcp').length, 1, 'idempotent post');
const prop = await mcp(B, 'tools/call', {
  name: 'room_propose',
  arguments: { title: 'bridge test task', assignee: 'muse_b', reviewer: 'muse_a' },
});
const propData = JSON.parse(prop.json.result.content[0].text);
assert.equal(propData.task.status, 'proposed');
assert.equal(propData.task.confirmed_by_supervisor, false);
const taskId = propData.task.id;
// supervisor confirms via REST (version-bound)
const snap = await req('/api/snapshot?limit=10', { token: SUP });
const t = snap.json.tasks.find((x) => x.id === taskId);
const conf = await req('/api/room/confirm', {
  method: 'POST', token: SUP,
  body: { expected_tasks: [{ id: t.id, version: t.version, scope_hash: t.scope_hash }] },
});
assert.equal(conf.status, 200, JSON.stringify(conf.json));
const upd = await mcp(B, 'tools/call', {
  name: 'task_update_own',
  arguments: { task_id: taskId, status: 'in_progress', progress_note: 'working' },
});
assert.equal(upd.json.result.isError, false, upd.json.result.content[0].text);
const rev = await mcp(B, 'tools/call', { name: 'review_submit', arguments: { task_id: taskId } });
assert.equal(rev.json.result.isError, false, rev.json.result.content[0].text);
const approve = await mcp(A, 'tools/call', {
  name: 'review_submit', arguments: { task_id: taskId, approve: true },
});
assert.equal(approve.json.result.isError, false, approve.json.result.content[0].text);
console.log('ok - MCP post/propose/confirm/update/review/approve flow');

// bridge summary
const summary = await req('/api/bridge/summary', { token: B });
assert.equal(summary.status, 200);
assert.match(summary.text, /War Room 彙整包/);
assert.match(summary.text, /提案不等於批准/);
assert.equal((await req('/api/bridge/summary')).status, 401);
console.log('ok - bridge summary markdown + auth');

console.log('[CLOUD-BRIDGE] all checks passed');
