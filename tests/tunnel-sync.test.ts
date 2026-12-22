import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error The deployable Node script is plain JavaScript, without declaration files.
import { discoverTunnelOrigin, extractTunnelOrigin, probeHealth, publishPages, runSync } from '../scripts/sync-tunnel-pages.mjs';

const OLD = 'https://old-tunnel.trycloudflare.com/api';
const ORIGIN = 'https://current-tunnel.trycloudflare.com';
const API = `${ORIGIN}/api`;
const banner = (url: string) => `2026-11-12T00:00:00Z INF |  ${url}  |`;

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'persona-tunnel-sync-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'scripts'));
  mkdirSync(join(cwd, '.deploy'));
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'persona-interview' }));
  writeFileSync(join(cwd, 'scripts/deploy-pages.mjs'), '');
  writeFileSync(join(cwd, '.env.pages.local'), `VITE_BASE_PATH=/persona-interview/\nVITE_API_BASE_URL=${OLD}\n`);
  const marker = join(cwd, '.deploy/published-api-url.txt');
  writeFileSync(marker, `${OLD}\n`);
  const calls: string[] = [];
  const options = {
    cwd, discover: async () => ORIGIN, probe: async () => { calls.push('probe'); },
    build: async () => { calls.push('build'); }, publish: async () => { calls.push('publish'); },
  };
  return { cwd, marker, calls, options };
}

test('selects the last strict lowercase HTTPS Quick Tunnel banner, ignoring origins and URL paths', () => {
  const journal = [banner('https://first-tunnel.trycloudflare.com'), banner(ORIGIN),
    'Origin: https://arbitrary.trycloudflare.com', 'https://unboxed.trycloudflare.com',
    banner('http://insecure.trycloudflare.com'), banner('https://UPPER.trycloudflare.com'),
    banner(`${ORIGIN}/api`), banner(`${ORIGIN}?query=1`), banner(`${ORIGIN}.evil.test`),
    banner('https://user@evil.trycloudflare.com'), banner('https://nested.label.trycloudflare.com'),
  ].join('\n');
  assert.equal(extractTunnelOrigin(journal), ORIGIN);
  assert.throws(() => extractTunnelOrigin(`Origin: ${ORIGIN}\n${banner(`${ORIGIN}/api`)}`), /No valid/);
});

test('discovery restricts journal reads to the service current MainPID', () => {
  const commands: { command: string; args: string[] }[] = [];
  const result = discoverTunnelOrigin((command: string, args: string[]) => {
    commands.push({ command, args });
    return command === 'systemctl' ? '34567\n' : banner(ORIGIN);
  });
  assert.equal(result, ORIGIN);
  assert.deepEqual(commands, [
    { command: 'systemctl', args: ['--user', 'show', 'persona-interview-tunnel.service', '--property=MainPID', '--value'] },
    { command: 'journalctl', args: ['--user', '-u', 'persona-interview-tunnel.service', '_PID=34567', '-o', 'cat', '--no-pager'] },
  ]);
  assert.throws(() => discoverTunnelOrigin(() => '0\n'), /no active MainPID/);
});

test('health probe uses GET with manual redirects and rejects unhealthy responses', async () => {
  await probeHealth(ORIGIN, async (url: string, init: RequestInit) => {
    assert.equal(url, `${ORIGIN}/api/health`);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'manual');
    assert.ok(init.signal instanceof AbortSignal);
    return Response.json({ ok: true });
  });
  await assert.rejects(probeHealth(ORIGIN, async () => new Response(null, { status: 302 })), /not healthy/);
  await assert.rejects(probeHealth(ORIGIN, async () => Response.json({ ok: false })), /not healthy/);
});

test('health failure preserves the published marker and build configuration', async t => {
  const { cwd, marker, options, calls } = fixture(t);
  const previousEnv = readFileSync(join(cwd, '.env.pages.local'), 'utf8');
  await assert.rejects(runSync({ ...options, probe: async () => { throw new Error('offline'); } }), /offline/);
  assert.equal(readFileSync(marker, 'utf8'), `${OLD}\n`);
  assert.equal(readFileSync(join(cwd, '.env.pages.local'), 'utf8'), previousEnv);
  assert.deepEqual(calls, []);
});

test('a failed deployment leaves its marker old and the next run retries despite the changed env', async t => {
  const { cwd, marker, options, calls } = fixture(t);
  await assert.rejects(runSync({ ...options, publish: async () => { calls.push('failed publish'); throw new Error('push failed'); } }), /push failed/);
  assert.equal(readFileSync(marker, 'utf8'), `${OLD}\n`);
  assert.match(readFileSync(join(cwd, '.env.pages.local'), 'utf8'), new RegExp(`VITE_API_BASE_URL=${API.replaceAll('.', '\\.')}`));
  assert.equal((await runSync(options)).changed, true);
  assert.deepEqual(calls, ['probe', 'build', 'failed publish', 'probe', 'build', 'publish']);
  assert.equal(readFileSync(marker, 'utf8'), `${API}\n`);
  assert.equal(readFileSync(join(cwd, '.deploy/api-url.txt'), 'utf8'), `${API}\n`);
  assert.equal(statSync(join(cwd, '.deploy/api-url.txt')).mode & 0o777, 0o600);
  assert.match(readFileSync(join(cwd, '.env.pages.local'), 'utf8'), /^VITE_BASE_PATH=\/persona-interview\/\n/);
});

test('an already published URL skips probing, building, and publishing', async t => {
  const { marker, options, calls } = fixture(t);
  writeFileSync(marker, `${API}\n`);
  assert.deepEqual(await runSync(options), { changed: false, apiUrl: API });
  assert.deepEqual(calls, []);
});

test('publishing always pushes HEAD even when the deployment helper finds no staged changes', () => {
  const commands: { command: string; args: string[]; cwd: string }[] = [];
  publishPages('/project', '/deployment', (command: string, args: string[], options: { cwd: string }) => {
    commands.push({ command, args, cwd: options.cwd });
  });
  assert.deepEqual(commands, [
    { command: process.execPath, args: ['scripts/deploy-pages.mjs', '/deployment'], cwd: '/project' },
    { command: 'git', args: ['push', '--quiet', 'origin', 'HEAD:main'], cwd: '/deployment' },
  ]);
});
