import { test, expect, type Page } from '@playwright/test';
import { defaultSetup, type MeetingRun, type Setup } from '../shared/contracts';
import { groupExchanges, type AnalysisSegment } from '../shared/analysis';

async function tavusBoundary(page: Page, configured = true, lostResponse = false) {
  const runs: MeetingRun[] = [], invitations: { setup: Setup; requestId: string; meetingUrl: string; consent: boolean }[] = [];
  let joined = false;
  await page.route('**/api/analysis/config', route => route.fulfill({json:{stt:{configured:true},judge:{configured:false},video:{modelConnected:true},tavus:{configured:true}}}));
  await page.route('**/api/config', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ configured, defaultFaceId: '', faces: configured ? [{ id: 'test_face', name: 'Tavus interview face' }] : [], participantId: 'P-browser-test', accessRequired: false }) }));
  await page.route('**/api/meetings**', async route => {
    const path = new URL(route.request().url()).pathname, method = route.request().method();
    const reply = (value: unknown, status = 200) => route.fulfill({ contentType: 'application/json', status, body: JSON.stringify(value) });
    if (path === '/api/meetings' && method === 'GET') return reply(runs);
    if (path === '/api/meetings' && method === 'POST') {
      const value = route.request().postDataJSON(); invitations.push(value);
      const run: MeetingRun = { id: value.requestId, setup: value.setup, meetingUrl: value.meetingUrl, platform: value.meetingUrl.includes('zoom.us') ? 'zoom' : 'meet', conversationName: `PERSONA_INTERVIEW ${value.requestId}`, conversationId: 'test_conversation', state: 'requested', createdAt: Date.now(), updatedAt: Date.now(), transcript: [] }; runs.push(run);
      if (lostResponse) { lostResponse = false; return route.abort('failed'); } return reply(run, 201);
    }
    const run = runs.find(run => path.includes(run.id));
    if (run && path.endsWith('/device-events') && method === 'POST') return reply({status:route.request().postDataJSON().status});
    if (run && path.endsWith('/analysis/captures') && method === 'POST') return reply({id:route.request().postDataJSON().captureId,startedAt:Date.now(),meetingId:run.id},201);
    if (run && path.endsWith('/audio') && method === 'POST') return reply({status:'completed'});
    if (run && path.includes('/analysis')) {
      const segments: AnalysisSegment[] = run.transcript.map((t, i) => ({ id: `test-turn-${i}`, role: t.role === 'user' ? 'candidate' : 'interviewer', text: t.text, startMs: null, endMs: null, source: 'tavus' }));
      return reply({ meetingId: run.id, captures: [], chunks: [], segments, exchanges: groupExchanges(segments), audioNotes: [], sources: { candidate: 'tavus', interviewer: 'tavus' }, metrics: [], notes: [], snapshotHash: 'a'.repeat(64), report: null, reportStale: false, nonverbal: [], history: [], omniNotes: null, omniNotesCurrent: false, audioStored: 0, prompts: { version: 'synthetic', refineEnabled: false, includeVideoNotes: true, model: 'synthetic-judge', sttProvider: 'worker', audioNotesSource: 'rules', omniModel: 'synthetic-omni', keepAnswerAudio: false, judgeContext: { basics: true, posting: true, items: true, documents: true, maxChars: 12000 } }, video: { status: 'not_connected', description: '', sessions: 0, events: 0 }, configured: { stt: false, judge: false, omni: false } });
    }
    if (run && path.endsWith('/sync')) { if (joined && run.state !== 'ended') run.state = 'joined'; return reply(run); }
    if (run && path.endsWith('/end')) { run.state = 'ended'; return reply(run); }
    if (run && method === 'DELETE') { runs.splice(runs.indexOf(run), 1); return reply({ ok: true }); }
    throw new Error(`Unexpected meeting route: ${method} ${path}`);
  });
  return { invitations, runs, confirmJoin: () => { joined = true; } };
}
function section(page: Page, label: string) {
  return page.locator('.prep-sections').getByRole('button', { name: label, exact: true }).click();
}
async function detail(page: Page, label: string) {
  await section(page, '세부 설정');
  await page.getByRole('navigation', { name: '세부 항목' }).getByRole('button', { name: label, exact: true }).click();
}
async function basics(page: Page) {
  await page.goto('/'); await expect(page).toHaveTitle('Persona Interview');
  await expect(page.getByRole('heading', { name: '어떤 면접을 준비하고 있나요?' })).toBeVisible();
  await page.getByLabel('참가자 이름').fill('서연'); await page.getByLabel('지원 기관', { exact: true }).fill('연구소');
  await page.getByLabel('직무 또는 연구 분야').fill('AI 시스템 연구원');
}
async function enterMaterials(page: Page) {
  const next = (name: string) => page.getByRole('button', { name: '다음: ' + name, exact: true });
  if (await next('면접 조건').count()) await next('면접 조건').click();
  if (await next('모집요강').count()) await next('모집요강').click();
  await next('자료').click();
}
async function toPersonas(page: Page) { await basics(page); await enterMaterials(page); await page.getByRole('button', { name: '다음: 면접관' }).click(); }
async function capture(page: Page, path: string) { await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' })); await page.screenshot({ path, fullPage: true }); }
function textPdf(text: string): Buffer {
  const stream = `BT /F1 12 Tf 50 750 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n'; const offsets = [0];
  for (let index = 0; index < objects.length; index++) { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`; }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}
