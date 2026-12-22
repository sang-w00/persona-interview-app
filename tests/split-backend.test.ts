import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { createApp } from '../server/app';
import { Store } from '../server/store';
import { TavusClient } from '../server/tavus';
import { createSession } from '../server/session';
import { defaultSetup } from '../shared/contracts';

const FRONTEND = 'https://example.github.io';
const PASSWORD = 'private-test-access-password';
const SESSION_SECRET = 'server-only-test-signing-secret-'.repeat(2);
const ENV_NAMES = ['APP_FRONTEND_ORIGIN', 'APP_ACCESS_TOKEN', 'APP_SESSION_SECRET', 'APP_ORIGIN', 'TAVUS_API_KEY', 'TAVUS_FACE_ID'];

async function withBackend(run: (context: { request: Requester; restart: () => Promise<void>; providerCalls: string[] }) => Promise<void>, options: { guest?: boolean } = {}) {
  const previous = ENV_NAMES.map(name => [name, process.env[name]] as const);
  for (const name of ENV_NAMES) delete process.env[name];
  process.env.APP_FRONTEND_ORIGIN = FRONTEND;
  process.env.APP_ACCESS_TOKEN = options.guest ? '' : PASSWORD;
  process.env.APP_SESSION_SECRET = SESSION_SECRET;
  process.env.APP_ORIGIN = 'https://backend.example.test';
  process.env.TAVUS_API_KEY = 'tavus-secret-must-remain-on-server';
  const directory = mkdtempSync(join(tmpdir(), 'persona-split-'));
  const databasePath = join(directory, 'data.sqlite');
  const providerCalls: string[] = [];
  const provider = new TavusClient(async (input, init) => {
    const url = new URL(String(input));
    providerCalls.push(`${init?.method || 'GET'} ${url.pathname}`);
    assert.equal(new Headers(init?.headers).get('x-api-key'), process.env.TAVUS_API_KEY);
    if (url.pathname === '/v2/faces') return Response.json({ data: [{ face_id: 'face_ready', face_name: 'Ready', status: 'completed' }] });
    throw new Error('Tests must not dispatch Tavus mutations');
  });
  let store: Store, server: Server, base = '';
  const start = async () => {
    store = new Store(databasePath);
    server = await new Promise<Server>((resolve, reject) => {
      const instance = createApp(store, provider, { serveStatic: false, hosted: true }).listen(0, '127.0.0.1', () => resolve(instance));
      instance.once('error', reject);
    });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    base = `http://127.0.0.1:${address.port}`;
  };
  const stop = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    store.close();
  };
  const request: Requester = async (path, options = {}) => {
    const headers = new Headers(options.headers);
    if (options.origin !== null) headers.set('Origin', options.origin || FRONTEND);
    if (options.token) headers.set('Authorization', `Bearer ${options.token}`);
    if (options.json !== undefined) headers.set('Content-Type', 'application/json');
    const response = await fetch(`${base}/api${path}`, { method: options.method || 'GET', headers, body: options.json === undefined ? undefined : JSON.stringify(options.json) });
    const text = await response.text();
    return { response, body: text ? JSON.parse(text) as Record<string, unknown> : null };
  };
  await start();
  try { await run({ request, restart: async () => { await stop(); await start(); }, providerCalls }); }
  finally {
    await stop();
    rmSync(directory, { recursive: true, force: true });
    for (const [name, value] of previous) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}
type Requester = (path: string, options?: { method?: string; json?: unknown; token?: string; origin?: string | null; headers?: Record<string, string> }) => Promise<{ response: Response; body: Record<string, unknown> | null }>;
const login = async (request: Requester, previousToken?: string) => {
  const result = await request('/auth/session', { method: 'POST', json: { password: PASSWORD, previousToken } });
  assert.equal(result.response.status, 200);
  assert.equal(typeof result.body?.expiresAt, 'number');
  assert.equal(result.response.headers.get('set-cookie'), null);
  return String(result.body?.token);
};

