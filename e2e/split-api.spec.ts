import { test, expect } from '@playwright/test';
import { defaultSetup } from '../shared/contracts';
import { createSession } from '../server/session';

test.skip(process.env.PERSONA_SPLIT_E2E !== '1', 'Run against the isolated cross-origin API fixture.');
const apiBase = 'http://127.0.0.1:8797/api';
const sessionKey = 'persona-interview-session:site:/Persona-Interview/';
function textPdf(text: string) {
  const stream = `BT /F1 12 Tf 50 750 Td (${text}) Tj ET`, objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`];
  let pdf = '%PDF-1.4\n'; const offsets = [0];
  for (let index = 0; index < objects.length; index++) { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`; }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

test.afterEach(async ({ page }) => {
  const stored = await page.evaluate(key => localStorage.getItem(key), sessionKey).catch(() => null);
  if (stored) await page.request.delete(`${apiBase}/data`, { headers: { Authorization: `Bearer ${JSON.parse(stored).token}`, Origin: 'http://127.0.0.1:5197' } });
});

test('public project page opens without a password and preserves anonymous documents and settings', async ({ page }) => {
  const apiRequests: { url: string; method: string; headers: Record<string, string> }[] = [];
  page.on('request', request => { if (request.url().startsWith(apiBase)) apiRequests.push({ url: request.url(), method: request.method(), headers: request.headers() }); });
  await page.goto('./');
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '어떤 면접을 준비하고 있나요?' })).toBeVisible();
  await page.getByLabel('참가자 이름').fill('보관할 지원자'); await page.getByLabel('직무 또는 연구 분야').fill('분산 시스템 개발자');
  for (const name of ['다음: 면접 조건','다음: 모집요강','다음: 자료']) await page.getByRole('button', {name}).click();
  await page.getByLabel('면접 자료 업로드').setInputFiles({ name: 'experience.md', mimeType: 'text/markdown', buffer: Buffer.from('# Experience\nI measured memory consumption with fixed hardware and batch sizes.') });
  await expect(page.locator('.files')).toContainText('추출 완료');
  const pdfAssets: string[] = []; page.on('request', request => { if (/pdfjs|pdf\.worker/.test(request.url())) pdfAssets.push(request.url()); });
  await page.getByLabel('면접 자료 업로드').setInputFiles({ name: 'research.pdf', mimeType: 'application/pdf', buffer: textPdf('A controlled evaluation of memory consumption.') });
  await expect(page.locator('.files')).toContainText('research.pdf');
  await page.getByRole('button', { name: '경험 편집', exact: true }).click();
  await expect(page.locator('.item')).toContainText(['I measured memory consumption', 'A controlled evaluation']);
  expect(pdfAssets.length).toBeGreaterThan(0);
  for (const asset of pdfAssets) expect(asset).toMatch(/^http:\/\/127\.0\.0\.1:5197\/Persona-Interview\//);
  await page.getByRole('button', { name: '다음: 면접관' }).click();
  const session = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), sessionKey);
  expect(session.token).toMatch(/^v1\./);
  const dataRequests = apiRequests.filter(request => !request.url.endsWith('/auth/session'));
  expect(dataRequests.some(request => request.method === 'PUT' && request.url.endsWith('/draft'))).toBe(true);
  expect(dataRequests.some(request => request.method === 'POST' && request.url.includes('/documents?'))).toBe(true);
  for (const request of dataRequests) { expect(request.headers.authorization).toBe(`Bearer ${session.token}`); expect(request.headers['x-app-token']).toBeUndefined(); }
  await page.reload();
  await expect(page.getByLabel('참가자 이름')).toHaveValue('보관할 지원자');
  expect(apiRequests.filter(request => request.url.endsWith('/auth/session'))).toHaveLength(1);
  await page.evaluate(key => { const session = JSON.parse(localStorage.getItem(key)!); session.expiresAt = Date.now() - 1; localStorage.setItem(key, JSON.stringify(session)); }, sessionKey);
  const renewedSession = page.waitForRequest(request => request.url() === `${apiBase}/auth/session`);
  await page.reload();
  expect((await renewedSession).postDataJSON()).toEqual({ previousToken: session.token });
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  await expect(page.getByLabel('참가자 이름')).toHaveValue('보관할 지원자');
});