test.afterEach(async ({ page }) => { await page.request.delete('/api/data'); });

test('style and detail choices stay open for review and preserve both interviewers', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const service = await tavusBoundary(page);
  await toPersonas(page);
  const original: Setup = await (await page.request.get('/api/draft')).json();
  const target = original.panel.find(p => p.interviewerId !== original.selectedInterviewerId)!;
  const pane = page.locator('#prep-pane');
  await page.locator('.ivc').filter({ hasText: target.displayName }).click();
  await expect(pane).toHaveAccessibleName('아바타 내용');
  await page.getByRole('button', { name: /아바타 선택$/ }).click();
  await expect(pane).toHaveAccessibleName('질문 스타일 내용');
  await page.getByRole('button', { name: /공감형 코치/ }).click();
  await expect(pane).toHaveAccessibleName('질문 스타일 내용');
  await expect(pane.getByRole('region', { name: '면접관의 질문 방식' })).toBeVisible();
  await page.getByRole('button', { name: '다음: 엄격도' }).click();
  await expect(pane).toHaveAccessibleName('엄격도 내용');
  await pane.getByRole('button', { name: '높음', exact: true }).press('Enter');
  await expect(pane).toHaveAccessibleName('엄격도 내용');
  await page.getByRole('button', { name: '다음: 질문 깊이' }).click();
  await expect(pane).toHaveAccessibleName('질문 깊이 내용');
  await expect(pane).toBeFocused();
  await page.getByRole('button', { name: '이전 선택' }).click();
  const strict = pane.getByRole('button', { name: '높음', exact: true });
  await expect(strict).toHaveAttribute('aria-pressed', 'true');
  await strict.click();
  await page.getByRole('button', { name: '다음: 질문 깊이' }).click();
  await pane.getByRole('button', { name: '깊게', exact: true }).click();
  await page.getByRole('button', { name: '다음: 성격' }).click();
  await expect(pane).toHaveAccessibleName('성격 내용');
  await pane.getByRole('button', { name: '직설적', exact: true }).click();
  await page.getByRole('button', { name: '다음: 역할' }).click();
  await expect(pane).toHaveAccessibleName('역할 내용');
  await pane.getByRole('button', { name: '지도교수', exact: true }).click();
  await page.getByRole('button', { name: '다음: 프로필' }).click();
  await pane.getByLabel('호칭', { exact: true }).fill('연습 지도교수');
  const focus = pane.getByRole('group', { name: '평가 초점' });
  for (const name of ['실험 설계', '기술 깊이']) {
    const chip = focus.getByRole('button', { name, exact: true });
    if (await chip.getAttribute('aria-pressed') === 'false') await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
  }
  await expect(pane).toHaveAccessibleName('세부 설정 내용');
  await page.getByRole('button', { name: '다음: 연습 메모' }).click();
  await pane.getByLabel('메모로 더 자세히 (선택)').fill('실험 조건을 물어봐 주세요.');
  await expect(pane).toHaveAccessibleName('연습 메모 내용');
  const finish = page.getByRole('button', { name: '다음: 회의 초대', exact: true });
  await expect(finish).toBeInViewport({ ratio: 1 });
  await finish.click();
  await expect(page.getByLabel('Zoom 또는 Google Meet 초대 링크')).toBeVisible();
  const saved: Setup = await (await page.request.get('/api/draft')).json();
  expect(saved.selectedInterviewerId).toBe(target.interviewerId);
  expect(saved.panel.find(p => p.interviewerId === target.interviewerId)).toMatchObject({
    displayName: '연습 지도교수', faceId: 'test_face',
    attributes: { role: '지도교수', strictness: 3, depth: 3, temperament: 'direct', focus: expect.arrayContaining(['실험 설계', '기술 깊이']), memo: '실험 조건을 물어봐 주세요.' },
  });
  expect(saved.panel.filter(p => p.interviewerId !== target.interviewerId)).toEqual(original.panel.filter(p => p.interviewerId !== target.interviewerId));
  expect(service.invitations).toHaveLength(0);
});

