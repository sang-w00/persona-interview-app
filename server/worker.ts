import { env } from 'cloudflare:workers';
import { httpServerHandler } from 'cloudflare:node';
import { assets } from 'persona:assets';
import { createApp } from './app';
import { D1Store, type D1Database } from './d1-store';

for (const name of ['TAVUS_API_KEY', 'TAVUS_FACE_ID', 'APP_ORIGIN', 'APP_ACCESS_TOKEN', 'OPENAI_API_KEY', 'STT_API_KEY', 'STT_BASE_URL', 'STT_MODEL', 'JUDGE_API_KEY', 'JUDGE_BASE_URL', 'JUDGE_MODEL']) {
  const value = env[name];
  if (typeof value === 'string') process.env[name] = value;
}
const app = createApp(new D1Store(env.DB as D1Database), undefined, { serveStatic: false, hosted: true });
app.listen(3000);
const api = httpServerHandler({ port: 3000 });

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return api.fetch(request);
    if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405 });
    const resource = assets[url.pathname] || (!url.pathname.includes('.') ? assets['/index.html'] : undefined);
    if (!resource) return new Response('Not found', { status: 404 });
    return new Response(request.method === 'HEAD' ? null : Buffer.from(resource.body, 'base64'), {
      headers: { 'Content-Type': resource.contentType, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
        'Cache-Control': url.pathname.startsWith('/assets/') ? 'private, max-age=31536000, immutable' : 'private, no-cache' },
    });
  },
};
