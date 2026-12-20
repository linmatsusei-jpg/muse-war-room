import type { Env } from './types';

interface JwkKey {
  kid: string;
  kty: string;
  n: string;
  e: string;
  alg?: string;
  use?: string;
}

interface AccessJwtHeader {
  alg?: string;
  kid?: string;
}

interface AccessJwtPayload {
  aud?: string | string[];
  email?: string;
  exp?: number;
  iat?: number;
  iss?: string;
}

interface CachedJwks {
  keys: JwkKey[];
  fetchedAt: number;
}

const jwksCache = new Map<string, CachedJwks>();
const JWKS_TTL_MS = 10 * 60_000;

function base64UrlToUint8Array(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function normalizeTeamDomain(domain: string): string {
  const cleaned = domain.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return cleaned.includes('.') ? cleaned : `${cleaned}.cloudflareaccess.com`;
}

async function fetchJwks(teamHost: string, forceRefresh = false): Promise<JwkKey[]> {
  const cached = jwksCache.get(teamHost);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < JWKS_TTL_MS) {
    return cached.keys;
  }

  const certsUrl = `https://${teamHost}/cdn-cgi/access/certs`;
  const resp = await fetch(certsUrl, { cf: { cacheTtl: 300 } });
  if (!resp.ok) {
    throw new Error(`Failed to fetch Cloudflare Access certs: HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as { keys?: JwkKey[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  jwksCache.set(teamHost, { keys, fetchedAt: Date.now() });
  return keys;
}

/**
 * Cryptographically verifies Cloudflare Access JWT (Cf-Access-Jwt-Assertion).
 * Never trusts the unverified Cf-Access-Authenticated-User-Email header alone.
 */
export async function verifyCloudflareAccessSupervisor(
  request: Request,
  env: Env
): Promise<boolean> {
  const teamDomain = env.CF_ACCESS_TEAM_DOMAIN?.trim();
  const expectedAud = env.CF_ACCESS_AUD?.trim();
  const allowedEmail = env.CF_ACCESS_ALLOWED_EMAIL?.trim().toLowerCase();

  // Require all three variables so misconfiguration fails closed
  if (!teamDomain || !expectedAud || !allowedEmail) {
    return false;
  }

  const jwt = request.headers.get('Cf-Access-Jwt-Assertion')?.trim();
  if (!jwt) return false;

  const parts = jwt.split('.');
  if (parts.length !== 3) return false;

  let header: AccessJwtHeader;
  let payload: AccessJwtPayload;
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(parts[0]))) as AccessJwtHeader;
    payload = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(parts[1]))) as AccessJwtPayload;
  } catch {
    return false;
  }

  if (header.alg !== 'RS256' || !header.kid) return false;

  const teamHost = normalizeTeamDomain(teamDomain);
  const expectedIss = `https://${teamHost}`;
  const nowSec = Math.floor(Date.now() / 1000);

  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return false;
  if (payload.iss !== expectedIss) return false;

  const audList = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
  if (!audList.includes(expectedAud)) return false;

  const email = payload.email?.trim().toLowerCase();
  if (!email || email !== allowedEmail) return false;

  try {
    let keys = await fetchJwks(teamHost, false);
    let jwk = keys.find((k) => k.kid === header.kid && k.kty === 'RSA');
    if (!jwk) {
      keys = await fetchJwks(teamHost, true);
      jwk = keys.find((k) => k.kid === header.kid && k.kty === 'RSA');
    }
    if (!jwk) return false;

    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );

    const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const signature = base64UrlToUint8Array(parts[2]);

    return await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      cryptoKey,
      signature,
      signingInput
    );
  } catch {
    return false;
  }
}