test('original UI to saved personas, source priorities and final Zoom invitation with confirmed join and end', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message)); const service = await tavusBoundary(page);
  await basics(page); await capture(page, 'test-results/persona-basics-desktop.png');
  await expect(page.getByLabel('Zoom 또는 Google Meet 초대 링크')).toHaveCount(0);
  await enterMaterials(page);
  await page.getByLabel('면접 자료 업로드').setInputFiles({ name: '연구경험.md', mimeType: 'text/markdown', buffer: Buffer.from('# 연구 경험\n저는 비디오 모델의 메모리 선택 기법을 설계했고 세 가지 데이터셋에서 비교 실험을 수행했습니다.\n\n# 이전 업무\n고객센터에서 문의를 응대하며 업무 매뉴얼을 작성했습니다.') });
  await expect(page.locator('.files')).toContainText('추출 완료'); await section(page, '경험 편집'); await expect(page.locator('.item')).toHaveCount(2);
  await page.locator('.item').first().getByRole('button', { name: '꼭 물어보기' }).click();
  await page.locator('.item').last().getByRole('button', { name: '제외', exact: true }).click();
  await section(page, '자료 추가'); await page.getByText('추출 원문 확인', { exact: true }).click(); await expect(page.locator('.files')).toContainText('메모리 선택');
  await capture(page, 'test-results/persona-materials-desktop.png');
  await page.getByRole('button', { name: '다음: 면접관' }).click();
  await section(page, '면접관 구성'); await expect(page.locator('.ivw')).toHaveCount(2); await section(page, '세부 설정'); await page.getByLabel('호칭', { exact: true }).fill('김 연구팀장');
  await page.getByLabel('전문 분야', { exact: true }).fill('멀티모달 모델 · 메모리 효율');
  await detail(page, '성격'); await page.getByRole('button', { name: '냉담함', exact: true }).click();
  await detail(page, '질문 깊이');
  await page.getByRole('group', { name: '질문 깊이', exact: true }).getByRole('button', { name: '얕게', exact: true }).click(); await section(page, '질문 스타일'); await expect(page.locator('.policy')).toContainText('최대 0회');
  await detail(page, '질문 깊이'); await page.getByRole('group', { name: '질문 깊이', exact: true }).getByRole('button', { name: '깊게', exact: true }).click();
  await section(page, '연습 메모'); await page.getByLabel('메모로 더 자세히 (선택)').fill('숫자가 나오면 비교 기준을 물어봐 주세요.');
  await section(page, '아바타'); await page.getByLabel('면접관 아바타').selectOption('test_face');
  await expect(page.getByLabel('면접관 목소리')).toHaveCount(0);
  await section(page, '면접관 구성'); await page.getByRole('button', { name: '내 설정 저장' }).click(); await expect(page.getByRole('status')).toContainText('저장했습니다');
  const panels = await (await page.request.get('/api/panels')).json(); expect(panels[0].panel[1].displayName).toBe('김 연구팀장'); expect(panels[0].panel[1]).not.toHaveProperty('voiceId'); expect(panels[0].panel[1].attributes.temperament).toBe('cold');
  await capture(page, 'test-results/persona-editor-desktop.png');
  await section(page, '연습 메모'); await page.getByRole('button', { name: '다음: 회의 초대' }).click();
  const invite = page.getByRole('button', { name: 'AI 면접관 초대하기' });
  await page.getByLabel('Zoom 또는 Google Meet 초대 링크').fill('https://zoom.us.evil.test/j/123'); await expect(invite).toBeDisabled();
  await page.getByLabel('Zoom 또는 Google Meet 초대 링크').fill('https://us06web.zoom.us/j/12345678901?pwd=keep%2Bpassword'); await expect(invite).toBeDisabled();
  await page.getByRole('checkbox', { name: /이 회의에 AI 면접관/ }).check(); await page.getByRole('checkbox', { name: /내 마이크·카메라/ }).check(); await capture(page, 'test-results/persona-invite-desktop.png');
  await invite.click(); await expect(page.locator('.connection-state')).toHaveText('참가 요청 전달'); await expect(page.locator('.room-copy')).toContainText('실제 연결이 확인되면');
  expect(service.invitations).toHaveLength(1); const input = service.invitations[0]; expect(input.setup.target.durationMin).toBe(20); expect(input.meetingUrl).toContain('pwd=keep%2Bpassword'); expect(input.setup.items.map(i => i.priority)).toEqual(['must', 'exclude']); expect(input.setup.panel[1].attributes.expertise).toContain('멀티모달');
  service.confirmJoin(); await page.getByRole('button', { name: '상태 확인', exact: true }).click(); await expect(page.locator('.connection-state')).toHaveText('면접관 연결 확인');
  await page.reload(); await expect(page.locator('.room-main')).toContainText('김 연구팀장');
  page.once('dialog', dialog => dialog.accept()); await page.getByRole('button', { name: '면접관 퇴장' }).click(); await expect(page.locator('.connection-state')).toHaveText('면접 종료');
  await expect(page.getByRole('heading', { name: '면접 리포트' })).toBeVisible(); await expect(page.getByRole('button', { name: 'AI 평가 시작' })).toBeDisabled();
  await page.getByRole('button', { name: '회의 기록', exact: true }).click(); await expect(page.locator('.hist')).toContainText('김 연구팀장'); expect(errors).toEqual([]);
});

