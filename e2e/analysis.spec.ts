import { test, expect, type Page } from '@playwright/test';
import { defaultSetup, type MeetingRun } from '../shared/contracts';
import { groupExchanges, type AnalysisSnapshot, type AudioChunk, type CaptureSession, type JudgeOutput, type AnalysisCapabilities } from '../shared/analysis';
import { measureWav } from '../server/audio-measurements';

async function boundary(page: Page, ended = false) {
  const setup = defaultSetup(); setup.participantName = '합성 지원자'; setup.target.role = '합성 개발자';
  const run: MeetingRun = { id: '11111111-1111-4111-8111-111111111111', setup, meetingUrl: 'https://zoom.us/j/123456789', platform: 'zoom', conversationName: 'synthetic browser test', conversationId: 'synthetic', state: ended ? 'ended' : 'joined', createdAt: Date.now(), updatedAt: Date.now(), transcript: [] };
  const state: AnalysisSnapshot = { meetingId: run.id, captures: [], chunks: [], segments: [], exchanges: [], audioNotes: [], sources: { candidate: 'none', interviewer: 'none' }, metrics: [], notes: [], snapshotHash: 'a'.repeat(64), report: null, reportStale: false, nonverbal: [], history: [], prompts: { version: 'synthetic', refineEnabled: false, includeVideoNotes: true, model: 'synthetic-judge', sttProvider: 'worker', audioNotesSource: 'rules', omniModel: 'synthetic-omni', keepAnswerAudio: false, judgeContext: { basics: true, posting: true, items: true, documents: true, maxChars: 12000 } }, omniNotes: null, omniNotesCurrent: false, audioStored: 0, video: { status: 'not_connected', description: '', sessions: 0, events: 0 }, configured: { stt: true, judge: true, omni: false } };
  const uploads: { source: string; data: Buffer }[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method();
    const reply = (value: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
    if (path === '/api/config') return reply({ configured: false, defaultFaceId: '', faces: [], accessRequired: false, participantId: 'P-synthetic' });
    if (path === '/api/analysis/config') return reply({ version: 'live-analysis-v1', tavus: { configured: false }, stt: { configured: true, model: 'synthetic-stt' }, judge: { configured: true, model: 'synthetic-judge' }, video: { mode: 'on_device_nonverbal', modelConnected: true } } satisfies AnalysisCapabilities);
    if (['/api/documents', '/api/panels'].includes(path)) return reply([]);
    if (path === '/api/draft') return reply(null);
    if (path === '/api/meetings') return reply([run]);
    if (path.endsWith('/sync')) return reply(run);
    if (path.endsWith('/analysis')) { state.exchanges = groupExchanges(state.segments); return reply(state); }
    if (path.endsWith('/analysis/captures') && method === 'POST') {
      expect(request.postDataJSON().consent).toBe(true);
      const capture: CaptureSession = { id: request.postDataJSON().captureId, meetingId: run.id, startedAt: Date.now(), consentVersion: 'live-analysis-v1' }; state.captures.push(capture); return reply(capture, 201);
    }
    if (path.endsWith('/audio')) {
      const source = url.searchParams.get('source')!, data = request.postDataBuffer()!;
      expect(data.subarray(0,4).toString()).toBe('RIFF'); expect(data.length).toBeGreaterThan(44); uploads.push({ source, data });
      expect(measureWav(data).durationMs).toBeLessThanOrEqual(4000);
      const capture = state.captures.at(-1)!, id = `${capture.id}:${source}:${url.searchParams.get('sequence')}`;
      const text = source === 'microphone' ? '제가 캐시를 설계해 지연을 줄였습니다.' : '본인의 기여를 설명해 주세요.';
      const startMs = Number(url.searchParams.get('offsetMs'));
      const chunk: AudioChunk = { id, meetingId: run.id, captureId: capture.id, source: source as AudioChunk['source'], sequence: Number(url.searchParams.get('sequence')), startMs, endMs: startMs + 4000, audioHash: 'synthetic', status: 'completed', text, model: 'synthetic-stt', createdAt: Date.now(), measurements: { durationMs: 4000, voicedMs: 1000, rmsDbfs: -20, clippingFraction: 0, longestSilenceMs: 1000, leadingSilenceMs: 0, trailingSilenceMs: 0 } };
      state.chunks.push(chunk); state.segments.push({ id, role: source === 'microphone' ? 'candidate' : 'interviewer', text, startMs, endMs: startMs + 4000, source: 'live' });
      return reply(chunk);
    }
    if (path.endsWith('/stop')) { state.captures.at(-1)!.stoppedAt = Date.now(); return reply(state.captures.at(-1)); }
    if (path.endsWith('/judge')) {
      expect(request.postDataJSON()).toEqual({ consent: true, background: true, snapshotHash: state.snapshotHash });
      const candidate = state.segments.find(s => s.role === 'candidate')!, interviewer = state.segments.find(s => s.role === 'interviewer')!;
      const criterion = { status: 'assessed' as const, score: 3, reason: '기여를 직접 설명했습니다.', evidence: [{ segmentId: candidate.id, quote: candidate.text }] };
      const output: JudgeOutput = { practice:{answer:{points:63,reason:'본인의 기여가 분명해요.'},audio:{points:null,reason:'미측정'},video:{points:null,reason:'미측정'}}, summary: '구체적 기여가 있으나 측정 기준을 보완할 수 있습니다.', priorities: [], strengths: [], questions: [{ id: 'q1', kind: 'question', parentQuestionId: null, questionIds: [interviewer.id], answerIds: [candidate.id], title: '본인의 기여', relevance: criterion, evidence: criterion, clarity: criterion, improvement: '비교 기준을 더해 주세요.' }], limitations: ['영상 분석은 연결되지 않았습니다.'] };
      state.report = { meetingId: run.id, status: 'completed', snapshotHash: state.snapshotHash, model: 'synthetic-judge', rubricVersion: 'interview-rubric-v1', startedAt: Date.now(), output }; return reply(state.report);
    }
    throw new Error(`Unexpected synthetic route: ${method} ${path}`);
  });
  return { state, uploads, run };
}