test('parallel unauthorized requests renew one anonymous session and preserve the visitor', async ({ page }) => {
  const handshakes: unknown[] = [];
  page.on('request', request => { if (request.url() === `${apiBase}/auth/session`) handshakes.push(request.postDataJSON()); });
  await page.goto('./'); await expect(page.getByLabel('참가자 이름')).toBeVisible();
  await page.getByLabel('참가자 이름').fill('같은 방문자'); await page.getByLabel('직무 또는 연구 분야').fill('데이터 연구');
  for (const name of ['다음: 면접 조건','다음: 모집요강','다음: 자료']) await page.getByRole('button', {name}).click();
  const original = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), sessionKey);
  const rejected = new Set<string>();
  await page.route(`${apiBase}/**`, route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'GET' && ['/api/draft', '/api/documents', '/api/panels', '/api/meetings'].includes(path) && !rejected.has(path)) {
      rejected.add(path); return route.fulfill({ status: 401, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': 'http://127.0.0.1:5197' }, body: JSON.stringify({ error: '다시 연결해 주세요.' }) });
    }
    return route.continue();
  });
  await page.reload();
  await expect(page.getByLabel('참가자 이름')).toHaveValue('같은 방문자');
  await expect(page.locator('input[type=password]')).toHaveCount(0); await expect(page.getByRole('alert')).toHaveCount(0);
  expect(rejected.size).toBe(4); expect(handshakes).toHaveLength(2); expect(handshakes[1]).toEqual({ previousToken: original.token });
  const renewed = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), sessionKey);
  expect(renewed.token.split('.')[1]).toBe(original.token.split('.')[1]);
});