test('exit clicked during a slow automatic status check is queued and completes once', async ({ page }) => {
  const service = await tavusBoundary(page);
  let releaseSync!: () => void, startedSync!: () => void, endRequests = 0;
  const syncGate = new Promise<void>(resolve => { releaseSync = resolve; });
  const syncStarted = new Promise<void>(resolve => { startedSync = resolve; });
  await page.route('**/api/meetings/*/sync', async route => {
    startedSync(); await syncGate;
    await route.fulfill({ contentType: 'application/json', status: 502, body: JSON.stringify({ error: '상태 조회가 지연되었습니다.' }) });
  });
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/end')) endRequests++; });
  try {
    await toPersonas(page); await section(page, '아바타'); await page.getByLabel('면접관 아바타').selectOption('test_face');
    await section(page, '연습 메모'); await page.getByRole('button', { name: '다음: 회의 초대' }).click();
    await page.getByLabel('Zoom 또는 Google Meet 초대 링크').fill('https://us06web.zoom.us/j/12345678901');
    await page.getByRole('checkbox', { name: /이 회의에 AI 면접관/ }).check(); await page.getByRole('checkbox', { name: /내 마이크·카메라/ }).check();
    await page.getByRole('button', { name: 'AI 면접관 초대하기' }).click();
    await expect(page.locator('.connection-state')).toHaveText('참가 요청 전달');
    await syncStarted;
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '면접관 퇴장', exact: true }).click();
    await expect(page.getByRole('button', { name: '퇴장 처리 중…', exact: true })).toBeDisabled();
    expect(endRequests).toBe(0);
    releaseSync();
    await expect(page.locator('.connection-state')).toHaveText('면접 종료');
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(endRequests).toBe(1); expect(service.invitations).toHaveLength(1);
  } finally { releaseSync(); }
});

test('finished feedback shows actual conversation blocks and reopens from history on mobile', async ({ page }) => {
  const service = await tavusBoundary(page), setup = defaultSetup();
  setup.participantName = '서연'; setup.target.role = 'AI 시스템 연구원';
  const run: MeetingRun = { id: 'finished-interview', setup, meetingUrl: 'https://meet.google.com/abc-defg-hij', platform: 'meet', conversationName: 'Actual conversation', conversationId: 'test_conversation', state: 'ended', createdAt: Date.now() - 600000, updatedAt: Date.now(), endedAt: Date.now(), transcript: [
    { role: 'assistant', text: '안녕하세요. 먼저 본인의 경험을 소개해 주세요.' },
    { role: 'user', text: '메모리 재사용 기법을 설계하고 세 가지 데이터셋에서 비교했습니다.', participantName: '서연', timestamp: 1e100 },
    { role: 'assistant', text: '비교 실험의 측정 기준을 설명해 주시겠어요?' },
    { role: 'user', text: '동일한 GPU와 배치 크기에서 최대 메모리 사용량을 비교했습니다.' },
  ] }; service.runs.push(run);
  await page.setViewportSize({ width: 390, height: 844 }); await page.goto('/');
  await page.getByRole('button', { name: '회의 기록', exact: true }).click();
  const history = page.getByRole('table', { name: '회의 기록' });
  await expect(history.locator('tbody tr')).toHaveCSS('display', 'grid');
  expect(await history.evaluate(table => table.scrollWidth <= table.clientWidth)).toBe(true);
  await expect(history.getByRole('button', { name: '피드백 보기' })).toBeInViewport();
  await page.getByRole('button', { name: '피드백 보기', exact: true }).click();
  await expect(page.getByRole('heading', { name: '면접 리포트' })).toBeVisible();
  await expect(page.getByRole('button', { name: '질문별 피드백', exact:true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'AI 평가 시작' })).toBeDisabled();
  await page.getByRole('button', { name:'전사 노트' }).click();
  await expect(page.locator('.report-transcript')).toContainText('동일한 GPU와 배치 크기에서 최대 메모리 사용량을 비교했습니다.');
  await expect(page.locator('.ready')).toContainText('대화 기록 4개');
  await expect(page.getByRole('link', { name: /기획 원본/ })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('TAVUS_API_KEY');
  await expect(page.locator('body')).not.toContainText('.env.local');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await capture(page, 'test-results/persona-feedback-mobile.png');
  await page.setViewportSize({ width: 1440, height: 1000 }); await capture(page, 'test-results/persona-feedback-desktop.png');
  await page.getByRole('button', { name: '연습 기록 보기' }).click();
  await page.getByRole('button', { name: '피드백 보기', exact: true }).click();
  await page.getByRole('button', { name:'전사 노트' }).click();
  await expect(page.locator('.report-transcript')).toContainText('메모리 재사용 기법');
  await page.getByRole('button', { name: '면접관 바꿔 다시 연습' }).click();
  await section(page, '세부 설정'); await expect(page.getByLabel('호칭', { exact: true })).toHaveValue('김 팀장');
  expect(service.invitations).toHaveLength(0);
});

test('automatic status conflicts stay quiet and a later success clears the delayed notice', async ({ page }) => {
  const service = await tavusBoundary(page), setup = defaultSetup();
  service.runs.push({ id: 'ongoing-interview', setup, meetingUrl: 'https://meet.google.com/abc-defg-hij', platform: 'meet', conversationName: 'Ongoing conversation', conversationId: 'test_conversation', state: 'joined', createdAt: Date.now(), updatedAt: Date.now(), transcript: [] });
  let checks = 0;
  await page.route('**/api/meetings/*/sync', route => { checks++; return route.fulfill({ contentType: 'application/json', status: checks === 1 ? 502 : checks === 2 ? 409 : 200, body: JSON.stringify(checks <= 2 ? { error: '이전 요청을 처리하고 있습니다.' } : service.runs[0]) }); });
  await page.clock.install(); await page.goto('/');
  await expect(page.locator('.connection-state')).toHaveText('면접관 연결 확인');
  await page.clock.fastForward(8000); await expect.poll(() => checks).toBe(1);
  await expect(page.getByRole('status')).toContainText('상태 확인이 지연되고 있어요');
  await page.clock.fastForward(8000); await expect.poll(() => checks).toBe(2);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.clock.fastForward(8000); await expect.poll(() => checks).toBe(3);
  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(service.invitations).toHaveLength(0);
});

test('type-specific presets, 1–3 persona limits and draft recovery follow the original planning', async ({ page }) => {
  await tavusBoundary(page, false); await basics(page);
  await section(page, '면접 조건'); await page.getByRole('button', { name: '대학원 면접 전공 및 연구계획 질문' }).click();
  await page.getByLabel('직접 입력', { exact: true }).fill('25');
  await enterMaterials(page); await expect(page.locator('.a-sub')).toContainText('연구계획서');
  await page.getByRole('button', { name: '다음: 면접관' }).click(); await section(page, '면접관 구성'); await expect(page.locator('.ivw')).toContainText(['면접관 1', '면접관 2']);
  await page.getByRole('button', { name: '면접관 추가 (최대 3명)' }).click(); await expect(page.locator('.ivw')).toHaveCount(3); await expect(page.getByRole('button', { name: '면접관 추가 (최대 3명)' })).toBeDisabled();
  await page.getByRole('button', { name: '면접관 3 삭제' }).click(); await page.getByRole('button', { name: '면접관 2 삭제' }).click(); await expect(page.locator('.ivw')).toHaveCount(1); await expect(page.getByRole('button', { name: '면접관 1 삭제' })).toBeDisabled();
  await section(page, '연습 메모'); await page.getByRole('button', { name: '다음: 회의 초대' }).click(); await page.reload();
  await expect(page.getByLabel('참가자 이름')).toHaveValue('서연'); await section(page, '면접 조건'); await expect(page.getByLabel('직접 입력', { exact: true })).toHaveValue('25');
  const draft = await (await page.request.get('/api/draft')).json(); expect(draft.panel).toHaveLength(1); expect(draft.interviewType).toBe('grad');
});

test('a real PDF is extracted in the browser and its source page is persisted by the API', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const service = await tavusBoundary(page); await basics(page);
  await enterMaterials(page);
  const quote = 'Research contributions and controlled evaluation of memory reuse.';
  const extractionRequest = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/documents/extracted');
  await page.getByLabel('면접 자료 업로드').setInputFiles({ name: 'research-paper.PDF', mimeType: 'application/pdf', buffer: textPdf(quote) });
  const request = await extractionRequest;
  expect(request.postDataJSON()).toEqual({ name: 'research-paper.PDF', pages: [{ pageNumber: 1, text: quote }] });
  await expect(page.locator('.files')).toContainText('research-paper.PDF');
  await expect(page.locator('.files')).toContainText('추출 완료');
  await section(page, '경험 편집'); await expect(page.locator('.item')).toHaveCount(1);
  await expect(page.locator('.item q')).toHaveText(quote);
  await section(page, '자료 추가'); await page.getByText('추출 원문 확인', { exact: true }).click();
  await expect(page.locator('.files details')).toContainText('1페이지');
  await expect(page.locator('.files details')).toContainText(quote);
  const documents = await (await page.request.get('/api/documents')).json();
  expect(documents).toHaveLength(1);
  expect(documents[0]).toMatchObject({ name: 'research-paper.PDF', type: 'pdf', text: quote, segments: [{ text: quote, location: '1페이지' }] });
  await page.getByRole('button', { name: '다음: 면접관' }).click();
  const draft = await (await page.request.get('/api/draft')).json();
  expect(draft.items[0]).toMatchObject({ sourceDoc: documents[0].id, sourceSegment: documents[0].segments[0].id, quote });
  expect(service.invitations).toHaveLength(0); expect(errors).toEqual([]);
});

