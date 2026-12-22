import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SERVICE = 'persona-interview-tunnel.service';
const CHECKOUT = process.env.PAGES_CHECKOUT;
const ORIGIN = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com$/;
const execute = (command, args, options = {}) => execFileSync(command, args, {
  encoding: 'utf8', timeout: 240_000, ...options,
});

export function extractTunnelOrigin(journal) {
  // Cloudflared prints the assigned URL on its own boxed banner line.
  const banners = [...journal.matchAll(/^(?:\S+\s+INF\s+)?\|\s*(https:\/\/[^\s|]+)\s*\|\s*$/gm)];
  const origins = banners.map(match => match[1]).filter(url => ORIGIN.test(url));
  if (!origins.length) throw new Error('No valid Quick Tunnel URL in the active process journal.');
  return origins.at(-1);
}

export function discoverTunnelOrigin(run = execute) {
  const pid = String(run('systemctl', ['--user', 'show', SERVICE, '--property=MainPID', '--value'], { timeout: 10_000 })).trim();
  if (!/^[1-9]\d*$/.test(pid)) throw new Error('The Quick Tunnel service has no active MainPID.');
  const journal = run('journalctl', ['--user', '-u', SERVICE, `_PID=${pid}`, '-o', 'cat', '--no-pager'], { timeout: 10_000 });
  return extractTunnelOrigin(String(journal));
}

export async function probeHealth(origin, fetcher = fetch) {
  if (!ORIGIN.test(origin)) throw new Error('Unexpected Quick Tunnel origin.');
  const response = await fetcher(`${origin}/api/health`, {
    method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok || (await response.json())?.ok !== true) throw new Error('The current Quick Tunnel API is not healthy.');
}

export function updatePagesEnv(source, apiUrl) {
  const assignment = /^(?:export[ \t]+)?VITE_API_BASE_URL[ \t]*=.*$/gm;
  if (assignment.test(source)) return source.replace(assignment, `VITE_API_BASE_URL=${apiUrl}`);
  return `${source}${source && !source.endsWith('\n') ? '\n' : ''}VITE_API_BASE_URL=${apiUrl}\n`;
}

function readOptional(file) {
  try { return readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
}

function writePrivate(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, value, { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, file);
}

export function publishPages(cwd, checkout = CHECKOUT, run = execute) {
  if (!checkout) throw new Error('Set PAGES_CHECKOUT to a dedicated Pages checkout.');
  run(process.execPath, ['scripts/deploy-pages.mjs', checkout], { cwd, stdio: 'inherit' });
  // A previous helper run may have committed successfully before its push failed.
  run('git', ['push', '--quiet', 'origin', 'HEAD:main'], { cwd: checkout, stdio: 'inherit' });
}

export async function runSync({
  cwd = process.cwd(), discover = discoverTunnelOrigin, probe = probeHealth,
  build = directory => execute('npm', ['run', 'build:pages'], { cwd: directory, stdio: 'inherit' }),
  publish = publishPages,
} = {}) {
  const project = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
  if (project.name !== 'persona-interview' || !existsSync(join(cwd, 'scripts/deploy-pages.mjs'))) {
    throw new Error('Run this script from the persona-interview project directory.');
  }
  const origin = await discover();
  if (!ORIGIN.test(origin)) throw new Error('Unexpected Quick Tunnel origin.');
  const apiUrl = `${origin}/api`;
  const deployment = join(cwd, '.deploy');
  const marker = join(deployment, 'published-api-url.txt');
  if (readOptional(marker).trim() === apiUrl) return { changed: false, apiUrl };
  await probe(origin);
  mkdirSync(deployment, { recursive: true, mode: 0o700 });
  const env = join(cwd, '.env.pages.local');
  writePrivate(env, updatePagesEnv(readOptional(env), apiUrl));
  writePrivate(join(deployment, 'api-url.txt'), `${apiUrl}\n`);
  await build(cwd);
  await publish(cwd);
  writePrivate(marker, `${apiUrl}\n`);
  return { changed: true, apiUrl };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  runSync().then(result => console.log(result.changed ? `Published API URL: ${result.apiUrl}` : 'The published API URL is current.'))
    .catch(error => { console.error(`Pages URL sync failed: ${error.message}`); process.exitCode = 1; });
}
