import { defaultSetup, type MeetingRun } from '../shared/contracts';
import { ARCHIVE_CONSENT } from '../shared/interview-archive';
import { createServer as createViteServer } from 'vite';
import react from '@vitejs/plugin-react';
import { createApp } from '../server/app';
import { Store } from '../server/store';

process.env.APP_FRONTEND_ORIGIN = 'http://127.0.0.1:5197';
delete process.env.APP_ACCESS_TOKEN;
process.env.APP_SESSION_SECRET = 'only-for-split-browser-test-session-secret';
process.env.ADMIN_KEY = 'split-admin-fixture';
process.env.VITE_API_BASE_URL = 'http://127.0.0.1:8797/api';
delete process.env.TAVUS_API_KEY;
delete process.env.TAVUS_FACE_ID;
delete process.env.APP_ORIGIN;
const store = new Store(':memory:');
const archivedSetup = defaultSetup();
archivedSetup.participantName = '합성 기록 참가자';
archivedSetup.target.role = '합성 연구 분야';
const archived: MeetingRun = { id: '456cb119-d555-4e0b-ad7e-ae3dc3017081', setup: archivedSetup, archiveConsent: ARCHIVE_CONSENT,
  meetingUrl: '', platform: 'meet', state: 'ended', createdAt: 100, updatedAt: 200, conversationName: '',
  transcript: [{ role: 'assistant', text: '합성 면접 질문입니다.' }, { role: 'user', text: '합성 면접 답변입니다.' }] };
store.put('meeting', archived.id, 'archive-fixture', archived);
store.put('judge_report', archived.id, 'archive-fixture', { meetingId: archived.id, startedAt: 300, model: 'fixture', status: 'completed',
  output: { summary: '합성 평가 요약입니다.', strengths: [], questions: [], priorities: [], limitations: [],
    practice: { answer: { points: 61, reason: '합성 근거' }, audio: { points: null, reason: '자료 없음' }, video: { points: null, reason: '자료 없음' } } } });
store.put('final_feedback', archived.id, 'archive-fixture', { meetingId: archived.id, status: 'completed', paragraph: '합성 문단 피드백입니다.' });
const api = createApp(store, undefined, { serveStatic: false }).listen(8797, '127.0.0.1');
const web = await createViteServer({ configFile: false, root: process.cwd(), plugins: [react()], base: '/Persona-Interview/', server: { host: '127.0.0.1', port: 5197, strictPort: true } });
await web.listen();
console.log('Cross-origin browser fixture ready on http://127.0.0.1:5197/Persona-Interview/');
let closing = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
  if (closing) return; closing = true;
  await web.close();
  api.closeAllConnections();
  await new Promise<void>(resolve => api.close(() => resolve()));
  store.close(); process.exit(0);
});