test('refreshing the Tavus connection preserves unsaved persona and avatar edits', async ({ page }) => {
  const service = await tavusBoundary(page); await toPersonas(page);
  await section(page, '세부 설정'); await page.getByLabel('호칭', { exact: true }).fill('연결 확인 후에도 유지할 면접관');
  await page.getByLabel('전문 분야', { exact: true }).fill('분산 시스템 검증');
  await section(page, '연습 메모'); await page.getByLabel('메모로 더 자세히 (선택)').fill('측정 환경과 비교 기준을 물어봐 주세요.');
  await detail(page, '성격'); await page.getByRole('button', { name: '친근함', exact: true }).click();
  await section(page, '아바타'); await page.getByLabel('면접관 아바타').selectOption('test_face');
  const before = await (await page.request.get('/api/draft')).json();
  expect(before.panel.find((p: { interviewerId: string }) => p.interviewerId === before.selectedInterviewerId).displayName).toBe('면접관 2');
  await page.getByRole('button', { name: '연결 상태', exact: true }).click();
  await page.getByRole('button', { name: '연결 다시 확인', exact: true }).click();
  await expect(page.getByRole('region', { name: '면접관 연결 상태' })).toHaveCount(0);
  await section(page, '세부 설정'); await expect(page.getByLabel('호칭', { exact: true })).toHaveValue('연결 확인 후에도 유지할 면접관');
  await expect(page.getByLabel('전문 분야', { exact: true })).toHaveValue('분산 시스템 검증');
  await section(page, '연습 메모'); await expect(page.getByLabel('메모로 더 자세히 (선택)')).toHaveValue('측정 환경과 비교 기준을 물어봐 주세요.');
  await detail(page, '성격'); await expect(page.getByRole('button', { name: '친근함', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await section(page, '아바타'); await expect(page.getByLabel('면접관 아바타')).toHaveValue('test_face');
  await section(page, '연습 메모'); await page.getByRole('button', { name: '다음: 회의 초대' }).click();
  const after = await (await page.request.get('/api/draft')).json();
  expect(after.panel.find((p: { interviewerId: string }) => p.interviewerId === after.selectedInterviewerId).displayName).toBe('연결 확인 후에도 유지할 면접관');
  expect(service.invitations).toHaveLength(0);
});

test('clicking the selected interview type does not reset customized personas or their avatar', async ({ page }) => {
  const service = await tavusBoundary(page); await toPersonas(page);
  await section(page, '세부 설정'); await page.getByLabel('호칭', { exact: true }).fill('그대로 유지할 연구팀장');
  await page.getByLabel('전문 분야', { exact: true }).fill('멀티모달 모델 검증');
  await section(page, '아바타'); await page.getByLabel('면접관 아바타').selectOption('test_face');
  await page.locator('.steps').getByRole('button', { name: /기본 정보/ }).click();
  await section(page, '면접 조건'); await page.getByRole('button', { name: /^취업 면접/ }).click();
  await enterMaterials(page);
  await page.getByRole('button', { name: '다음: 면접관' }).click();
  await section(page, '세부 설정'); await expect(page.getByLabel('호칭', { exact: true })).toHaveValue('그대로 유지할 연구팀장');
  await expect(page.getByLabel('전문 분야', { exact: true })).toHaveValue('멀티모달 모델 검증');
  await section(page, '아바타'); await expect(page.getByLabel('면접관 아바타')).toHaveValue('test_face');
  await section(page, '면접관 구성'); await expect(page.locator('.ivw')).toHaveCount(2);
  expect(service.invitations).toHaveLength(0);
});

test('mobile source UI remains usable without a key, links stay last and settings explain Tavus', async ({ page }) => {
  await tavusBoundary(page, false); await page.setViewportSize({ width: 390, height: 844 }); await toPersonas(page);
  await expect(page.getByLabel('Zoom 또는 Google Meet 초대 링크')).toHaveCount(0); await capture(page, 'test-results/persona-editor-mobile.png');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await section(page, '연습 메모'); await page.getByRole('button', { name: '다음: 회의 초대' }).click(); await page.getByLabel('Zoom 또는 Google Meet 초대 링크').fill('https://meet.google.com/abc-defg-hij');
  await page.getByRole('checkbox', { name: /이 회의에 AI 면접관/ }).check(); await page.getByRole('checkbox', { name: /내 마이크·카메라/ }).check(); await expect(page.getByRole('button', { name: 'AI 면접관 초대하기' })).toBeDisabled();
  await capture(page, 'test-results/persona-invite-mobile.png'); expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: '연결 확인' }).click(); await expect(page.getByRole('region', { name: '면접관 연결 상태' })).toContainText('지금은 면접관에 연결할 수 없어요'); await expect(page.locator('body')).not.toContainText('TAVUS_API_KEY'); await expect(page.getByRole('link', { name: /기획 원본/ })).toHaveCount(0); await page.getByRole('button', { name: '연결 상태 닫기' }).click();
  await page.getByRole('button', { name: '어두운 테마' }).click(); await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('lost dispatch response recovers one invitation instead of silently creating another', async ({ page }) => {
  const service = await tavusBoundary(page, true, true); await toPersonas(page); await section(page, '아바타'); await page.getByLabel('면접관 아바타').selectOption('test_face');
  await section(page, '연습 메모'); await page.getByRole('button', { name: '다음: 회의 초대' }).click(); await page.getByLabel('Zoom 또는 Google Meet 초대 링크').fill('https://meet.google.com/abc-defg-hij'); await page.getByRole('checkbox', { name: /이 회의에 AI 면접관/ }).check(); await page.getByRole('checkbox', { name: /내 마이크·카메라/ }).check();
  await page.getByRole('button', { name: 'AI 면접관 초대하기' }).click(); await expect(page.getByRole('alert')).toBeVisible(); await page.getByRole('button', { name: '이전 참가 요청 결과 확인' }).click();
  await expect(page.locator('.connection-state')).toHaveText('참가 요청 전달'); expect(service.invitations).toHaveLength(1);
});

test('actual local microphone test releases its fake device on completion and when leaving the step', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message)); await tavusBoundary(page, false);
  await page.addInitScript(() => { const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); Object.defineProperty(window, 'testTracks', { value: [] }); navigator.mediaDevices.getUserMedia = async options => { const stream = await original(options); (window as unknown as { testTracks: MediaStreamTrack[] }).testTracks.push(...stream.getTracks()); return stream; }; });
  await toPersonas(page); await section(page, '연습 메모'); await page.getByRole('button', { name: '다음: 회의 초대' }).click(); await section(page, '마이크'); await page.getByRole('button', { name: '5초 테스트 녹음' }).click();
  await expect(page.getByLabel('테스트 녹음 재생')).toBeVisible({ timeout: 12000 });
  expect(await page.evaluate(() => (window as unknown as { testTracks: MediaStreamTrack[] }).testTracks.every(track => track.readyState === 'ended'))).toBe(true);
  await page.getByRole('button', { name: '다시 테스트', exact: true }).click(); await expect(page.getByRole('button', { name: '5초간 녹음 중…' })).toBeVisible(); await page.getByRole('button', { name: '이전', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { testTracks: MediaStreamTrack[] }).testTracks.every(track => track.readyState === 'ended'))).toBe(true); expect(errors).toEqual([]);
});

