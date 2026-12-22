import { test, expect, type Page } from '@playwright/test';
import { defaultSetup, type MeetingRun } from '../shared/contracts';
import { groupExchanges, type AnalysisCapabilities, type AnalysisSnapshot, type AudioChunk, type CaptureSession } from '../shared/analysis';
import type { NonverbalSession } from '../nonverbal/src/session/summary';

// The live (microphone) analysis and the nonverbal (camera) analysis share the invitation, meeting and feedback screens.
// The camera uses bundled models and Chromium's fake device. External AI services are never called.

type CameraGrant = { stream?: MediaStream; allow: () => void };
type TestWindow = Window & { pendingCamera: CameraGrant };

const capabilities: AnalysisCapabilities = { version: 'live-analysis-v1', tavus: { configured: false }, stt: { configured: true, model: 'synthetic-stt' }, judge: { configured: true, model: 'synthetic-judge' }, video: { mode: 'on_device_nonverbal', modelConnected: true } };

async function meetingBoundary(page: Page, state: MeetingRun['state']) {
  const setup = defaultSetup(); setup.participantName = '합성 지원자'; setup.target.role = '합성 개발자';
  const run: MeetingRun = { id: '22222222-2222-4222-8222-222222222222', setup, meetingUrl: 'https://zoom.us/j/123456789', platform: 'zoom', conversationName: 'synthetic merged test', conversationId: 'synthetic', state, createdAt: Date.now() - 60_000, updatedAt: Date.now(), transcript: [] };
  const snapshot: AnalysisSnapshot = { meetingId: run.id, captures: [], chunks: [], segments: [], exchanges: [], audioNotes: [], sources: { candidate: 'none', interviewer: 'none' }, metrics: [], notes: [], snapshotHash: 'a'.repeat(64), report: null, reportStale: false, nonverbal: [], history: [], prompts: { version: 'synthetic', refineEnabled: false, includeVideoNotes: true, model: 'synthetic-judge', sttProvider: 'worker', audioNotesSource: 'rules', omniModel: 'synthetic-omni', keepAnswerAudio: false, judgeContext: { basics: true, posting: true, items: true, documents: true, maxChars: 12000 } }, omniNotes: null, omniNotesCurrent: false, audioStored: 0, video: { status: 'not_connected', description: '', sessions: 0, events: 0 }, configured: { stt: true, judge: true, omni: false } };
  const uploads: string[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method();
    const reply = (value: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
    if (path === '/api/config') return reply({ configured: false, defaultFaceId: '', faces: [], accessRequired: false, participantId: 'P-synthetic' });
    if (path === '/api/analysis/config') return reply(capabilities);
    if (['/api/documents', '/api/panels'].includes(path)) return reply([]);
    if (path === '/api/draft') return reply(null);
    if (path === '/api/meetings') return reply([run]);
    if (path.endsWith('/sync')) return reply(run);
    if (path.endsWith('/analysis')) { snapshot.exchanges = groupExchanges(snapshot.segments); return reply(snapshot); }
    if (path.endsWith('/analysis/captures') && method === 'POST') {
      const capture: CaptureSession = { id: request.postDataJSON().captureId, meetingId: run.id, startedAt: Date.now(), consentVersion: 'live-analysis-v1' }; snapshot.captures.push(capture); return reply(capture, 201);
    }
    if (path.endsWith('/audio')) {
      const capture = snapshot.captures.at(-1)!, sequence = Number(url.searchParams.get('sequence')), startMs = Number(url.searchParams.get('offsetMs'));
      const chunk: AudioChunk = { id: `${capture.id}:microphone:${sequence}`, meetingId: run.id, captureId: capture.id, source: 'microphone', sequence, startMs, endMs: startMs + 4000, audioHash: 'synthetic', status: 'completed', text: '제가 캐시를 설계해 지연을 줄였습니다.', model: 'synthetic-stt', createdAt: Date.now(), measurements: { durationMs: 4000, voicedMs: 1000, rmsDbfs: -20, clippingFraction: 0, longestSilenceMs: 1000, leadingSilenceMs: 0, trailingSilenceMs: 0 } };
      uploads.push(chunk.id); snapshot.chunks.push(chunk); snapshot.segments.push({ id: chunk.id, role: 'candidate', text: chunk.text, startMs, endMs: startMs + 4000, source: 'live' });
      return reply(chunk);
    }
    if (path.endsWith('/stop')) { snapshot.captures.at(-1)!.stoppedAt = Date.now(); return reply(snapshot.captures.at(-1)); }
    throw new Error(`Unexpected synthetic route: ${method} ${path}`);
  });
  return { run, snapshot, uploads };
}

