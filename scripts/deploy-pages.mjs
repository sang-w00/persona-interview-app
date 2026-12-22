import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const checkout = process.argv[2];
if (!checkout || !existsSync(join(checkout, '.git'))) throw new Error('Pass the deployment repository checkout path.');
const source = resolve('dist-pages');
if (!existsSync(join(source, 'index.html'))) throw new Error('Build the GitHub Pages frontend first.');
if (existsSync(join(source, 'server')) || existsSync(join(source, '.openai'))) throw new Error('The Pages artifact must contain only the frontend.');
const html = readFileSync(join(source, 'index.html'), 'utf8');
if (!html.includes('Persona Interview')) throw new Error('Unexpected frontend build.');
const remote = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: checkout, encoding: 'utf8' }).trim();
const destination = process.env.PAGES_REPOSITORY;
if (!destination || !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(destination) ||
    remote.replace(/\.git$/, '') !== 'https://github.com/' + destination) {
  throw new Error('Set PAGES_REPOSITORY to the exact owner/repo of the dedicated GitHub Pages checkout.');
}
if (existsSync(join(checkout, 'package.json')) || resolve(checkout) === process.cwd()) {
  throw new Error('Refusing to publish into a source checkout.');
}
// Open tabs fetch the vision and analyzer chunks only when an interview starts.
// Follow references from each original entry point so retained files age out.
const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
const recent = git('log', '--all', '-6', '--format=%H', '--', 'index.html').trim().split('\n')
  .filter(rev => rev && git('show', rev + ':index.html') !== html).slice(0, 5);
const retained = new Map();
for (const revision of recent) {
  const files = git('ls-tree', '-r', '--name-only', revision, '--', 'assets').split('\n')
    .map(path => path.replace(/^assets\//, ''))
    .filter(name => /^[\w.-]+-[\w-]{8}\.(?:m?js|css)$/.test(name));
  const queue = [git('show', revision + ':index.html')];
  const seen = new Set();
  for (const text of queue) {
    for (const name of files) {
      if (seen.has(name) || !text.includes(name)) continue;
      seen.add(name);
      const path = 'assets/' + name;
      const content = git('show', revision + ':' + path);
      if (!existsSync(join(source, path))) retained.set(path, content);
      if (name.endsWith('.js')) queue.push(content);
    }
  }
}
for (const name of readdirSync(checkout)) if (!['.git', 'README.md'].includes(name)) rmSync(join(checkout, name), { recursive: true, force: true });
cpSync(source, checkout, { recursive: true });
for (const [path, content] of retained) writeFileSync(join(checkout, path), content);
writeFileSync(join(checkout, '.nojekyll'), '');
writeFileSync(join(checkout, 'README.md'), '# Persona Interview\n\nPublished web frontend. The API, credentials, and interview records run on a separate Linux server and are not included here.\n');
execFileSync('git', ['add', '--all'], { cwd: checkout, stdio: 'inherit' });
const changed = execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: checkout, encoding: 'utf8' }).trim();
if (!changed) { console.log('The published frontend is already current.'); process.exit(0); }
execFileSync('git', ['-c', 'user.name=Persona Interview Deploy', '-c', 'user.email=deploy@users.noreply.github.com', 'commit', '--quiet', '-m', 'Deploy Persona Interview frontend'], { cwd: checkout, stdio: 'inherit' });
execFileSync('git', ['push', '--quiet', '-u', 'origin', 'HEAD:main'], { cwd: checkout, stdio: 'inherit' });
console.log(`Published ${changed.split('\n').length} frontend files to ${remote}`);