test('preparation fits the viewport, resizes notes and jumps to persona sections', async ({ page }) => {
  await tavusBoundary(page);
  await page.goto('/');
  const next = page.getByRole('button', { name: '다음: 면접 조건' });
  for (const [width, height] of [[320, 568], [390, 844], [667, 375], [768, 700], [1024, 768], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    await expect(next).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.scrollingElement!.scrollHeight)).toBeLessThanOrEqual(height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await next.click();
  await expect(page.getByLabel('참가자 이름')).toBeFocused();
  await page.getByRole('button', { name: '페르소나 편집하기' }).click();
  const shortcuts = page.getByRole('navigation', { name: '페르소나 편집 바로가기' });
  await shortcuts.getByRole('button', { name: '아바타' }).click();
  const media = page.getByRole('region', { name: '면접관 외형' });
  await expect(shortcuts.getByRole('button', { name: '아바타' })).toHaveAttribute('aria-pressed', 'true');
  await expect(media.getByText('면접에서는 선택한 아바타에 연결된 목소리를 사용해요.')).toBeInViewport();
  await expect(shortcuts).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: '다음: 질문 스타일' })).toBeInViewport({ ratio: 1 });
  await section(page, '연습 메모'); const memo = page.getByLabel('메모로 더 자세히 (선택)');
  await memo.fill('질문에 답할 시간을 주세요. '.repeat(48));
  await expect.poll(() => memo.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  const expanded = (await memo.boundingBox())!.height;
  await memo.fill('짧은 메모');
  await expect.poll(async () => (await memo.boundingBox())!.height).toBeLessThan(expanded);
  await shortcuts.getByRole('button', { name: '질문 스타일' }).click();
  await expect(page.getByRole('button', { name: /공감형 코치/ })).toBeInViewport();
});

