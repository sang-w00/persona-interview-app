import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const source = dirname(require.resolve('pdfjs-dist/package.json'));
mkdirSync('public/pdfjs', { recursive: true });
for (const name of ['cmaps', 'standard_fonts']) cpSync(join(source, name), join('public/pdfjs', name), { recursive: true });