test('split API authenticates config and mutations, with exact-origin CORS and public health only', async () => withBackend(async ({ request, providerCalls }) => {
  const health = await request('/health', { origin: null });
  assert.equal(health.response.status, 200);
  assert.deepEqual(health.body, { ok: true });
  const unauthorized = await request('/config');
  assert.equal(unauthorized.response.status, 401);
  assert.equal(unauthorized.response.headers.get('Access-Control-Allow-Origin'), FRONTEND);
  assert.match(unauthorized.response.headers.get('Vary') || '', /Origin/);
  assert.equal((await request('/meetings', { method: 'POST', json: {} })).response.status, 401);
  assert.deepEqual(providerCalls, []);
  const preflight = await request('/meetings', { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' } });
  assert.equal(preflight.response.status, 204);
  assert.equal(preflight.response.headers.get('Access-Control-Allow-Origin'), FRONTEND);
  assert.equal(preflight.response.headers.get('Access-Control-Allow-Credentials'), null);
  assert.match(preflight.response.headers.get('Access-Control-Allow-Headers') || '', /Authorization/);
  assert.equal((await request('/meetings', { method: 'OPTIONS', origin: 'null', headers: { 'Access-Control-Request-Method': 'POST' } })).response.status, 403);
  assert.equal((await request('/meetings', { method: 'OPTIONS', origin: 'https://example.github.io.evil.test', headers: { 'Access-Control-Request-Method': 'POST' } })).response.status, 403);
  assert.equal((await request('/meetings', { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'X-App-Token' } })).response.status, 403);
  assert.equal((await request('/auth/session', { method: 'POST', json: { password: 'wrong' } })).response.status, 401);
  assert.equal((await request('/auth/session', { method: 'POST', json: { password: 'x'.repeat(4000) } })).response.status, 413);
  const token = await login(request);
  const config = await request('/config', { token });
  assert.equal(config.response.status, 200);
  assert.equal(config.body?.configured, true);
  assert.equal((config.body?.faces as unknown[])?.length, 1);
  assert.doesNotMatch(JSON.stringify(config.body), /tavus-secret|private-test|signing-secret/);
  assert.equal(config.response.headers.get('set-cookie'), null);
  assert.equal((await request('/config', { token, origin: 'https://evil.test' })).response.status, 403);
}));

test('signed browser sessions isolate records, survive restarts and renew expired owners without cookies', async () => withBackend(async ({ request, restart }) => {
  const first = await login(request), second = await login(request);
  assert.notEqual(first, second);
  const setup = defaultSetup(); setup.participantName = '내 기록'; setup.target.role = '개발자';
  assert.equal((await request('/draft', { method: 'PUT', token: first, json: setup })).response.status, 200);
  assert.equal((await request('/draft', { token: first })).body?.participantName, '내 기록');
  assert.equal((await request('/draft', { token: second })).body, null);
  assert.equal((await request('/draft', { headers: { Cookie: `persona_interview_owner=${first.split('.')[1]}`, 'X-App-Token': PASSWORD, 'oai-authenticated-user-id': 'forged-visitor' } })).response.status, 401);
  const fields = first.split('.'); fields[1] = second.split('.')[1];
  assert.equal((await request('/draft', { token: fields.join('.') })).response.status, 401);
  await restart();
  assert.equal((await request('/draft', { token: first })).body?.participantName, '내 기록');
  const renewed = await login(request, first);
  assert.equal((await request('/draft', { token: renewed })).body?.participantName, '내 기록');
  const realNow = Date.now;
  let expired: string;
  try {
    Date.now = () => realNow() - 366 * 24 * 60 * 60_000;
    expired = createSession(SESSION_SECRET, first).token;
  } finally { Date.now = realNow; }
  assert.equal((await request('/draft', { token: expired })).response.status, 401);
  const recovered = await login(request, expired);
  assert.equal((await request('/draft', { token: recovered })).body?.participantName, '내 기록');
  assert.equal((await request('/draft', { token: recovered, origin: null })).response.status, 200);
}));

test('anonymous visitors receive isolated signed sessions and preserve their own records without an access password', async () => withBackend(async ({ request, restart, providerCalls }) => {
  assert.equal((await request('/draft')).response.status, 401);
  const guestSession = async (previousToken?: string, extra: Record<string, unknown> = {}) => {
    const result = await request('/auth/session', { method: 'POST', json: { previousToken, ...extra } });
    assert.equal(result.response.status, 200);
    assert.equal(typeof result.body?.expiresAt, 'number');
    assert.equal(result.response.headers.get('set-cookie'), null);
    return String(result.body?.token);
  };
  const first = await guestSession(), second = await guestSession();
  assert.notEqual(first.split('.')[1], second.split('.')[1]);
  assert.deepEqual(providerCalls, []);
  const setup = defaultSetup(); setup.participantName = '첫 방문자 기록'; setup.target.role = '개발자';
  assert.equal((await request('/draft', { method: 'PUT', token: first, json: setup })).response.status, 200);
  assert.equal((await request('/draft', { token: second })).body, null);
  const config = await request('/config', { token: first });
  assert.equal(config.response.status, 200);
  assert.equal(config.body?.accessRequired, false);
  assert.equal(config.response.headers.get('set-cookie'), null);
  assert.doesNotMatch(JSON.stringify(config.body), /tavus-secret|signing-secret/);
  assert.equal((await request('/draft', { headers: { Cookie: `persona_interview_owner=${first.split('.')[1]}`, 'oai-authenticated-user-id': 'forged-identity' } })).response.status, 401);
  const forged = second.split('.'); forged[1] = first.split('.')[1];
  assert.equal((await request('/draft', { token: forged.join('.') })).response.status, 401);
  const claimedOwner = await guestSession(forged.join('.'), { owner: first.split('.')[1] });
  assert.notEqual(claimedOwner.split('.')[1], first.split('.')[1]);
  assert.equal((await request('/draft', { token: claimedOwner })).body, null);
  assert.equal((await request('/data', { method: 'DELETE', token: second })).response.status, 200);
  assert.equal((await request('/draft', { token: first })).body?.participantName, '첫 방문자 기록');
  await restart();
  assert.equal((await request('/draft', { token: first })).body?.participantName, '첫 방문자 기록');
  const renewed = await guestSession(first);
  assert.equal((await request('/draft', { token: renewed })).body?.participantName, '첫 방문자 기록');
  const realNow = Date.now;
  let expired: string;
  try {
    Date.now = () => realNow() - 366 * 24 * 60 * 60_000;
    expired = createSession(SESSION_SECRET, first).token;
  } finally { Date.now = realNow; }
  assert.equal((await request('/draft', { token: expired })).response.status, 401);
  const recovered = await guestSession(expired);
  assert.equal((await request('/draft', { token: recovered })).body?.participantName, '첫 방문자 기록');
}, { guest: true }));

test('split backend requires a signing secret and exact frontend origin while allowing password-free visitors', () => {
  const previous = ENV_NAMES.map(name => [name, process.env[name]] as const);
  const store = new Store(':memory:');
  try {
    for (const name of ENV_NAMES) delete process.env[name];
    process.env.APP_FRONTEND_ORIGIN = FRONTEND;
    assert.throws(() => createApp(store), /APP_SESSION_SECRET/);
    process.env.APP_SESSION_SECRET = SESSION_SECRET;
    assert.doesNotThrow(() => createApp(store));
    process.env.APP_ACCESS_TOKEN = '';
    assert.doesNotThrow(() => createApp(store));
    process.env.APP_FRONTEND_ORIGIN = `${FRONTEND}/repo`;
    assert.throws(() => createApp(store), /without a path/);
    process.env.APP_FRONTEND_ORIGIN = 'null';
    assert.throws(() => createApp(store), /exact HTTPS origin/);
  } finally {
    store.close();
    for (const [name, value] of previous) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

test('SQLite leases persist across process-style reopen and reject stale-token release', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'persona-leases-'));
  const databasePath = join(directory, 'data.sqlite');
  let store = new Store(databasePath);
  try {
    const expiry = Date.now() + 60_000;
    assert.equal(await store.acquireLock('owner', 'first-token', expiry), true);
    store.close(); store = new Store(databasePath);
    assert.equal(await store.acquireLock('owner', 'second-token', expiry), false);
    await store.releaseLock('owner', 'second-token');
    assert.equal(await store.acquireLock('owner', 'third-token', expiry), false);
    await store.releaseLock('owner', 'first-token');
    assert.equal(await store.acquireLock('owner', 'second-token', expiry), true);
    await store.releaseLock('owner', 'first-token');
    assert.equal(await store.acquireLock('owner', 'third-token', expiry), false);
    await assert.rejects(store.acquireLock('owner', 'bad-token', Date.now() - 1), /잠금/);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});