test('invitation separates microphone and camera consent and releases a late camera grant', async ({ page, context }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/config', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ configured: false, defaultFaceId: '', faces: [], participantId: 'P-browser-test', accessRequired: false }) }));
  await page.route('**/api/meetings**', route => route.fulfill({ contentType: 'application/json', body: '[]' }));
  await context.grantPermissions(['microphone', 'camera']);
  await page.goto('/?nonverbalDelegate=CPU');
  await page.getByLabel('참가자 이름').fill('서연'); await page.getByLabel('지원 기관', { exact: true }).fill('연구소'); await page.getByLabel('직무 또는 연구 분야').fill('AI 시스템 연구원');
  for (const next of ['다음: 면접 조건', '다음: 모집요강', '다음: 자료', '다음: 면접관', '연습 메모', '다음: 회의 초대']) await page.getByRole('button', { name: next }).click();
  await expect(page.getByRole('heading', { name: '시작하기 전에 확인할게요' })).toBeVisible();
  const invitation = page.getByRole('checkbox', { name: /이 회의에 AI 면접관이 참여/ });
  await expect(invitation).not.toBeChecked();
  await expect(page.getByRole('checkbox', {name:/내 마이크·카메라/})).not.toBeChecked();
  await page.getByRole('button', { name: '마이크', exact: true }).click();
  await expect(page.getByRole('heading', { name: /마이크 확인/ })).toBeVisible();
  await page.getByRole('button', { name: '카메라', exact: true }).click();
  await expect(page.getByRole('heading', { name: /카메라 기준 자세/ })).toBeVisible();
  const camera = page.getByRole('checkbox', { name: /카메라 영상을 이 기기 안에서만 분석/ });
  await camera.check();
  await expect(page.getByRole('button', { name: '카메라 켜기', exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/merged-invitation-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.evaluate(() => {
    const media = navigator.mediaDevices;
    const acquire = media.getUserMedia.bind(media);
    let allow!: () => void;
    const gate = new Promise<void>(resolve => { allow = resolve; });
    const pending: CameraGrant = { allow };
    (window as unknown as TestWindow).pendingCamera = pending;
    media.getUserMedia = async constraints => {
      const stream = await acquire(constraints);
      if (constraints?.video) {
        pending.stream = stream;
        await gate;
      }
      return stream;
    };
  });
  await page.getByRole('button', { name: '카메라 켜기', exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!(window as unknown as TestWindow).pendingCamera.stream), { timeout: 20000 }).toBe(true);
  await camera.uncheck();
  await page.getByRole('button', { name: '초대 링크', exact: true }).click();
  await expect(invitation).not.toBeChecked();
  await page.evaluate(() => (window as unknown as TestWindow).pendingCamera.allow());
  await expect.poll(() => page.evaluate(() => (window as unknown as TestWindow).pendingCamera.stream?.getVideoTracks()[0]?.readyState)).toBe('ended');
  await page.request.delete('/api/data'); expect(errors).toEqual([]);
});

test('meeting view keeps the nonverbal panel usable while the microphone transcription runs', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const { uploads, snapshot } = await meetingBoundary(page, 'joined');
  await page.goto('/');
  const nonverbal = page.getByRole('region', { name: '비언어 분석' }), analysis = page.getByRole('region', { name: '실시간 전사와 질문별 평가' });
  await expect(nonverbal).toBeVisible(); await expect(analysis).toBeVisible();
  // Both sit below the interviewer area without overlapping each other.
  const [room, upper, lower] = await Promise.all([page.locator('.meeting-room').boundingBox(), nonverbal.boundingBox(), analysis.boundingBox()]);
  expect(upper!.y).toBeGreaterThanOrEqual(room!.y + room!.height); expect(lower!.y).toBeGreaterThanOrEqual(upper!.y + upper!.height);
  await page.getByRole('checkbox', { name: /참가자 동의를 받았으며/ }).check();
  await page.getByRole('button', { name: '마이크 전사 시작', exact: true }).click();
  await expect(page.getByRole('button', { name: '전사 중지·저장', exact: true })).toBeVisible();
  // Agreeing to camera analysis while the microphone is recording must not disturb the capture.
  // The panel replaces the consent checkbox with its controls, so click instead of waiting for a checked state.
  await nonverbal.getByRole('checkbox', { name: /카메라 영상을 이 기기 안에서만 분석/ }).click();
  await expect(nonverbal.getByRole('button', { name: '분석 시작', exact: true })).toBeEnabled();
  await expect.poll(() => uploads.length, { timeout: 15000 }).toBeGreaterThanOrEqual(1);
  await page.screenshot({ path: 'test-results/merged-meeting-desktop.png', fullPage: true });
  await page.getByRole('button', { name: '전사 중지·저장', exact: true }).click();
  await expect(page.getByRole('button', { name: '마이크 전사 시작', exact: true })).toBeVisible({ timeout: 15000 });
  expect(snapshot.captures.every(capture => capture.stoppedAt)).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(errors).toEqual([]);
});

test('feedback view shows the transcript analysis together with the stored nonverbal record', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const { run, snapshot } = await meetingBoundary(page, 'ended');
  snapshot.segments.push({ id: 'q', role: 'interviewer', text: '본인의 기여는 무엇인가요?', startMs: 0, endMs: 1000, source: 'live' }, { id: 'a', role: 'candidate', text: '제가 캐시를 설계했습니다.', startMs: 2000, endMs: 3000, source: 'live' });
  const startedAt = run.createdAt + 5_000;
  const session: NonverbalSession = { schemaVersion: 1, sessionId: 'synthetic-session', meetingId: run.id, rubricVersion: 'synthetic', modelVersions: {}, status: 'succeeded', clock: { unit: 'epoch-ms', startedAt, endedAt: startedAt + 30_000 },
    baseline: { source: 'default', values: {} }, quality: { frames: 600, meanFps: 20, lowFps: false, faceDetectedRatio: 0.95, poseDetectedRatio: 0.9, missingSpans: [], droppedEvents: 0 }, metrics: { screenGazeRatio: 0.8, smileRatio: null, blinkPerMin: null },
    events: [{ id: 'synthetic-event', ruleId: 'gaze_away', direction: 'left', startMs: startedAt + 4_000, endMs: startedAt + 9_000, confirmedMs: startedAt + 7_000, peakMs: startedAt + 8_000, severity: 'caution', open: false, measures: {}, knownRatio: 1, captureIds: [] }] };
  await page.goto('/');
  // Same database name, version and stores as nonverbal/src/storage/idb.ts; nothing leaves the browser.
  await page.evaluate(record => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('persona-nonverbal', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('sessions', { keyPath: 'sessionId' }).createIndex('meetingId', 'meetingId');
      request.result.createObjectStore('captures', { keyPath: 'id' }).createIndex('sessionId', 'sessionId');
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => { const tx = request.result.transaction('sessions', 'readwrite'); tx.objectStore('sessions').put(record); tx.oncomplete = () => { request.result.close(); resolve(); }; tx.onerror = () => reject(tx.error); };
  }), session);
  await page.getByRole('button', { name: '회의 기록', exact: true }).click(); await page.getByRole('button', { name: '피드백 보기', exact: true }).click();
  await expect(page.getByRole('heading', { name: '면접 리포트' })).toBeVisible();
  await page.getByRole('button', { name:'전사 노트' }).click();
  await expect(page.locator('.report-transcript')).toContainText('제가 캐시를 설계했습니다.');
  await page.getByRole('button', { name:'관찰 기록' }).click();
  await page.getByText('기기에 저장된 비언어 감지 기록',{exact:true}).click();
  const review = page.getByLabel('비언어 감지 기록');
  await expect(review).toBeVisible(); await expect(review).toContainText('시선 이탈 지속'); await expect(review).toContainText('왼쪽'); await expect(review).toContainText('화면 응시 80%');
  await expect(page.locator('.ready')).toContainText('면접 종료 확인');
  await page.screenshot({ path: 'test-results/merged-feedback-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(errors).toEqual([]);
});

test('VC demo rehearses the edited questions and sends only the selected deck to an English invite', async ({ page }) => {
  const { zipSync, strToU8 } = await import('fflate');
  const parts: Record<string, Uint8Array> = { '[Content_Types].xml': strToU8('<Types/>') };
  for (let i = 1; i <= 10; i++) parts['ppt/slides/slide'+i+'.xml'] = strToU8('<p:sld><a:p><a:r><a:t>Pitch slide number ' + i + '</a:t></a:r></a:p></p:sld>');
  await page.route('**/api/config', route => route.fulfill({ json: { configured: true, faces: [{id:'r8495a788aa1',name:'이 대표'}], participantId:'P-test' } }));
  await page.route('**/api/analysis/config', route => route.fulfill({json:{stt:{configured:true}}}));
  const invitations: MeetingRun['setup'][] = [];
  await page.route('**/api/meetings', route => {
    if (route.request().method() === 'GET') return route.fulfill({json:[]});
    const body = route.request().postDataJSON();
    invitations.push(body.setup);
    return route.fulfill({json:{...body,id:body.requestId,state:'failed',createdAt:Date.now(),transcript:[]}});
  });
  await page.goto('/?demo=rehearse');
  await page.getByLabel('Founder').fill('Demo founder');
  await page.getByRole('textbox',{name:'Customer demand',exact:true}).fill('What is your pilot metric?');
  await page.locator('input[type=file]').setInputFiles({ name:'pitch.pptx', mimeType:'application/octet-stream', buffer:Buffer.from(zipSync(parts)) });
  await page.getByText('Preview the text shared with Alex').click();
  await expect(page.locator('.pitch details')).toContainText('Pitch slide number 10');
  await page.reload();
  await expect(page.getByRole('textbox',{name:'Customer demand',exact:true})).toHaveValue('What is your pilot metric?');
  await page.getByText('Rehearse without a call').click();
  await expect(page.getByRole('heading')).toHaveText("Hi, I'm Alex Lee. I'll be your AI interviewer today. Nice to meet you.");
  await page.getByText('Next',{exact:true}).click();
  await expect(page.getByRole('heading')).toHaveText(/What’s your business model/);
  await page.getByText('Next',{exact:true}).click();
  await page.getByText('Next',{exact:true}).click();
  await expect(page.getByRole('heading')).toHaveText('What is your pilot metric?');
  await page.getByText('Next',{exact:true}).click();
  await expect(page.getByRole('heading')).toHaveText(/That concludes our interview/);
  await page.getByText('Back to setup').click();
  expect(invitations).toHaveLength(0);
  await page.goto('/?demo=vc');
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await expect(page.getByLabel('참가자 이름')).toHaveValue('Demo founder');
  await click('페르소나 편집하기');
  await page.getByRole('button', { name: /면접관 1.*Alex Lee/ }).click();
  await click('이 대표 아바타 선택');
  await expect(page.getByRole('button', {name: /근거 검증자/})).toHaveAttribute('aria-pressed','true');
  await expect(page.getByRole('button', {name: /근거 검증자/})).toContainText('주장의 근거와 놓친 대안을 짧고 직접적으로 물어요.');
  await page.getByRole('button', {name: /공감형 코치/}).click();
  await page.getByRole('button', {name: /근거 검증자/}).click();
  await click('연습 메모');
  await click('다음: 기본 정보');
  await click('다음: 면접 조건');
  await expect(page.getByLabel('면접 언어')).toHaveValue('en');
  await click('다음: 모집요강');
  await click('다음: 자료');
  await expect(page.getByRole('checkbox',{name:'pitch.pptx'})).toBeChecked();
  await click('다음: 면접관');
  await click('연습 메모');
  await click('다음: 회의 초대');
  await page.getByLabel('Zoom 또는 Google Meet 초대 링크').fill('https://meet.google.com/abc-defg-hij');
  await page.getByRole('checkbox', {name:/이 회의에 AI 면접관/}).check();
  await page.getByRole('checkbox', {name:/내 마이크·카메라/}).check();
  await click('AI 면접관 초대하기');
  await expect(page.getByRole('heading',{name:'참가 실패'})).toBeVisible({timeout:15000});
  expect(invitations[0].panel[0].attributes).toMatchObject({ role: 'Early-stage VC Partner', expertise: 'AI, EdTech, SaaS',
    strictness: 3, depth: 3, temperament: 'direct', focus: ['시장성','차별성','고객 수요'] });
  expect(invitations).toHaveLength(1);
  expect(invitations[0].language).toBe('en');
  expect(invitations[0].pitchQuestions?.[2]).toBe('What is your pilot metric?');
  expect(invitations[0].documentIds).toHaveLength(1);
});
