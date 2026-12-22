import { collectArchiveTranscripts } from './archive-transcripts';
import { TavusClient } from './tavus';
import { createApp } from './app';
import { Store } from './store';
import { parseDocument } from './documents';
import { splitBackendConfig } from './session';
const host = process.env.BIND_HOST || '127.0.0.1';
if (!process.env.APP_ORIGIN && process.env.NODE_ENV !== 'production') process.env.APP_ORIGIN = 'http://127.0.0.1:5193';
if (!['127.0.0.1', 'localhost', '::1'].includes(host) && !process.env.APP_ACCESS_TOKEN) throw new Error('외부 주소로 실행하려면 APP_ACCESS_TOKEN을 설정해야 합니다.');
const port = Number(process.env.PORT || 8793);
const split = splitBackendConfig();
const store = new Store();
const client = new TavusClient();
const server = createApp(store, client, { parseDocument, serveStatic: !split }).listen(port, host, () => console.log(`Persona Interview API: http://${host}:${port}`));
let collecting: Promise<void> | undefined;
const timer = setInterval(() => {
  if (!collecting) collecting = collectArchiveTranscripts(store, client)
    .catch(() => console.error('Could not refresh archived interview transcripts'))
    .finally(() => { collecting = undefined; });
}, 60_000).unref();
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  clearInterval(timer);
  server.close(async () => { await collecting; store.close(); process.exit(0); });
});