test('question evidence and judge UI use the selected transcript and remain usable on mobile', async ({ page }) => {
  const { state } = await boundary(page, true);
  state.segments.push({ id: 'q', role: 'interviewer', text: '본인의 기여는 무엇인가요?', startMs: 0, endMs: 1000, source: 'live' }, { id: 'a', role: 'candidate', text: '제가 캐시를 설계했습니다.', startMs: 2000, endMs: 3000, source: 'live' });
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto('/'); await page.getByRole('button', { name: '회의 기록', exact: true }).click(); await page.getByRole('button', { name: '피드백 보기', exact: true }).click();
  await expect(page.getByRole('button',{name:'질문별 피드백',exact:true})).toBeDisabled();
  const judge = page.getByRole('button', { name: 'AI 평가 시작', exact: true }); await expect(judge).toBeDisabled();
  await page.getByRole('checkbox', { name: /참가자 동의를 받았으며/ }).check(); await judge.click();
  await expect(page.locator('.analysis-summary')).toContainText('측정 기준을 보완');
  await expect(page.locator('.practice-total')).toContainText('63 / 70점');
  await page.getByRole('button',{name:'질문별 피드백 보기'}).click();
  await expect(page.locator('.analysis-rubric')).toHaveCount(3); await expect(page.locator('.analysis-rubric').first()).toContainText('3 / 5');
  await expect(page.locator('.analysis-rubric').first().locator('q')).toHaveText('제가 캐시를 설계했습니다.');
  await page.screenshot({ path: 'test-results/live-analysis-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: 'test-results/live-analysis-mobile.png', fullPage: true }); expect(errors).toEqual([]);
});
test('actual AudioWorklet captures microphone-only WAVs without a display picker, flushes the tail, and releases every device', async ({ page }) => {
  const { uploads, state } = await boundary(page);
  await page.addInitScript(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const state = window as unknown as { capturedTracks: MediaStreamTrack[]; displayRequests: number }; state.capturedTracks = []; state.displayRequests = 0;
    navigator.mediaDevices.getUserMedia = async opts => { const stream = await original(opts); state.capturedTracks.push(...stream.getTracks()); return stream; };
    navigator.mediaDevices.getDisplayMedia = async () => { state.displayRequests++; return navigator.mediaDevices.getUserMedia({ audio: true, video: true }); };
  });
  await page.goto('/'); await page.getByRole('checkbox', { name: /참가자 동의를 받았으며/ }).check();
  await page.getByRole('button', { name: '마이크 전사 시작', exact: true }).click();
  await expect(page.getByRole('button', { name: '전사 중지·저장', exact: true })).toBeVisible();
  await expect.poll(() => uploads.length, { timeout: 15000 }).toBeGreaterThanOrEqual(1);
  await page.getByRole('button', { name: '전사 중지·저장', exact: true }).click();
  await expect(page.getByRole('button', { name: '마이크 전사 시작', exact: true })).toBeVisible({ timeout: 15000 });
  expect(state.captures.every(c => c.stoppedAt)).toBe(true);
  expect(new Set(uploads.map(u => u.source))).toEqual(new Set(['microphone']));
  expect(await page.evaluate(() => (window as unknown as { displayRequests: number }).displayRequests)).toBe(0);
  expect(await page.evaluate(() => (window as unknown as { capturedTracks: MediaStreamTrack[] }).capturedTracks.every(t => t.readyState === 'ended'))).toBe(true);
});
test('optional tab audio mode still captures two channels', async ({ page }) => {
  const { uploads } = await boundary(page);
  await page.addInitScript(() => { navigator.mediaDevices.getDisplayMedia = async () => navigator.mediaDevices.getUserMedia({ audio: true, video: true }); });
  await page.goto('/'); await page.getByRole('checkbox', { name: /참가자 동의를 받았으며/ }).check();
  await page.getByRole('checkbox', { name: /회의 탭 오디오도 함께 수집/ }).check();
  await page.getByRole('button', { name: '회의 탭 선택·전사 시작', exact: true }).click();
  await expect.poll(() => new Set(uploads.map(u => u.source)).size, { timeout: 15000 }).toBe(2);
  await page.getByRole('button', { name: '전사 중지·저장', exact: true }).click();
  await expect(page.getByRole('button', { name: '회의 탭 선택·전사 시작', exact: true })).toBeVisible({ timeout: 15000 });
});
test('camera provides real local frames without sending video to any API', async ({ page }) => {
  await boundary(page); const posts: string[] = [];
  page.on('request', request => { if (request.method() === 'POST') posts.push(request.url()); });
  await page.goto('/'); await page.getByRole('checkbox', { name: /참가자 동의를 받았으며/ }).check();
  await page.locator('summary', { hasText: '카메라 확인' }).click(); await page.getByRole('button', { name: '카메라 미리보기', exact: true }).click();
  await expect(page.getByLabel('내 카메라 미리보기')).toBeVisible();
  await expect(page.locator('.analysis-video > small')).toContainText(/[1-9]\d*개/, { timeout: 10000 });
  await page.getByRole('button', { name: '카메라 중지', exact: true }).click();
  await expect(page.getByLabel('내 카메라 미리보기')).toBeHidden(); expect(posts).toEqual([]);
});
test('analysis is discoverable before an invitation, distinguishes keys and supports a direct link', async ({ page }) => {
  await boundary(page);
  await page.route('**/api/meetings', route => route.fulfill({ contentType: 'application/json', body: '[]' }));
  await page.route('**/api/analysis/config', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ version: 'live-analysis-v1', tavus: { configured: true }, stt: { configured: false, model: 'gpt-transcribe' }, judge: { configured: false, model: 'gpt-4.1-mini' }, video: { mode: 'on_device_nonverbal', modelConnected: true } } satisfies AnalysisCapabilities) }));
  await page.goto('/');
  await expect(page.getByRole('region', { name: '페르소나 스튜디오' })).toBeVisible();
  await page.getByRole('button', { name: '전사·평가', exact: true }).click();
  await expect(page.getByRole('heading', { name: '실시간 전사 · 질문별 평가', exact: true })).toBeVisible();
  await expect(page.locator('.analysis-services article').nth(0)).toContainText('사용 설정됨');
  await expect(page.locator('.analysis-services article').nth(1)).toContainText('준비 중');
  await expect(page.locator('.analysis-services article').nth(2)).toContainText('준비 중');
  await expect(page.getByRole('heading', { name: '아직 초대한 회의가 없습니다' })).toBeVisible();
  await expect(page.getByRole('button', { name: '카메라 미리보기', exact: true })).toBeDisabled();
  await page.getByRole('checkbox', { name: /내 카메라를 이 기기에서 미리봅니다/ }).check();
  await expect(page.getByRole('button', { name: '카메라 미리보기', exact: true })).toBeEnabled();
  await page.reload();
  await expect(page.getByRole('heading', { name: '실시간 전사 · 질문별 평가', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '면접 준비하기', exact: true }).click(); await expect(page).not.toHaveURL(/#analysis$/);
  await page.getByRole('button', { name: '전사·평가', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('ended review generates a single paragraph beside the score and ties a synchronized example to its answer', async ({page})=>{
  const fixture=await boundary(page,true);
  fixture.run.captureConsent='camera-mic-v1';
  fixture.state.finalFeedback={key:'b'.repeat(64),status:'ready'};
  fixture.state.segments=[{id:'q',role:'interviewer',source:'live',text:'어떤 일을 했나요?',startMs:1000,endMs:1800},{id:'a',role:'candidate',source:'live',text:'음, 제가 분석했습니다.',startMs:2500,endMs:4200}];
  fixture.state.notes=[{id:'av:a:2800',channel:'audiovisual',exchangeId:'q-q',index:0,answerId:'a',t:2800,endMs:3100,pattern:'gaze_filler',text:'“음”이라고 말할 때 잠시 시선이 화면 밖을 향했어요. 이어서 분석한 일을 설명했어요.',values:{overlapMs:300}}];
  let calls=0;
  await page.route('**/analysis/final-feedback',r=>{
    expect(r.request().postDataJSON().consent).toBe(true);calls++;
    fixture.state.finalFeedback={key:'b'.repeat(64),status:'completed',paragraph:'본인의 역할을 분명히 전했어요. 다음에는 결과도 한 문장으로 덧붙여 보세요.'};
    return r.fulfill({json:fixture.state.finalFeedback});
  });
  await page.goto('/');
  const open=async()=>{await page.getByRole('button',{name:'회의 기록',exact:true}).click();await page.getByRole('button',{name:'피드백 보기',exact:true}).click();};
  await open();
  await expect(page.getByRole('region',{name:'연습 결과'})).toHaveCount(0);
  await page.getByRole('button',{name:'AI 평가 시작'}).click();
  const score=page.getByRole('region',{name:'연습 결과'});
  await expect(score.getByRole('region',{name:'AI 한 문단 피드백'})).toContainText('본인의 역할을 분명히');
  await page.getByRole('button',{name:'관찰 기록',exact:true}).click();
  await page.getByRole('button',{name:/부터 관찰 1건/}).click();
  await expect(page.locator('.chart-events')).toContainText('이어서 분석한 일을');
  await page.reload();await open();
  await expect(score.getByRole('region',{name:'AI 한 문단 피드백'})).toContainText('결과도 한 문장');
  expect(calls).toBe(1);
});
