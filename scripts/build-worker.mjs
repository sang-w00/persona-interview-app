import { build } from 'esbuild';
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync, cpSync } from 'node:fs';
import { join, extname } from 'node:path';
const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.bcmap': 'application/octet-stream', '.ttf': 'font/ttf', '.otf': 'font/otf', '.pfb': 'application/octet-stream' };
const assets = {};
function visit(path, prefix = '') {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (['server', '.openai'].includes(entry.name)) continue;
    const filename = join(path, entry.name), key = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) visit(filename, key);
    else assets[key] = { body: readFileSync(filename).toString('base64'), contentType: types[extname(filename)] || 'application/octet-stream' };
  }
}
visit('dist');
mkdirSync('dist/server', { recursive: true });
await build({ entryPoints: ['server/worker.ts'], outfile: 'dist/server/index.js', bundle: true, format: 'esm', platform: 'node', target: 'es2022', minify: true, external: ['cloudflare:*', 'node:*'],
  define: { 'process.env.NODE_ENV': '"production"' },
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire('file:///persona-interview/worker.js');" },
  plugins: [{ name: 'frontend-assets', setup(builder) {
    builder.onResolve({ filter: /^persona:assets$/ }, () => ({ path: 'assets', namespace: 'persona' }));
    builder.onLoad({ filter: /.*/, namespace: 'persona' }, () => ({ contents: `export const assets=${JSON.stringify(assets)};`, loader: 'js' }));
  } }],
});
const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
delete config.d1_databases;
writeFileSync('dist/server/wrangler.json', JSON.stringify({ ...config, main: 'index.js' }, null, 2));
if (existsSync('.openai/hosting.json')) {
  mkdirSync('dist/.openai', { recursive: true });
  cpSync('.openai/hosting.json', 'dist/.openai/hosting.json');
}
console.log(`Worker built with ${Object.keys(assets).length} bundled frontend resources.`);
