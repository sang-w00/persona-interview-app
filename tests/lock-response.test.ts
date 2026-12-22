import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { setImmediate } from 'node:timers/promises';
import { createApp } from '../server/app';
import { Store } from '../server/store';
import { TavusClient } from '../server/tavus';
import { defaultSetup, type MeetingRun } from '../shared/contracts';

class DelayedLeaseStore extends Store {
  readonly leases = new Map<string, string>();
  async acquireLock(owner: string, token: string) {
    if (this.leases.has(owner)) return false;
    this.leases.set(owner, token);
    return true;
  }
  async releaseLock(owner: string, token: string) {
    // D1 cleanup finishes asynchronously. A Worker can be stopped at response finish.
    await setImmediate();
    if (this.leases.get(owner) === token) this.leases.delete(owner);
  }
}

test('meeting and data responses finish only after their durable lease is released', async () => {
  const names = ['TAVUS_API_KEY', 'TAVUS_FACE_ID', 'APP_ACCESS_TOKEN', 'APP_ORIGIN'];
  const previous = names.map(name => [name, process.env[name]] as const);
  for (const name of names) delete process.env[name];
  process.env.TAVUS_API_KEY = 'test-key';
  process.env.TAVUS_FACE_ID = 'face-test';
  const store = new DelayedLeaseStore(':memory:');
  let ended = false, dispatched = 0;
  const provider = new TavusClient(async (input, init) => {
    const url = new URL(String(input)), method = init?.method || 'GET';
    if (url.pathname === '/v2/pals' && method === 'POST') return Response.json({ pal_id: 'pal-test' });
    if (url.pathname === '/v2/conversations' && method === 'POST') { dispatched++; return Response.json({ conversation_id: 'conversation-test' }); }
    if (url.pathname === '/v2/conversations' && method === 'GET') return Response.json({ data: [] });
    if (url.pathname === '/v2/conversations/conversation-test/end') { ended = true; return new Response(null, { status: 200 }); }
    if (url.pathname === '/v2/conversations/conversation-test') return Response.json({ conversation_id: 'conversation-test', status: ended ? 'ended' : 'active' });
    throw new Error(`Unexpected provider request: ${method} ${url.pathname}`);
  });
  const app = createApp(store, provider, { serveStatic: false });
  const finished: { url: string; status: number; leaseHeld: boolean }[] = [];
  const server = createServer((req, res) => {
    res.once('finish', () => finished.push({ url: req.url!, status: res.statusCode, leaseHeld: store.leases.size > 0 }));
    app(req, res);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  let cookie = '';
  const request = async (path: string, method = 'POST', json?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api${path}`, {
      method, headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: json === undefined ? undefined : JSON.stringify(json),
    });
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie')!.split(';')[0];
    const body = await response.json() as Record<string, unknown>;
    const finish = finished.at(-1)!;
    assert.equal(finish.url, `/api${path}`);
    assert.equal(finish.leaseHeld, false, `Response ${method} ${path} finished while its lease was still held`);
    assert.equal(store.leases.size, 0);
    return { status: response.status, body };
  };
  try {
    const setup = defaultSetup();
    setup.participantName = '지원자';
    setup.target.role = '개발자';
    const input = { requestId: randomUUID(), setup, meetingUrl: 'https://zoom.us/j/12345678901', consent: true };
    assert.equal((await request('/meetings', 'POST', input)).status, 201);
    assert.equal((await request('/meetings', 'POST', input)).status, 200);
    assert.equal(dispatched, 1);
    assert.equal((await request(`/meetings/${input.requestId}/sync`)).status, 200);
    assert.equal((await request(`/meetings/${input.requestId}/end`)).body.state, 'ended');
    assert.equal((await request(`/meetings/${input.requestId}/end`)).body.state, 'ended');

    const owner = cookie.split('=')[1];
    const preparing: MeetingRun = { id: randomUUID(), setup, meetingUrl: input.meetingUrl, platform: 'zoom', state: 'preparing', conversationName: 'interrupted', createdAt: Date.now(), updatedAt: Date.now(), transcript: [] };
    store.put('meeting', preparing.id, owner, preparing);
    assert.equal((await request(`/meetings/${preparing.id}/sync`)).body.state, 'failed');
    const uncertain: MeetingRun = { ...preparing, id: randomUUID(), state: 'uncertain' };
    store.put('meeting', uncertain.id, owner, uncertain);
    assert.equal((await request(`/meetings/${uncertain.id}/sync`)).body.state, 'uncertain');
    assert.equal((await request('/data', 'DELETE')).status, 409);
    assert.equal((await request(`/meetings/${uncertain.id}/end`)).status, 409);
    store.put('meeting', uncertain.id, owner, { ...uncertain, state: 'failed' });
    assert.equal((await request('/data', 'DELETE')).status, 200);
    assert.equal((await request('/meetings', 'POST', {})).status, 400);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    store.close();
    for (const [name, value] of previous) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});
