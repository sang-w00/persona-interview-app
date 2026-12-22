import { readInterviewRecord } from './interview-archive';
import type { ArchivePage } from '../shared/interview-archive';
import { z } from 'zod';
import express, { type Request, type Response, type NextFunction } from 'express';
import { PromptSettingsInputSchema, type PromptSettings } from '../shared/analysis';
import { aiConfig } from './interview-ai';
import type { RecordStore } from './persistence';
import { adminState, defaultPromptSettings, loadPromptSettings, resetPromptSettings, savePromptSettings } from './prompt-settings';
import { loadStudio, saveStudio } from './studio';
import { TavusClient, TavusError } from './tavus';

const wrap = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) => Promise.resolve().then(() => fn(req, res)).catch(next);

/** `/api/admin/prompts`: read and edit the judge harness behind the admin password (x-admin-key). Never returns API keys. */
export function adminRouter(store: RecordStore, client: TavusClient) {
  const router = express.Router();
  const host = (url: string) => { try { return new URL(url).host; } catch { return ''; } };
  const payload = async (req: Request, settings?: PromptSettings) => {
    const judge = aiConfig('judge'), omni = aiConfig('omni'), stt = aiConfig('stt');
    return { settings: settings ?? await loadPromptSettings(store), defaults: defaultPromptSettings(), admin: adminState(req),
      env: { judgeModel: judge.model, judgeHost: host(judge.baseUrl), judgeConfigured: !!judge.key, omniModel: omni.model, omniHost: host(omni.baseUrl), omniConfigured: !!omni.key, sttWorkerModel: stt.model, sttHost: host(stt.baseUrl), sttConfigured: !!stt.key } };
  };
  const guard = (req: Request) => { if (!adminState(req).allowed) throw new TavusError('관리자 비밀번호가 맞지 않습니다. 서버 환경 변수 ADMIN_KEY 값을 입력해 주세요.', 403); };
  router.use(express.json({ limit: '400kb' }));
  router.get('/interviews', wrap(async (req, res) => {
    guard(req);
    const filter = z.object({
      before: z.coerce.number().int().positive().default(Number.MAX_SAFE_INTEGER),
      cursor: z.string().uuid().optional(), search: z.string().trim().max(200).default(''),
    }).parse(req.query);
    const rows = await store.archivedInterviews({ ...filter, cursor: filter.cursor ?? '' });
    const interviews = rows.slice(0, 25), last = interviews.at(-1);
    const page: ArchivePage = { interviews, next: rows.length > interviews.length && last ? { createdAt: last.createdAt, id: last.id } : null };
    res.json(page);
  }));
  router.get('/interviews/:id', wrap(async (req, res) => {
    guard(req);
    res.json(await readInterviewRecord(store, z.string().uuid().parse(req.params.id)));
  }));
  router.get('/logs', wrap(async (req, res) => {
    guard(req);
    const query = z.object({ before: z.coerce.number().int().positive().default(Number.MAX_SAFE_INTEGER),
      cursor: z.string().max(180).default(''), meeting: z.union([z.string().uuid(), z.literal('')]).default(''),
      visitor: z.string().regex(/^[a-zA-Z0-9_-]{0,10}$/).default(''), problems: z.enum(['0','1']).default('0') }).parse(req.query);
    const rows = await store.adminActivity({ ...query, problems: query.problems === '1' });
    res.json({ rows: rows.slice(0,50), more: rows.length > 50 });
  }));
  router.get('/studio', wrap(async (req, res) => { guard(req); res.json(await loadStudio(store, client)); }));
  router.get('/media', wrap(async (req, res) => {
    guard(req);
    const [faces, voices, pals] = await Promise.all([client.faces(true), client.voices(), client.studioPals()]);
    const pairs = pals.map(({ palId, id: faceId, name, voiceId, external }) => ({ palId, faceId, name, voiceId, external }));
    res.json({ faces, voices, pairs });
  }));
  router.put('/studio/pals/:id/voice', wrap(async (req, res) => {
    guard(req);
    const id = z.string().regex(/^[\w-]{1,128}$/), voice = z.union([z.literal(''), id]);
    const { faceId, previousVoiceId, voiceId } = z.object({ faceId: id, previousVoiceId: voice, voiceId: voice }).parse(req.body);
    res.json(await client.setStudioVoice(id.parse(req.params.id), faceId, previousVoiceId, voiceId));
  }));
  router.put('/studio', wrap(async (req, res) => { guard(req); res.json(await saveStudio(store, req.body)); }));
  router.get('/prompts', wrap(async (req, res) => { guard(req); res.json(await payload(req)); }));
  router.put('/prompts', wrap(async (req, res) => { guard(req); res.json(await payload(req, await savePromptSettings(store, PromptSettingsInputSchema.parse(req.body)))); }));
  router.post('/prompts/reset', wrap(async (req, res) => { guard(req); res.json(await payload(req, await resetPromptSettings(store))); }));
  return router;
}
