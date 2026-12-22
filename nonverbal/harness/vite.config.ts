import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// Standalone development server excluded from the application build.
// Run npm run nonverbal:assets to prepare the ignored harness models.
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  publicDir: fileURLToPath(new URL('./public', import.meta.url)),
  server: { host: '127.0.0.1', port: 5199, strictPort: true },
  build: { target: 'es2022' },
});
