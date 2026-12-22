import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createApp } from '../server/app';
import { Store } from '../server/store';
import { defaultSetup } from '../shared/contracts';
process.env.NODE_ENV = 'production';
for (const name of ['TAVUS_API_KEY', 'TAVUS_FACE_ID', 'APP_ACCESS_TOKEN', 'APP_ORIGIN']) delete process.env[name];
const store = new Store(':memory:');
const server: Server = await new Promise(resolve => { const listener = createApp(store).listen(0, '127.0.0.1', () => resolve(listener)); });
try {
  const address = server.address(); assert.ok(address && typeof address !== 'string'); const base = `http://127.0.0.1:${address.port}`;
  const html = await fetch(base).then(r => r.text()); assert.match(html, /<title>Persona Interview<\/title>/);
  const asset = html.match(/src="([^"]+\.js)"/)?.[1]; assert.ok(asset); assert.equal((await fetch(base + asset)).status, 200);
  assert.equal((await fetch(`${base}/planning/index.html`)).status, 404);
  const response = await fetch(`${base}/api/config`), caps = await response.json(); assert.equal(caps.configured, false); assert.match(caps.participantId, /^P-/);
  const cookie = response.headers.get('set-cookie')!.split(';')[0], headers = { 'Content-Type': 'application/json', Cookie: cookie, Origin: base };
  const setup = defaultSetup(); setup.participantName = 'smoke'; setup.target.role = '연구자';
  assert.equal((await fetch(`${base}/api/draft`, { method: 'PUT', headers, body: JSON.stringify(setup) })).status, 200);
  assert.equal(await fetch(`${base}/api/draft`).then(r => r.json()), null);
  assert.equal((await fetch(`${base}/api/draft`, { headers }).then(r => r.json())).participantName, 'smoke');
  assert.equal((await fetch(`${base}/api/data`, { method: 'DELETE', headers })).status, 200);
  console.log('PASS: Persona Interview production SPA, assets, private planning exclusion, Tavus configuration, owner-isolated draft persistence and deletion.');
} finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); store.close(); }
