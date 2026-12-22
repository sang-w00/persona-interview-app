const configuredBase = import.meta.env.VITE_API_BASE_URL?.trim();
export const splitApi = Boolean(configuredBase);
const apiBase = (configuredBase || '/api').replace(/\/+$/, '');
const legacyPrefix = 'persona-interview-session:';
export const sessionStorageKey = `${legacyPrefix}site:${new URL(import.meta.env.BASE_URL, location.origin).pathname}`;
const currentLegacyKey = `${legacyPrefix}${apiBase}`;
export interface AppSession { token: string; expiresAt: number }
const signedToken = /^v1\.([a-f0-9]{64})\.\d{1,16}\.[A-Za-z0-9_-]{43}$/;

export function apiUrl(path: string) { return `${apiBase}/${path.replace(/^\/+/, '')}`; }
export function apiHeaders(token: string, initial?: HeadersInit) {
  const headers = new Headers(initial);
  if (token) headers.set(splitApi ? 'Authorization' : 'X-App-Token', splitApi ? `Bearer ${token}` : token);
  return headers;
}
export const apiCredentials: RequestCredentials = splitApi ? 'omit' : 'same-origin';
function readSession(key: string): AppSession | null {
  try {
    const session = JSON.parse(localStorage.getItem(key) || 'null');
    return session && typeof session.token === 'string' && signedToken.test(session.token) && Number.isFinite(session.expiresAt) ? { token: session.token, expiresAt: session.expiresAt } : null;
  } catch { return null; }
}
function legacySessions(): AppSession[] {
  try {
    return Object.keys(localStorage).flatMap(key => {
      if (!key.startsWith(legacyPrefix)) return [];
      let endpoint: URL;
      try { endpoint = new URL(key.slice(legacyPrefix.length)); } catch { return []; }
      const local = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname);
      if ((endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && local)) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !/^\/api\/?$/.test(endpoint.pathname)) return [];
      const session = readSession(key);
      return session ? [{ ...session, current: key === currentLegacyKey }] : [];
    }).sort((a, b) => Number(b.current) - Number(a.current) || b.expiresAt - a.expiresAt);
  } catch { return []; }
}
export function savedSession(): (AppSession & { requiresVerification?: true }) | null {
  const saved = readSession(sessionStorageKey);
  if (saved) return saved;
  const legacy = legacySessions()[0];
  return legacy ? { token: legacy.token, expiresAt: legacy.expiresAt, requiresVerification: true } : null;
}
export function saveSession(session: AppSession) {
  try { localStorage.setItem(sessionStorageKey, JSON.stringify({ token: session.token, expiresAt: session.expiresAt })); } catch { /* The current tab can still use the session. */ }
}
export async function createGuestSession(previousToken?: string): Promise<AppSession> {
  const candidates = [...new Set([previousToken, ...(!readSession(sessionStorageKey) ? legacySessions().map(session => session.token) : [])].filter((token): token is string => Boolean(token)))].slice(0, 3);
  let fallback: AppSession | undefined;
  for (const candidate of candidates.length ? candidates : [undefined]) {
    const response = await fetch(apiUrl('/auth/session'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit', body: JSON.stringify(candidate ? { previousToken: candidate } : {}) });
    if (!response.ok) throw new Error(response.status === 429 ? '요청이 많아요. 잠시 후 다시 연결해 주세요.' : '면접 공간에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.');
    const session = await response.json();
    if (!session || typeof session.token !== 'string' || !signedToken.test(session.token) || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now()) throw new Error('면접 공간의 연결을 확인하지 못했어요. 다시 시도해 주세요.');
    fallback = session;
    // An invalid old signature produces a fresh owner. Try another legacy entry before committing it.
    if (!candidate || signedToken.exec(candidate)?.[1] === signedToken.exec(session.token)?.[1]) return session;
  }
  return fallback!;
}
export function frontendAssetUrl(path: string) {
  return new URL(`${import.meta.env.BASE_URL}${path.replace(/^\/+/, '')}`, location.origin).href;
}
