import type { AgentColor, AgentId, MessageKind, MessageTarget } from './types';

export const AGENT_COLOR_PALETTE: AgentColor[] = [
  'teal',
  'amber',
  'indigo',
  'rose',
  'emerald',
  'violet',
  'sky',
  'slate',
];

export const RESERVED_AGENT_IDS = new Set([
  'supervisor',
  'system',
  'all',
  'admin',
  'root',
  'everyone',
  'both',
]);

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

export function errorResponse(message: string, status = 400, code = 'BAD_REQUEST'): Response {
  return jsonResponse({ ok: false, error: message, code }, status);
}

export function timingSafeEquals(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const bufA = encoder.encode(a);
  const bufB = encoder.encode(b);
  if (bufA.byteLength !== bufB.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < bufA.byteLength; i++) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

const WEAK_SECRET_PATTERNS = [
  'password',
  '123456',
  'qwerty',
  'letmein',
  'changeme',
  'replace-with-',
  'your-token',
  'example',
];

/**
 * Minimum bar for any human-supplied secret (env secrets and custom member
 * tokens alike): at least 32 characters, at least 10 distinct characters,
 * no run of 5+ identical characters, and no common weak substring.
 * System-generated tokens (generateHighEntropyToken / setup wizard) pass
 * this check by construction.
 */
export function isUsableSecret(secret: string | undefined): secret is string {
  if (!secret) return false;
  const trimmed = secret.trim();
  if (trimmed.length < 32) return false;
  const lower = trimmed.toLowerCase();
  if (WEAK_SECRET_PATTERNS.some((w) => lower.includes(w))) return false;
  if (new Set(trimmed).size < 10) return false;
  if (/(.)\1{4,}/.test(trimmed)) return false;
  return true;
}

/** Message kinds a client may submit. 'system' is server-only, never accepted. */
export const MEMBER_MESSAGE_KINDS: MessageKind[] = ['chat', 'proposal', 'update', 'review', 'pass'];
export const SUPERVISOR_MESSAGE_KINDS: MessageKind[] = [...MEMBER_MESSAGE_KINDS, 'decision'];

export function isAllowedMessageKind(kind: unknown, isSupervisor: boolean): kind is MessageKind {
  if (typeof kind !== 'string') return false;
  const allowed = isSupervisor ? SUPERVISOR_MESSAGE_KINDS : MEMBER_MESSAGE_KINDS;
  return (allowed as string[]).includes(kind);
}

/** Hard caps for task/message fields, enforced server-side on every write path. */
export const FIELD_LIMITS = {
  message_content: 12_000,
  task_title: 200,
  task_description: 4_000,
  task_forbidden: 2_000,
  task_deliverable: 2_000,
  task_progress_note: 2_000,
  client_msg_id: 128,
  reviewer: 64,
  proposed_tasks_per_message: 10,
} as const;

export function validateTaskFieldLengths(fields: {
  title?: string;
  description?: string;
  forbidden?: string;
  deliverable?: string;
  progress_note?: string;
}): string | null {
  const checks: Array<[string, string | undefined, number]> = [
    ['title', fields.title, FIELD_LIMITS.task_title],
    ['description', fields.description, FIELD_LIMITS.task_description],
    ['forbidden', fields.forbidden, FIELD_LIMITS.task_forbidden],
    ['deliverable', fields.deliverable, FIELD_LIMITS.task_deliverable],
    ['progress_note', fields.progress_note, FIELD_LIMITS.task_progress_note],
  ];
  for (const [name, value, limit] of checks) {
    if (value !== undefined && value.length > limit) {
      return `Task field "${name}" exceeds ${limit} character limit`;
    }
  }
  return null;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function computeTokenFingerprint(secret: string): Promise<string> {
  const hash = await sha256Hex(secret);
  return `sha256:${hash.slice(0, 6)}…${hash.slice(-4)}`;
}

export function fingerprintFromHash(hash: string | null | undefined): string | null {
  if (!hash || hash.length < 12) return null;
  return `sha256:${hash.slice(0, 6)}…${hash.slice(-4)}`;
}

export function generateHighEntropyToken(prefix = 'mwr'): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let body = '';
  for (const b of bytes) {
    body += alphabet[b % alphabet.length];
  }
  // 24 random bytes -> add 12 more hex chars for >192-bit entropy
  const extra = new Uint8Array(8);
  crypto.getRandomValues(extra);
  const tail = Array.from(extra, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${body}${tail}`;
}

export function sanitizeAgentId(raw: string): string | null {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_-]/g, '');
  if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(slug)) return null;
  if (RESERVED_AGENT_IDS.has(slug)) return null;
  return slug;
}

export function normalizeAgentColor(raw: unknown, fallbackIndex = 0): AgentColor {
  if (typeof raw === 'string' && (AGENT_COLOR_PALETTE as string[]).includes(raw)) {
    return raw as AgentColor;
  }
  return AGENT_COLOR_PALETTE[Math.abs(fallbackIndex) % AGENT_COLOR_PALETTE.length];
}

export function nextParticipant(current: AgentId, enabledIds: AgentId[]): AgentId | null {
  if (enabledIds.length === 0) return null;
  if (enabledIds.length === 1) return enabledIds[0];
  const idx = enabledIds.indexOf(current);
  if (idx === -1) return enabledIds[0];
  return enabledIds[(idx + 1) % enabledIds.length];
}

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (value === null || value === undefined || value === '') return fallback;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function utcDayKey(ts = Date.now()): string {
  return new Date(ts).toISOString().slice(0, 10);
}

/**
 * Deterministic SHA-256 scope hash binding task confirmation to exact scope fields.
 * Any mutation to title, description, forbidden rules, deliverable, assignee,
 * or reviewer produces a different hash and invalidates prior Supervisor
 * confirmation. (Reviewer was added in the fork hardening pass; tasks
 * confirmed before the upgrade keep their legacy hash until re-confirmed —
 * see handleUpdateTask, which preserves the stored hash on non-scope edits.)
 */
export async function computeTaskScopeHash(fields: {
  title: string;
  description: string;
  forbidden: string;
  deliverable: string;
  assignee: AgentId;
  reviewer: AgentId | 'supervisor' | null;
}): Promise<string> {
  const canonical = JSON.stringify({
    assignee: fields.assignee,
    deliverable: fields.deliverable.trim(),
    description: fields.description.trim(),
    forbidden: fields.forbidden.trim(),
    reviewer: fields.reviewer,
    title: fields.title.trim(),
  });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  const bytes = new Uint8Array(digest);
  return Array.from(bytes.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function detectMentionTarget(
  content: string,
  agents: Array<{ id: AgentId; name: string }>,
  supervisorName: string,
  explicitTarget?: MessageTarget
): MessageTarget {
  const validIds = new Set<string>(['all', 'supervisor', ...agents.map((a) => a.id)]);
  if (explicitTarget && validIds.has(explicitTarget)) {
    return explicitTarget;
  }

  const lower = content.toLowerCase();

  const mentionsAll =
    /@(all|both|everyone|兩位|大家|全員)\b/i.test(content) ||
    content.includes('@兩位') ||
    content.includes('@大家') ||
    content.includes('@全員');
  if (mentionsAll) return 'all';

  const matchedAgents: AgentId[] = [];
  for (const ag of agents) {
    const idLower = ag.id.toLowerCase();
    const idCompact = idLower.replace(/[_-]+/g, '');
    const nameLower = ag.name.toLowerCase().trim();
    const nameCompact = nameLower.replace(/\s+/g, '');

    const hit =
      lower.includes(`@${idLower}`) ||
      (idCompact !== idLower && lower.includes(`@${idCompact}`)) ||
      (nameLower.length > 0 && lower.includes(`@${nameLower}`)) ||
      (nameCompact.length > 0 && nameCompact !== nameLower && lower.includes(`@${nameCompact}`));

    if (hit) {
      matchedAgents.push(ag.id);
    }
  }

  if (matchedAgents.length > 1) return 'all';
  if (matchedAgents.length === 1) return matchedAgents[0];

  const supLower = supervisorName.toLowerCase().trim();
  if (
    lower.includes('@supervisor') ||
    content.includes('@監督者') ||
    content.includes('@管理員') ||
    (supLower.length > 0 && lower.includes(`@${supLower}`))
  ) {
    return 'supervisor';
  }

  return 'all';
}

/** Legacy scope hash (pre-reviewer-in-hash) for confirming old drafts only. */
export async function computeLegacyTaskScopeHash(fields: {
  title: string;
  description: string;
  forbidden: string;
  deliverable: string;
  assignee: AgentId;
}): Promise<string> {
  const canonical = JSON.stringify({
    assignee: fields.assignee,
    deliverable: fields.deliverable.trim(),
    description: fields.description.trim(),
    forbidden: fields.forbidden.trim(),
    title: fields.title.trim(),
  });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}
