import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const SESSION_TTL_MS = 365 * 24 * 60 * 60_000;
export interface SplitBackendConfig { frontendOrigin: string; password?: string; sessionSecret: string }

/** Cross-origin visitors keep separate signed sessions, with an optional access password. */
export function splitBackendConfig(): SplitBackendConfig | undefined {
  const frontendOrigin = process.env.APP_FRONTEND_ORIGIN?.trim();
  if (!frontendOrigin) return undefined;
  let url: URL;
  try { url = new URL(frontendOrigin); } catch { throw new Error('APP_FRONTEND_ORIGIN must be an exact HTTPS origin.'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (frontendOrigin !== url.origin || (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))) {
    throw new Error('APP_FRONTEND_ORIGIN must be an exact HTTPS origin without a path.');
  }
  const password = process.env.APP_ACCESS_TOKEN?.trim() || undefined;
  const sessionSecret = process.env.APP_SESSION_SECRET;
  if (!sessionSecret || sessionSecret.length < 32) throw new Error('APP_SESSION_SECRET must contain at least 32 characters for a split backend.');
  return { frontendOrigin, password, sessionSecret };
}

export function passwordMatches(given: string, expected: string) {
  return timingSafeEqual(createHash('sha256').update(given).digest(), createHash('sha256').update(expected).digest());
}

function signature(payload: string, secret: string) {
  return createHmac('sha256', secret).update(`persona-interview-session:${payload}`).digest('base64url');
}

export function sessionOwner(token: string, secret: string, allowExpired = false): string | undefined {
  if (token.length > 512) return undefined;
  const match = /^(v1\.([a-f0-9]{64})\.(\d{1,16}))\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return undefined;
  const expected = Buffer.from(signature(match[1], secret)), given = Buffer.from(match[4]);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined;
  const expiresAt = Number(match[3]);
  if (!Number.isSafeInteger(expiresAt) || (!allowExpired && expiresAt <= Date.now())) return undefined;
  return match[2];
}

export function createSession(secret: string, previousToken?: string) {
  // Preserve only an owner from a signed token; the endpoint controls the access policy.
  const owner = previousToken && sessionOwner(previousToken, secret, true) || randomBytes(32).toString('hex');
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const payload = `v1.${owner}.${expiresAt}`;
  return { token: `${payload}.${signature(payload, secret)}`, expiresAt };
}
