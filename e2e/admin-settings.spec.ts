import { test, expect } from '@playwright/test';
import { NOTE_THRESHOLDS, type PromptSettings, type PromptSettingsInput } from '../shared/analysis';

const defaults: PromptSettingsInput = { judgeInstructions: 'You are a Korean-language interview practice coach. Synthetic default prompt for the browser test, long enough to pass validation.', refineEnabled: false, refineInstructions: 'Synthetic refine prompt.', judgeModel: '', includeVideoNotes: true, noteThresholds: { ...NOTE_THRESHOLDS },
  sttProvider: 'worker', sttCloudModel: '', sttPrompt: 'Synthetic transcription prompt.', audioNotesSource: 'rules', omniModel: '', omniNotesPrompt: 'Synthetic omni notes prompt.', omniMaxAnswerSeconds: 90, keepAnswerAudio: false, judgeContextBasics: true, judgeContextPosting: true, judgeContextItems: true, judgeContextDocuments: true, judgeContextMaxChars: 12000 };
const env = { judgeModel: 'synthetic-judge', judgeHost: 'synthetic.example', judgeConfigured: true, omniModel: 'synthetic-omni', omniHost: 'synthetic.example', omniConfigured: true, sttWorkerModel: 'synthetic-stt', sttHost: '127.0.0.1:7871', sttConfigured: true };

test('admin page opens only with the password, keeps edits, saves with that password, survives a reload and locks again', async ({ page }) => {
  let settings: PromptSettings = { ...defaults, updatedAt: 0, version: 'aaaaaaaaaaaa' };
  const puts: { body: PromptSettingsInput; key: string | undefined }[] = [], gets: (string | undefined)[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname, method = request.method();
    const reply = (value: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
    const key = request.headers()['x-admin-key'], allowed = key === 'synthetic-admin';
    if (path === '/api/config') return reply({ configured: false, defaultFaceId: '', faces: [], accessRequired: false, participantId: 'P-synthetic' });
    if (['/api/documents', '/api/panels', '/api/meetings'].includes(path)) return reply([]);
    if (path === '/api/draft') return reply(null);
    if (path === '/api/admin/prompts' && method === 'GET') { gets.push(key); return allowed ? reply({ settings, defaults, admin: { required: true, allowed }, env }) : reply({ error: '관리자 비밀번호가 맞지 않습니다. 서버 환경 변수 ADMIN_KEY 값을 입력해 주세요.' }, 403); }
    if (path === '/api/admin/prompts' && method === 'PUT') {
      puts.push({ body: request.postDataJSON(), key });
      if (!allowed) return reply({ error: '관리자 비밀번호가 맞지 않습니다.' }, 403);
      settings = { ...request.postDataJSON(), updatedAt: Date.now(), version: 'bbbbbbbbbbbb' };
      return reply({ settings, defaults, admin: { required: true, allowed }, env });
    }
    return reply({ error: `unexpected ${method} ${path}` }, 404);
  });
  await page.goto('/#admin');
  await expect(page.getByRole('heading', { name: '관리자 설정' })).toBeVisible();
  await expect(page.getByLabel('평가 시스템 프롬프트')).toHaveCount(0);
  expect(gets).toHaveLength(0);
  const password = page.getByLabel('관리자 비밀번호');
  await password.fill('wrong'); await page.getByRole('button', { name: '들어가기' }).click();
  await expect(page.getByRole('alert').filter({ hasText: '비밀번호가 맞지 않습니다' })).toBeVisible();
  await expect(page.getByLabel('평가 시스템 프롬프트')).toHaveCount(0);
  await password.fill('synthetic-admin'); await page.getByRole('button', { name: '들어가기' }).click();
  await expect(page.getByRole('heading', { name: '면접 기록과 설정' })).toBeVisible();
  const prompt = page.getByLabel('평가 시스템 프롬프트');
  await expect(prompt).toHaveValue(defaults.judgeInstructions);
  await expect(page.getByRole('button', { name: '저장' })).toBeDisabled();
  await page.getByLabel('빠른 말속도').fill('7');
  await prompt.fill(`${defaults.judgeInstructions}\n추가 규칙: 항상 존댓말로 쓴다.`);
  await page.locator('label.analysis-option', { hasText: '1차 평가가 검증을 통과한 뒤' }).locator('input').check();
  // Pipeline switches: omni transcription reveals its prompt; omni notes force audio retention on.
  await page.getByRole('radio', { name: /Omni 오디오 LLM 클라우드/ }).check();
  await expect(page.getByLabel('Omni 전사 지시문')).toHaveValue(defaults.sttPrompt);
  await page.getByRole('radio', { name: /둘 다/ }).check();
  await expect(page.locator('label.analysis-option', { hasText: '답변 오디오' }).locator('input')).toBeChecked();
  await expect(page.locator('label.analysis-option', { hasText: '답변 오디오' }).locator('input')).toBeDisabled();
  await expect(page.getByText('저장하지 않은 변경이 있습니다.')).toBeVisible();
  await page.getByRole('button', { name: '저장' }).click();
  await expect(page.getByText('저장했습니다 · 버전 bbbbbbbbbbbb')).toBeVisible();
  expect(puts).toHaveLength(1); expect(puts[0].key).toBe('synthetic-admin');
  expect(puts[0].body.noteThresholds.fastRate).toBe(7); expect(puts[0].body.refineEnabled).toBe(true); expect(puts[0].body.judgeInstructions).toContain('추가 규칙');
  expect(puts[0].body.sttProvider).toBe('omni'); expect(puts[0].body.audioNotesSource).toBe('both');
  expect(puts[0].body).not.toHaveProperty('version');
  await expect(page.getByText('저장된 설정과 같습니다.')).toBeVisible();
  // Reloading preserves this tab's admin session. Locking clears it.
  await page.reload();
  await expect(page.getByRole('heading', { name: '면접 기록과 설정' })).toBeVisible();
  await expect(page.getByLabel('빠른 말속도')).toHaveValue('7');
  await page.getByRole('button', { name: '잠그기' }).click();
  await expect(page.getByLabel('관리자 비밀번호')).toBeVisible();
  await page.reload(); await expect(page.getByLabel('관리자 비밀번호')).toBeVisible();
  // Header buttons route between the views.
  await page.getByRole('button', { name: '전사·평가' }).click(); await expect(page).toHaveURL(/#analysis$/);
  await page.getByRole('button', { name: '관리자 설정' }).click(); await expect(page).toHaveURL(/#admin$/);
});