test('notes refit on resize in browsers without native textarea sizing', async ({ page }) => {
  await page.addInitScript(() => {
    const supports = CSS.supports.bind(CSS);
    CSS.supports = (property: string, value?: string) =>
      property !== 'field-sizing' && (value === undefined ? supports(property) : supports(property, value));
  });
  await tavusBoundary(page);
  await page.goto('/');
  await page.addStyleTag({ content: 'textarea { field-sizing: fixed; }' });
  await section(page, '모집요강'); const note = page.getByLabel('채용공고나 모집요강 붙여넣기 (선택)');
  await note.fill('면접에서 확인할 경험과 근거 '.repeat(54));
  const large = (await note.boundingBox())!.height;
  await page.setViewportSize({ width: 320, height: 650 });
  await expect.poll(async () => (await note.boundingBox())!.height).toBeGreaterThan(large);
  await expect.poll(() => note.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await note.fill('수정한 모집요강');
  await expect.poll(async () => (await note.boundingBox())!.height).toBeLessThan(large);
});

test('all preparation sections keep the document within the viewport and long notes can be paged', async ({ page }) => {
  await tavusBoundary(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await basics(page);
  const pane = page.locator('#prep-pane');
  for (const nextStage of ['다음: 자료', '다음: 면접관', '다음: 회의 초대', null]) {
    const sections = page.locator('.prep-sections button');
    for (const label of await sections.allTextContents()) {
      await section(page, label);
      await expect(pane).toHaveAccessibleName(label + ' 내용');
      if (label === '연습 메모') {
        await page.getByLabel('메모로 더 자세히 (선택)').fill('질문을 충분히 듣고 답변하고 싶습니다.\n'.repeat(55));
        const down = page.getByRole('button', { name: '다음 내용', exact: true });
        const up = page.getByRole('button', { name: '이전 내용', exact: true });
        await expect(down).toBeEnabled();
        await expect.poll(async () => {
          const before = await pane.evaluate(el => el.scrollTop);
          if (before < 1) return true;
          await up.click();
          await expect.poll(() => pane.evaluate(el => el.scrollTop)).toBeLessThan(before);
          return false;
        }).toBe(true);
        await expect(up).toBeDisabled();
        await down.click();
        await expect.poll(() => pane.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
        await up.click();
        await expect(up).toBeDisabled();
      }
      const dimensions = await page.evaluate(() => {
        window.scrollTo(0, 10000);
        return [window.scrollY, document.documentElement.scrollHeight, document.documentElement.scrollWidth];
      });
      expect(dimensions).toEqual([0, 568, 320]);
      await expect(page.locator('.prepare-actions')).toBeInViewport({ ratio: 1 });
    }
    if (nextStage) {
      const stage = page.locator('.steps [aria-current="step"]');
      const previous = await stage.textContent();
      await page.getByRole('button', { name: nextStage, exact: true }).click();
      await expect(stage).not.toHaveText(previous!);
    }
  }
});

test('a missing vision chunk explains how to reload and prevents a paid invitation', async ({page}) => {
  const service = await tavusBoundary(page);
  await page.route('**/models/landmarkers.ts*', route => route.fulfill({ status: 404, body: 'Missing' }));
  await toPersonas(page); await section(page,'아바타'); await page.getByLabel('면접관 아바타').selectOption('test_face');
  await section(page, '연습 메모'); await page.getByRole('button',{name:'다음: 회의 초대'}).click();
  await page.getByLabel('Zoom 또는 Google Meet 초대 링크').fill('https://meet.google.com/abc-defg-hij');
  await page.getByRole('checkbox',{name:/이 회의에 AI 면접관/}).check();
  await page.getByRole('checkbox',{name:/내 마이크·카메라/}).check();
  await page.getByRole('button',{name:'AI 면접관 초대하기'}).click();
  await expect(page.getByRole('alert')).toContainText('페이지를 새로고침');
  expect(service.invitations).toHaveLength(0);
});

test('device refusal blocks the paid request and a granted retry starts audio and video from a single grant', async ({page}) => {
  const service = await tavusBoundary(page);
  await page.addInitScript(() => {
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const state = { calls: 0, tracks: [] as MediaStreamTrack[] };
    Object.assign(window, { preflight: state });
    navigator.mediaDevices.getUserMedia = async options => {
      state.calls++;
      if (state.calls === 1) throw new DOMException('denied','NotAllowedError');
      const stream = await get(options); state.tracks.push(...stream.getTracks()); return stream;
    };
  });
  await toPersonas(page); await section(page,'아바타'); await page.getByLabel('면접관 아바타').selectOption('test_face');
  await section(page, '연습 메모'); await page.getByRole('button',{name:'다음: 회의 초대'}).click();
  await page.getByLabel('Zoom 또는 Google Meet 초대 링크').fill('https://meet.google.com/abc-defg-hij');
  const invite = page.getByRole('button',{name:'AI 면접관 초대하기'});
  await page.getByRole('checkbox',{name:/이 회의에 AI 면접관/}).check(); await expect(invite).toBeDisabled();
  await page.getByRole('checkbox',{name:/내 마이크·카메라/}).check();
  await invite.click(); await expect(page.getByRole('alert')).toContainText('접근을 허용');
  expect(service.invitations).toHaveLength(0);
  await invite.click();
  await expect(page.getByText('음성 수집 중',{exact:true})).toBeVisible({timeout:20000});
  await expect(page.getByRole('region',{name:'비언어 분석'}).getByText('분석 중',{exact:true})).toBeVisible();
  expect(service.invitations).toHaveLength(1);
  const states=()=>page.evaluate(()=>{const s=(window as unknown as {preflight:{calls:number;tracks:MediaStreamTrack[]}}).preflight;return [s.calls,...s.tracks.map(t=>t.readyState)];});
  expect(await states()).toEqual([2,'live','live']);
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:/면접관 퇴장/}).click();
  await expect.poll(states).toEqual([2,'ended','ended']);
});

test('an administrator can pair a voice with one interviewer and restore its face voice', async ({ page }) => {
  await tavusBoundary(page);
  const pair = { name: '테스트 면접관', faceId: 'face_ready', palId: 'studio_test', voiceId: '', external: false };
  const writes: unknown[] = [];
  await page.route('**/api/admin/media', route => route.fulfill({ json: {
    faces: [], voices: [{ id: 'test_voice', name: '테스트 목소리' }], pairs: [pair],
  } }));
  await page.route('**/api/admin/studio/pals/studio_test/voice', route => {
    const update = route.request().postDataJSON();
    writes.push(update);
    pair.voiceId = update.voiceId;
    return route.fulfill({ json: pair });
  });
  await page.goto('/#admin');
  await page.getByLabel('관리자 비밀번호', { exact: true }).fill('1234');
  await page.getByRole('button', { name: '들어가기' }).click();
  await page.getByRole('button', { name: 'Tavus 목록 불러오기' }).click();
  const choice = page.getByLabel('테스트 면접관에 연결할 목소리');
  const apply = page.getByRole('button', { name: '목소리 적용' });
  await expect(apply).toBeDisabled();
  await choice.selectOption('test_voice');
  await apply.click();
  await expect(apply).toBeDisabled();
  await choice.selectOption('');
  await apply.click();
  await expect(apply).toBeDisabled();
  expect(writes).toEqual([
    { faceId: 'face_ready', previousVoiceId: '', voiceId: 'test_voice' },
    { faceId: 'face_ready', previousVoiceId: 'test_voice', voiceId: '' },
  ]);
});
