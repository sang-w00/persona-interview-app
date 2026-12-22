import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig(({ mode }) => {
  const values = loadEnv(mode, process.cwd(), 'VITE_');
  const base = process.env.VITE_BASE_PATH || values.VITE_BASE_PATH || '/';
  return { base, plugins: [react()], server: { host: '127.0.0.1', port: 5193, strictPort: true, proxy: { '/api': `http://127.0.0.1:${Number(process.env.PORT || 8793)}` } }, build: { target: 'es2022' } };
});