test('an unavailable anonymous session offers one retry without a password or automatic loop', async ({ page }) => {
  let attempts = 0;
  await page.route(`${apiBase}/auth/session`, route => { attempts++; return route.fulfill({ status: 503, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': 'http://127.0.0.1:5197' }, body: JSON.stringify({ error: '일시적으로 연결할 수 없습니다.' }) }); });
  await page.clock.install(); await page.goto('./');
  await expect(page.getByRole('heading', { name: '면접 공간에 연결하지 못했어요' })).toBeVisible();
  await expect(page.locator('input[type=password]')).toHaveCount(0); expect(attempts).toBe(1);
  await page.clock.fastForward(30000); expect(attempts).toBe(1);
  await page.unroute(`${apiBase}/auth/session`); await page.getByRole('button', { name: '다시 연결하기' }).click();
  await expect(page.getByRole('heading', { name: '어떤 면접을 준비하고 있나요?' })).toBeVisible();
});

test('an old API hostname session keeps its draft after verified migration and expired renewal', async ({ page }) => {
  const legacyKey = 'persona-interview-session:https://previous-example-host.trycloudflare.com/api';
  const session = createSession('only-for-split-browser-test-session-secret'), setup = defaultSetup();
  setup.participantName = '주소 변경 전 지원자'; setup.target.role = '보관된 연구 분야';
  const saved = await page.request.put(`${apiBase}/draft`, { headers: { Origin: 'http://127.0.0.1:5197', Authorization: `Bearer ${session.token}` }, data: setup });
  expect(saved.status()).toBe(200);
  const invalid = { token: `v1.${'f'.repeat(64)}.${Date.now() + 2 * 365 * 86400000}.${'A'.repeat(43)}`, expiresAt: Date.now() + 2 * 365 * 86400000 };
  await page.addInitScript(({ key, session, invalid }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(session));
    localStorage.setItem('persona-interview-session:https://invalid-newer.trycloudflare.com/api', JSON.stringify(invalid));
  }, { key: legacyKey, session, invalid });
  const handshakes: { previousToken?: string }[] = [];
  page.on('request', request => { if (request.url() === `${apiBase}/auth/session`) handshakes.push(request.postDataJSON()); });
  await page.goto('./');
  await expect(page.getByLabel('참가자 이름')).toHaveValue('주소 변경 전 지원자');
  expect(handshakes).toHaveLength(2); expect(handshakes[0]).toEqual({ previousToken: invalid.token }); expect(handshakes[1]).toEqual({ previousToken: session.token });
  const stable = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), sessionKey);
  expect(stable.token.split('.')[1]).toBe(session.token.split('.')[1]);
  expect(await page.evaluate(key => Boolean(localStorage.getItem(key)), legacyKey)).toBe(true);
  await page.reload(); await expect(page.getByLabel('직무 또는 연구 분야')).toHaveValue('보관된 연구 분야');
  expect(handshakes).toHaveLength(2);
  await page.evaluate(key => { const session = JSON.parse(localStorage.getItem(key)!); session.expiresAt = Date.now() - 1; localStorage.setItem(key, JSON.stringify(session)); }, sessionKey);
  await page.reload(); await expect(page.getByLabel('참가자 이름')).toHaveValue('주소 변경 전 지원자');
  expect(handshakes).toHaveLength(3); expect(handshakes[2]).toEqual({ previousToken: stable.token });
});

test('an admin can change studio styles across origins and visitors can start from one', async ({ page }) => {
  const session = createSession('only-for-split-browser-test-session-secret');
  await page.addInitScript(({ key, session }) => localStorage.setItem(key, JSON.stringify(session)), { key: sessionKey, session });
  await page.goto('./');
  await page.getByRole('button',{name:'관리자 설정'}).click();
  await page.getByLabel('관리자 비밀번호').fill('split-admin-fixture');
  await page.getByRole('button',{name:'들어가기'}).click();
  const editor=page.getByRole('heading',{name:'페르소나 스튜디오 설정'});
  await expect(editor).toBeVisible();
  await page.getByText('공감형 코치',{exact:true}).click();
  await page.getByRole('textbox',{name:'스타일 이름',exact:true}).fill('경청하는 면접관');
  await page.getByRole('button',{name:'스튜디오 설정 저장'}).click();
  await expect(page.getByRole('status').filter({hasText:'스튜디오 설정을 저장했어요'})).toBeVisible();
  await page.goto('./');
  await page.getByRole('button',{name:'페르소나 편집하기'}).click();
  const styles = page.getByRole('navigation', { name: '페르소나 편집 바로가기' }).getByRole('button', { name: '질문 스타일' });
  await styles.click();
  await page.getByRole('button',{name:/경청하는 면접관/}).click();
  await expect(page.getByRole('region', { name: '질문 스타일 내용' })).toBeVisible();
  await expect(page.locator('.studio-preview')).toContainText('편하게');
  await page.getByRole('navigation', { name: '페르소나 편집 바로가기' }).getByRole('button', { name: '세부 설정' }).click();
  const name = page.getByLabel('호칭', { exact: true });
  await name.fill('');
  await expect(page.getByRole('button', { name: /현재 설정으로 계속/ })).toHaveCount(0);
  await page.getByRole('button', { name: '다음: 연습 메모' }).click();
  await page.getByRole('button', { name: '다음: 기본 정보' }).click();
  await expect(name).toBeFocused();
  await expect(page.getByRole('alert')).toContainText('호칭을 입력');
  await name.fill('경청 코치');
  await page.getByRole('button', { name: '다음: 연습 메모' }).click();
  await page.getByRole('button',{name:'다음: 기본 정보'}).click();
  await expect(page.getByLabel('참가자 이름')).toBeVisible();
});

test('admin can reopen another participant’s saved conversation and scores on mobile after a reload', async ({ page }) => {
  const session = createSession('only-for-split-browser-test-session-secret');
  await page.addInitScript(({ key, session }) => localStorage.setItem(key, JSON.stringify(session)), { key: sessionKey, session });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./#admin');
  await page.getByLabel('관리자 비밀번호').fill('split-admin-fixture');
  await page.getByRole('button', { name: '들어가기' }).click();
  const archive = page.getByRole('region', { name: '참가자별 면접 기록' });
  await archive.getByLabel('참가자 이름 또는 지원 분야').fill('없는 이름');
  await archive.getByRole('button', { name: '검색' }).click();
  await expect(archive.getByText('검색 조건에 맞는 면접이 없어요.')).toBeVisible();
  await archive.getByLabel('참가자 이름 또는 지원 분야').fill('합성 기록');
  await archive.getByRole('button', { name: '검색' }).click();
  await archive.getByRole('button', { name: /합성 기록 참가자/ }).click();
  await expect(archive.getByText('합성 문단 피드백입니다.')).toBeVisible();
  await expect(archive.getByText('합성 평가 요약입니다.')).toBeVisible();
  await expect(archive.locator('.practice-total')).toHaveText('61 / 70점');
  await archive.getByRole('button', { name: '대화 내역' }).click();
  await expect(archive.getByText('합성 면접 답변입니다.')).toBeVisible();
  await expect(archive.getByText('합성 면접 질문입니다.')).toBeVisible();
  expect(await archive.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.reload();
  await archive.getByRole('button', { name: /합성 기록 참가자/ }).click();
  await expect(archive.getByText('합성 평가 요약입니다.')).toBeVisible();
});
