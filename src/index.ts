import { verifyCloudflareAccessSupervisor } from './access-jwt';
import type { Env } from './types';
export { WarRoomDO } from './war-room';

function extractRequestToken(request: Request): string | null {
  const auth = request.headers.get('Authorization');
  if (auth && auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    return token || null;
  }
  const headerToken = request.headers.get('X-WarRoom-Token');
  if (headerToken && headerToken.trim()) {
    return headerToken.trim();
  }
  return null;
}

/**
 * Room ACL whitelist (fixes P1-2):
 * Only rooms explicitly listed in ALLOWED_ROOMS (default: DEFAULT_ROOM_ID / "main") may be accessed.
 * Dynamic e2e-* rooms are ONLY accepted when ALLOW_E2E_ROOMS="true" (local .dev.vars only).
 */
function resolveAllowedRoomId(env: Env, url: URL): string | null {
  const defaultRoom = (env.DEFAULT_ROOM_ID || 'main').trim() || 'main';
  const requested = (url.searchParams.get('room') || defaultRoom).trim();

  if (!/^[a-zA-Z0-9_-]{1,48}$/.test(requested)) {
    return null;
  }

  const allowedSet = new Set(
    (env.ALLOWED_ROOMS || defaultRoom)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  if (allowedSet.has(requested)) {
    return requested;
  }

  if (env.ALLOW_E2E_ROOMS === 'true' && requested.startsWith('e2e-')) {
    return requested;
  }

  return null;
}

/* ------------------------------------------------------------------ */
/* Auth failure rate limiting (fork hardening, audit F2)               */
/*                                                                     */
/* Two buckets, checked at the Worker edge BEFORE waking the DO:       */
/*  - IP + token fingerprint: 5 failures -> exponential backoff block  */
/*    (30s, 60s, 120s, ... capped at 15 min).                         */
/*  - IP only: 30 failures in 10 min -> block (5 min, doubling,        */
/*    capped at 60 min). Catches token-rotation scanning that would    */
/*    otherwise dodge the fingerprint bucket.                          */
/*  - IP + ticket path: 10 bad WS tickets in 10 min -> block ticket    */
/*    connects from that IP (60s doubling, capped 15 min), so rotating */
/*    random tickets cannot dodge limiting via fresh fingerprints.     */
/* State is per-isolate memory: it resets when the isolate recycles    */
/* and is not shared across Cloudflare locations. That makes it a      */
/* speed bump against scanning/quota burn, not a hard guarantee —      */
/* pair it with a Cloudflare WAF rate-limiting rule for production.    */
/* ------------------------------------------------------------------ */

interface FailureBucket {
  failures: number[];
  blockedUntil: number;
  blockCount: number;
}

const failureBuckets = new Map<string, FailureBucket>();
const FP_FAILURE_LIMIT = 5;
const FP_WINDOW_MS = 10 * 60_000;
const FP_BASE_BLOCK_MS = 30_000;
const FP_MAX_BLOCK_MS = 15 * 60_000;
const IP_FAILURE_LIMIT = 30;
const IP_WINDOW_MS = 10 * 60_000;
const IP_BASE_BLOCK_MS = 5 * 60_000;
const IP_MAX_BLOCK_MS = 60 * 60_000;
// WS-ticket failures also count into an IP-scoped ticket bucket: rotating
// random bad tickets would otherwise get a fresh fingerprint bucket every
// time and only hit the coarse 30/10min IP bucket. 10 bad tickets in
// 10 min blocks the TICKET path only (token auth from the same IP is
// unaffected), 60s doubling to 15 min. A successful ticket clears the
// bucket, so legitimate agents sharing an IP are not locked out by a
// few stray failures; a sustained flood still blocks ticket connects
// from that IP until the backoff expires (documented collateral risk).
const TICKET_IP_FAILURE_LIMIT = 10;
const TICKET_IP_WINDOW_MS = 10 * 60_000;
const TICKET_IP_BASE_BLOCK_MS = 60_000;
const TICKET_IP_MAX_BLOCK_MS = 15 * 60_000;
const MAX_BUCKETS = 10_000;

async function tokenFingerprint(token: string | null): Promise<string> {
  if (!token) return 'none';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
}

function getBucket(key: string): FailureBucket {
  let bucket = failureBuckets.get(key);
  if (!bucket) {
    if (failureBuckets.size >= MAX_BUCKETS) {
      // Drop the oldest-inserted bucket to bound memory under scan floods.
      const oldest = failureBuckets.keys().next().value;
      if (oldest !== undefined) failureBuckets.delete(oldest);
    }
    bucket = { failures: [], blockedUntil: 0, blockCount: 0 };
    failureBuckets.set(key, bucket);
  }
  return bucket;
}

/** Returns seconds to wait if either bucket is currently blocked, else 0. */
function blockedRetryAfterSec(keys: string[], now: number): number {
  let waitMs = 0;
  for (const key of keys) {
    const bucket = failureBuckets.get(key);
    if (bucket && bucket.blockedUntil > now) {
      waitMs = Math.max(waitMs, bucket.blockedUntil - now);
    }
  }
  return Math.ceil(waitMs / 1000);
}

function recordAuthFailure(
  key: string,
  limit: number,
  windowMs: number,
  baseBlockMs: number,
  maxBlockMs: number,
  now: number
): void {
  const bucket = getBucket(key);
  bucket.failures = bucket.failures.filter((t) => now - t < windowMs);
  bucket.failures.push(now);
  if (bucket.failures.length >= limit) {
    const blockMs = Math.min(maxBlockMs, baseBlockMs * 2 ** bucket.blockCount);
    bucket.blockedUntil = now + blockMs;
    bucket.blockCount += 1;
    bucket.failures = [];
  }
}

function clearAuthFailures(key: string): void {
  failureBuckets.delete(key);
}

/**
 * Decay (do not clear) a failure bucket after a success: drop the oldest
 * recorded failure only, preserving blockedUntil and blockCount so the
 * exponential backoff survives legitimate connects from a shared IP.
 * Trade-off: a legitimate agent reconnecting often offsets an attacker
 * roughly 1-for-1 below the block threshold, but once the threshold is hit
 * the block and its doubling can no longer be reset by a success.
 */
function decayAuthFailures(key: string): void {
  const bucket = failureBuckets.get(key);
  if (!bucket) return;
  if (bucket.failures.length > 0) bucket.failures.shift();
  if (bucket.failures.length === 0 && bucket.blockCount === 0 && bucket.blockedUntil === 0) {
    failureBuckets.delete(key);
  }
}

/* ------------------------------------------------------------------ */
/* Security headers (fork hardening, audit F5). Static assets get the  */
/* same set via public/_headers; API responses get them here.          */
/* ------------------------------------------------------------------ */

const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data:; font-src 'self'; connect-src 'self'; " +
    "frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

function withSecurityHeaders(response: Response): Response {
  if (response.status === 101) {
    // WebSocket upgrade: headers are immutable on some runtimes; try, ignore failure.
    try {
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) response.headers.set(k, v);
    } catch {
      /* upgrade response is pass-through */
    }
    return response;
  }
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonError(status: number, error: string, code: string, extraHeaders: Record<string, string> = {}): Response {
  return withSecurityHeaders(
    new Response(JSON.stringify({ ok: false, error, code }), {
      status,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        ...extraHeaders,
      },
    })
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Minimal public health check (no internal config disclosure)
    if (url.pathname === '/api/health') {
      return withSecurityHeaders(
        new Response(JSON.stringify({ ok: true }), {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          },
        })
      );
    }

    // All /api/* requests enforce room ACL and delegate dynamic token verification to WarRoomDO
    if (url.pathname.startsWith('/api/')) {
      const roomId = resolveAllowedRoomId(env, url);
      if (!roomId) {
        return jsonError(403, 'Room is not in ALLOWED_ROOMS whitelist', 'ROOM_FORBIDDEN');
      }

      // 1. Verify Cloudflare Access RS256 JWT at Worker edge (never trusts raw email header)
      const cfAccessSupervisor = await verifyCloudflareAccessSupervisor(request, env);
      const token = extractRequestToken(request);
      const isAuthCheck = url.pathname === '/api/auth/check';
      // Public content-free wake signal: opaque hash only, no auth, no failure accounting.
      const isWakeSignal = url.pathname === '/api/wake-signal' && request.method === 'GET';
      const isWsWithTicket = url.pathname === '/api/ws' && Boolean(url.searchParams.get('ticket'));

      // Origin check for Access-authenticated requests: the Access identity
      // rides on an ambient cookie, so every state-changing request and every
      // WebSocket upgrade must carry an Origin header exactly equal to this
      // Worker's own origin (scheme + host + port). A missing Origin is
      // rejected, not waved through. NOTE: this logic is unit/API tested
      // locally only; real Cloudflare Access cookie behaviour still needs a
      // deployed-environment check before enabling Access mode.
      const needsOriginCheck =
        cfAccessSupervisor &&
        (url.pathname === '/api/ws' || (request.method !== 'GET' && request.method !== 'HEAD'));
      if (needsOriginCheck) {
        const origin = request.headers.get('Origin');
        let parsedOrigin: string | null = null;
        if (origin) {
          try {
            parsedOrigin = new URL(origin).origin;
          } catch {
            parsedOrigin = null;
          }
        }
        if (
          !origin ||
          parsedOrigin !== url.origin ||
          request.headers.get('Sec-Fetch-Site') === 'cross-site'
        ) {
          return jsonError(403, 'Cross-origin request rejected', 'ORIGIN_FORBIDDEN');
        }
      }

      // Auth failure rate limiting, before waking the Durable Object.
      // A WS ticket request is authenticated by the ticket ONLY: any bearer
      // token sent alongside it is ignored (and stripped below), so the
      // ticket path can neither bypass the limiter nor act as a token oracle
      // via differing status codes. Failed tickets count as auth failures,
      // fingerprinted by the ticket value itself.
      const wsTicket = isWsWithTicket ? url.searchParams.get('ticket') : null;
      const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
      const credentialForFingerprint = wsTicket ? `ticket:${wsTicket}` : token;
      const fpKey = `fp:${clientIp}:${await tokenFingerprint(credentialForFingerprint)}`;
      const ipKey = `ip:${clientIp}`;
      const ticketIpKey = wsTicket ? `ticket-ip:${clientIp}` : null;
      const rateLimited = !cfAccessSupervisor;
      if (rateLimited) {
        const retryAfter = blockedRetryAfterSec(
          ticketIpKey ? [fpKey, ipKey, ticketIpKey] : [fpKey, ipKey],
          Date.now()
        );
        if (retryAfter > 0) {
          return jsonError(
            429,
            'Too many failed authentication attempts; try again later',
            'AUTH_RATE_LIMITED',
            { 'retry-after': String(retryAfter) }
          );
        }
      }

      const recordFailure = () => {
        if (!rateLimited) return;
        const now = Date.now();
        recordAuthFailure(fpKey, FP_FAILURE_LIMIT, FP_WINDOW_MS, FP_BASE_BLOCK_MS, FP_MAX_BLOCK_MS, now);
        recordAuthFailure(ipKey, IP_FAILURE_LIMIT, IP_WINDOW_MS, IP_BASE_BLOCK_MS, IP_MAX_BLOCK_MS, now);
        if (ticketIpKey) {
          recordAuthFailure(
            ticketIpKey,
            TICKET_IP_FAILURE_LIMIT,
            TICKET_IP_WINDOW_MS,
            TICKET_IP_BASE_BLOCK_MS,
            TICKET_IP_MAX_BLOCK_MS,
            now
          );
        }
      };

      // Fast-reject completely unauthenticated API probes at edge before waking DO
      if (!cfAccessSupervisor && !token && !isAuthCheck && !isWsWithTicket && !isWakeSignal) {
        recordFailure();
        return jsonError(401, 'Unauthorized: invalid or missing token', 'UNAUTHORIZED');
      }

      // Strip any externally spoofed internal headers before forwarding to WarRoomDO
      const forwardedHeaders = new Headers(request.headers);
      forwardedHeaders.delete('X-WarRoom-Role');
      forwardedHeaders.delete('X-WarRoom-Room-Id');
      forwardedHeaders.delete('X-WarRoom-Cf-Access');
      forwardedHeaders.delete('X-WarRoom-Internal-Token');
      forwardedHeaders.delete('Authorization');
      forwardedHeaders.delete('X-WarRoom-Token');

      forwardedHeaders.set('X-WarRoom-Room-Id', roomId);
      if (cfAccessSupervisor) {
        forwardedHeaders.set('X-WarRoom-Cf-Access', '1');
      }
      if (token && !wsTicket) {
        forwardedHeaders.set('X-WarRoom-Internal-Token', token);
      }

      const id = env.WAR_ROOM.idFromName(roomId);
      const stub = env.WAR_ROOM.get(id);

      const forwardedRequest = new Request(request.url, {
        method: request.method,
        headers: forwardedHeaders,
        body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
      });
      const response = await stub.fetch(forwardedRequest);

      // Feed the limiter: 401 = failed auth. /api/auth/check without a token
      // returns 200 {authenticated:false} for the login gate probe — that is
      // not a guess attempt and is not counted; with a token it returns 401.
      if (rateLimited && !isWakeSignal) {
        if (response.status === 401) {
          recordFailure();
        } else if ((token || wsTicket) && response.status < 400) {
          clearAuthFailures(fpKey);
          // A valid ticket proves this IP has a legitimate agent, but it
          // must not wipe the IP ticket bucket: decay by one failure only,
          // preserving the block/backoff state (see decayAuthFailures).
          if (ticketIpKey) decayAuthFailures(ticketIpKey);
        }
      }

      return withSecurityHeaders(response);
    }

    // Everything else served from Cloudflare Workers Static Assets
    // (security headers for assets live in public/_headers)
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
