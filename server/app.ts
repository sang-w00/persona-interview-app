import { pitchFace, pitchText } from '../shared/pitch';
import { ARCHIVE_CONSENT } from '../shared/interview-archive';
import { activityRecorder } from './activity';
import { starterStudio } from '../shared/studio';
import { loadStudio, curate } from './studio';
import type { Capabilities } from '../shared/contracts';
import express, { type Request, type Response, type NextFunction } from 'express';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { z } from 'zod';
import type { RecordStore } from './persistence';
import { MAX_FILE_BYTES, parseDocumentCore, documentFromPdfPages } from './document-core';
import { TavusClient, TavusError, protectedStudioPal, defaultFaceId, newMeetingUsername, selectedPersona, tavusConfigured } from './tavus';
import { activeMeeting, meetingPlatform, PersonaSchema, SetupSchema, StartSchema, type MeetingRun, type Setup, type SavedPanel } from '../shared/contracts';
import type { InterviewDocument } from '../shared/types';
import { createSession, passwordMatches, sessionOwner, splitBackendConfig } from './session';
import { analysisRouter, deleteMeetingAnalysis } from './analysis-routes';
import { adminRouter } from './admin-routes';
import { loadPromptSettings, sttStatus } from './prompt-settings';
import { aiConfig, type InterviewAI } from './interview-ai';
import type { AnalysisCapabilities } from '../shared/analysis';
const wrap = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) => Promise.resolve().then(() => fn(req, res)).catch(next);
interface Agent {
    username: string;
    palId?: string;
    provisioning?: boolean;
}
export function createApp(store: RecordStore, client = new TavusClient(), options: { serveStatic?: boolean; hosted?: boolean; parseDocument?: typeof parseDocumentCore; ai?: InterviewAI } = {}) {
    const split = splitBackendConfig();
    const app = express();
    app.disable('x-powered-by');
    const locks = new Set<string>(), limits = new Map<string, {
        count: number;
        until: number;
    }>();
    const owner = (res: Response) => String(res.locals.owner);
    const locked = async <T,>(res: Response, action: () => Promise<T>) => {
        const id = owner(res);
        if (locks.has(id))
            throw new TavusError('이전 요청을 처리하고 있습니다. 잠시 후 다시 확인해 주세요.', 409);
        locks.add(id);
        const leaseToken = randomUUID();
        let acquired = false;
        try {
            if (store.acquireLock) {
                acquired = await store.acquireLock(id, leaseToken, Date.now() + 10 * 60_000);
                if (!acquired) throw new TavusError('이전 회의 요청을 처리하고 있습니다. 잠시 후 확인해 주세요.', 409);
            }
            return await action();
        }
        finally {
            try {
                if (acquired) await store.releaseLock?.(id, leaseToken);
            }
            finally {
                locks.delete(id);
            }
        }
    };
    // Hold the same lease as meeting creation while checking whether a conferencing slot is idle.
    const releaseIdlePal = async (palId: string) => {
        if (protectedStudioPal(palId)) return false;
        const id = await store.findPalOwner?.(palId);
        const lease = randomUUID();
        if (!id || !store.acquireLock || !store.releaseLock || !(await store.acquireLock(id, lease, Date.now() + 120000))) return false;
        try {
            const agent = await store.get<Agent>('agent', id, id);
            if (agent?.palId !== palId || agent.provisioning || (await store.list<MeetingRun>('meeting', id)).some(run => activeMeeting(run.state))) return false;
            await client.deletePal(palId);
            delete agent.palId;
            await store.put('agent', id, id, agent);
            return true;
        } finally { await store.releaseLock(id, lease); }
    };
    const getRun = async (req: Request, res: Response) => {
        const run = await store.get<MeetingRun>('meeting', z.string().uuid().parse(req.params.id), owner(res));
        if (!run)
            throw new TavusError('회의 기록을 찾을 수 없습니다.', 404);
        return run;
    };
    const save = async (run: MeetingRun, res: Response) => { run.updatedAt = Date.now(); await store.put('meeting', run.id, owner(res), run); return run; };
    app.use('/api', activityRecorder(store));
    app.use('/api', (req, res, next) => {
        res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' });
        const origin = req.get('origin');
        if (split) res.vary('Origin');
        if (origin && origin !== (split?.frontendOrigin || process.env.APP_ORIGIN || `http://${req.get('host')}`))
            return res.status(403).json({ error: '허용되지 않은 요청 출처입니다.' });
        if (split && origin) {
            res.set('Access-Control-Allow-Origin', split.frontendOrigin);
            if (req.method === 'OPTIONS') {
                const method = req.get('Access-Control-Request-Method') || '';
                const headers = (req.get('Access-Control-Request-Headers') || '').split(',').map(header => header.trim().toLowerCase()).filter(Boolean);
                if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method) || headers.some(header => !['authorization', 'content-type', ...(req.path.startsWith('/admin/') ? ['x-admin-key'] : [])].includes(header)))
                    return res.status(403).json({ error: '허용되지 않은 요청입니다.' });
                return res.set({ 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE', 'Access-Control-Allow-Headers': req.path.startsWith('/admin/') ? 'Authorization, Content-Type, X-Admin-Key' : 'Authorization, Content-Type', 'Access-Control-Max-Age': '600' }).status(204).end();
            }
        }
        if (req.path === '/health' && req.method === 'GET') return res.json({ ok: true });
        const login = split && req.path === '/auth/session' && req.method === 'POST';
        const paid = req.method === 'POST' && /^\/meetings\/?$/.test(req.path), bucketId = `${req.ip}:${login ? 'login' : paid ? 'paid' : 'normal'}`, now = Date.now();
        if (limits.size > 10000)
            for (const [key, value] of limits)
                if (value.until < now)
                    limits.delete(key);
        let bucket = limits.get(bucketId);
        if (!bucket || bucket.until < now) {
            bucket = { count: 0, until: now + 60000 };
            limits.set(bucketId, bucket);
        }
        if (++bucket.count > (paid || login ? 8 : 180))
            return res.set('Retry-After', '60').status(429).json({ error: '요청이 너무 많습니다. 1분 뒤 다시 시도해 주세요.' });
        if (split) {
            if (login) return next();
            const token = /^Bearer (.+)$/.exec(req.get('Authorization') || '')?.[1];
            const id = token && sessionOwner(token, split.sessionSecret);
            if (!id) return res.status(401).json({ error: '이용 정보를 확인하지 못했습니다. 다시 연결해 주세요.' });
            res.locals.owner = id;
            return next();
        }
        const cookie = req.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith('persona_interview_owner='))?.split('=')[1];
        const authenticatedUser = options.hosted ? req.get('oai-authenticated-user-id') : undefined;
        const id = authenticatedUser ? createHash('sha256').update(`persona-interview:${authenticatedUser}`).digest('hex') : cookie && /^[a-f0-9]{64}$/.test(cookie) ? cookie : randomBytes(32).toString('hex');
        res.locals.owner = id;
        if (cookie !== id)
            res.cookie('persona_interview_owner', id, { httpOnly: true, sameSite: 'strict', secure: process.env.APP_ORIGIN?.startsWith('https://') || false, path: '/', maxAge: 31536000000 });
        if (req.path !== '/config' && process.env.APP_ACCESS_TOKEN) {
            const given = Buffer.from(req.get('X-App-Token') || ''), expected = Buffer.from(process.env.APP_ACCESS_TOKEN);
            if (given.length !== expected.length || !timingSafeEqual(given, expected))
                return res.status(401).json({ error: '연결 설정에서 앱 접근 암호를 입력해 주세요.' });
        }
        next();
    });
    app.post('/api/auth/session', express.json({ limit: '2kb' }), wrap(async (req, res) => {
        if (!split) return res.status(404).json({ error: 'API 경로를 찾을 수 없습니다.' });
        const input = z.object({ password: z.string().min(1).max(1024).optional(), previousToken: z.string().max(512).optional() }).parse(req.body);
        if (split.password && !passwordMatches(input.password || '', split.password)) return res.status(401).json({ error: '접근 암호를 확인해 주세요.' });
        const session = createSession(split.sessionSecret, input.previousToken);
        res.locals.owner = sessionOwner(session.token, split.sessionSecret);
        res.json(session);
    }));
    app.get('/api/analysis/config', wrap(async (_req, res) => {
        const settings = await loadPromptSettings(store), stt = sttStatus(settings), judge = aiConfig('judge');
        const result: AnalysisCapabilities = { version: 'live-analysis-v1', tavus: { configured: tavusConfigured() },
            stt: { configured: stt.configured, model: `${stt.model}${stt.provider === 'worker' ? '' : ` (${stt.provider === 'qwen_asr' ? 'Qwen ASR' : 'omni'})`}` }, judge: { configured: !!judge.key, model: settings.judgeModel || judge.model },
            video: { mode: 'on_device_nonverbal', modelConnected: true } };
        res.json(result);
    }));
    app.get('/api/config', wrap(async (req, res) => {
        const result: Capabilities = { styles: starterStudio.styles, configured: tavusConfigured(), defaultFaceId: defaultFaceId(), faces: [] as {
                id: string;
                name: string;
            }[], error: undefined as string | undefined, accessRequired: !!process.env.APP_ACCESS_TOKEN, participantId: `P-${owner(res).slice(0, 10)}` };
        const expected = process.env.APP_ACCESS_TOKEN;
        if (!split && expected && req.get('X-App-Token') !== expected) {
            result.faces = [];
            result.defaultFaceId = '';
            return res.json(result);
        }
        if (result.configured)
            try {
                const [catalog, faces] = await Promise.allSettled([loadStudio(store, client), client.faces()]);
                if (catalog.status === 'rejected') throw catalog.reason;
                const studio = catalog.value;
                result.styles = studio.styles;
                if (faces.status === 'rejected') throw faces.reason;
                result.faces = curate(studio.faces, faces.value);
                if (!result.faces.length && studio === starterStudio) result.faces = faces.value.slice(0, 3);

            }
            catch (error) {
                result.error = error instanceof TavusError ? error.message : '아바타 목록을 불러오지 못했습니다.';
            }
        else result.styles = (await loadStudio(store)).styles;
        res.json(result);
    }));
    app.post('/api/documents', express.raw({ type: 'application/octet-stream', limit: MAX_FILE_BYTES }), wrap(async (req, res) => {
        if (!Buffer.isBuffer(req.body))
            throw new TavusError('파일을 바이너리 형식으로 전송해 주세요.', 415);
        if ((await store.list('document', owner(res))).length >= 40)
            throw new TavusError('보관 문서는 최대 40개입니다. 사용하지 않는 자료를 삭제해 주세요.', 400);
        const document = await (options.parseDocument || parseDocumentCore)(req.body, z.string().min(1).max(255).parse(req.query.name));
        await store.put('document', document.id, owner(res), document);
        res.status(201).json(document);
    }));
    app.post('/api/documents/extracted', express.json({ limit: '1mb' }), wrap(async (req, res) => {
        if ((await store.list('document', owner(res))).length >= 40) throw new TavusError('보관 문서는 최대 40개입니다. 사용하지 않는 자료를 삭제해 주세요.', 400);
        const input = z.object({ name: z.string().min(1).max(255), pages: z.array(z.object({ pageNumber: z.number().int().min(1).max(100), text: z.string().max(250_000) })).min(1).max(100) }).parse(req.body);
        const document = documentFromPdfPages(input.name, input.pages);
        await store.put('document', document.id, owner(res), document);
        res.status(201).json(document);
    }));
    app.use('/api/meetings/:id/analysis', analysisRouter(store, options.ai));
    app.use('/api/admin', adminRouter(store, client));
    app.use('/api', express.json({ limit: '128kb' }));
    app.post('/api/device-events', wrap(async (req, res) => {
        const input = z.object({ status: z.enum(['ready', 'denied','prepare_failed']) }).parse(req.body);
        res.json({ status: input.status });
    }));
    app.post('/api/meetings/:id/device-events', wrap(async (req, res) => {
        await getRun(req, res);
        res.json(z.object({ status: z.enum(['camera_started','camera_stopped','camera_failed']) }).parse(req.body));
    }));
    app.get('/api/documents', async (_req, res) => res.json(await store.list('document', owner(res))));
    app.delete('/api/documents/:id', wrap(async (req, res) => { await store.delete('document', z.string().uuid().parse(req.params.id), owner(res)); res.json({ ok: true }); }));
    for (const kind of ['draft', 'pitch-draft']) {
        app.get('/api/' + kind, async (_req, res) => res.json(await store.get(kind, owner(res), owner(res)) || null));
        app.put('/api/' + kind, wrap(async (req, res) => {
            const setup = SetupSchema.parse(req.body);
            delete setup.pitchQuestions;
            await store.put(kind, owner(res), owner(res), setup);
            res.json(setup);
        }));
    }
    app.get('/api/panels', async (_req, res) => res.json(await store.list('panel', owner(res))));
    app.post('/api/panels', wrap(async (req, res) => {
        const input = z.object({ name: z.string().trim().min(1).max(100), panel: z.array(PersonaSchema).min(1).max(3), selectedInterviewerId: z.string().uuid() }).refine(value => value.panel.some(p => p.interviewerId === value.selectedInterviewerId)).parse(req.body);
        if ((await store.list('panel', owner(res))).length >= 30)
            throw new TavusError('저장한 설정은 최대 30개입니다. 이전 설정을 정리해 주세요.', 400);
        const panel: SavedPanel = { ...input, id: randomUUID(), createdAt: Date.now() };
        await store.put('panel', panel.id, owner(res), panel);
        res.status(201).json(panel);
    }));
    app.delete('/api/panels/:id', wrap(async (req, res) => { await store.delete('panel', z.string().uuid().parse(req.params.id), owner(res)); res.json({ ok: true }); }));
    app.get('/api/meetings', async (_req, res) => res.json(await store.list('meeting', owner(res))));
    app.post('/api/meetings', wrap(async (req, res) => {
        const result = await locked(res, async () => {
            const input = StartSchema.parse(req.body), existing = await store.get<MeetingRun>('meeting', input.requestId, owner(res));
            if (existing)
                return { status: 200, body: existing };
            if (!tavusConfigured())
                throw new TavusError('서버의 TAVUS_API_KEY를 설정한 뒤 다시 연결해 주세요.', 503);
            if ((await store.list<MeetingRun>('meeting', owner(res))).some(run => activeMeeting(run.state)))
                throw new TavusError('진행 중이거나 확인이 필요한 회의가 있습니다. 기존 요청을 먼저 확인·종료해 주세요.', 409);
            if ((await store.list('meeting', owner(res))).length >= 100)
                throw new TavusError('회의 기록은 최대 100개입니다. 이전 기록을 삭제해 주세요.', 400);
            const setup: Setup = structuredClone(input.setup), persona = selectedPersona(setup);
            if (setup.pitchQuestions && (setup.language !== 'en' || persona.faceId !== pitchFace || setup.documentIds.length > 1))
                throw new TavusError('Check the English pitch settings.', 400);
            persona.faceId ||= defaultFaceId();
            if (!persona.faceId)
                throw new TavusError('면접관 아바타를 선택해 주세요.', 400);
            const docs = new Map(await Promise.all(setup.documentIds.map(async (id): Promise<[string, InterviewDocument]> => {
                const doc = await store.get<InterviewDocument>('document', id, owner(res));
                if (!doc)
                    throw new TavusError('선택한 자료를 찾을 수 없습니다. 자료 목록을 다시 확인해 주세요.', 400);
                return [id, doc];
            })));
            for (const item of setup.items)
                if (item.sourceDoc) {
                    const doc = docs.get(item.sourceDoc), segment = doc?.segments.find(segment => segment.id === item.sourceSegment);
                    if (!segment || !segment.text.includes(item.quote))
                        throw new TavusError('경험 항목의 인용문이 선택한 원문과 일치하지 않습니다. 자료를 다시 확인해 주세요.', 400);
                }
            const run: MeetingRun = { id: input.requestId, setup, captureConsent: input.captureConsent, archiveConsent: input.archiveConsent, meetingUrl: input.meetingUrl, platform: meetingPlatform(input.meetingUrl)!, state: 'preparing', conversationName: `PERSONA_INTERVIEW ${input.requestId}`, createdAt: Date.now(), updatedAt: Date.now(), transcript: [] };
            if (!await store.insertIfAbsent('meeting', run.id, owner(res), run))
                throw new TavusError('이미 사용된 요청 ID입니다. 회의 기록을 확인해 주세요.', 409);
            let dispatching = false;
            try {
                const template = (await client.studioPals()).find(pal => pal.id === persona.faceId);
                if (setup.pitchQuestions && !template) throw new TavusError('The VC interviewer is unavailable.', 409);
                if (template) {
                    if (!template.shareable) throw new TavusError('스튜디오 면접관의 기본 설정에서 이전 회의 정보를 지운 뒤 초대해 주세요.', 409);
                    run.palId = template.palId;
                } else {
                    let agent = await store.get<Agent>('agent', owner(res), owner(res));
                    if (!agent || protectedStudioPal(agent.palId)) {
                        agent = { username: newMeetingUsername() };
                        await store.put('agent', owner(res), owner(res), agent);
                    }
                    if (!agent.palId && agent.provisioning) {
                        agent.palId = await client.recoverPal(agent.username);
                        if (protectedStudioPal(agent.palId)) {
                            agent = { username: newMeetingUsername() };
                            await store.put('agent', owner(res), owner(res), agent);
                        } else if (!agent.palId)
                            throw new TavusError('이전 면접관 생성 결과를 아직 확인하지 못했습니다. Tavus 관리 화면을 확인해 주세요.', 409);
                    }
                    if (!agent.palId) {
                        agent.provisioning = true;
                        await store.put('agent', owner(res), owner(res), agent);
                        try {
                            agent.palId = await client.createPal(setup, agent.username, releaseIdlePal);
                        }
                        catch (error) {
                            if (!(error instanceof TavusError && error.uncertain)) {
                                agent.provisioning = false;
                                await store.put('agent', owner(res), owner(res), agent);
                            }
                            throw error;
                        }
                    }
                    else {
                        try {
                            await client.updatePal(agent.palId, setup);
                        }
                        catch (error) {
                            if (!(error instanceof TavusError && error.code === 'not_found'))
                                throw error;
                            // Our PAL was evicted (FIFO plan limit) by another owner's invitation: create a fresh one under the same username.
                            delete agent.palId;
                            agent.provisioning = true;
                            await store.put('agent', owner(res), owner(res), agent);
                            agent.palId = await client.createPal(setup, agent.username, releaseIdlePal);
                        }
                    }
                    agent.provisioning = false;
                    await store.put('agent', owner(res), owner(res), agent);
                    run.palId = agent.palId;
                }
                run.state = 'uncertain';
                await save(run, res);
                dispatching = true;
                const deck = setup.pitchQuestions && docs.get(setup.documentIds[0]);
                const excluded = new Set(setup.items.filter(item => item.priority === 'exclude').map(item => item.sourceSegment));
                run.conversationId = await client.start(run, deck ? pitchText({ ...deck, segments: deck.segments.filter(s => !excluded.has(s.id)) }) : undefined);
                run.state = 'requested';
            }
            catch (error) {
                run.state = dispatching && (!(error instanceof TavusError) || error.uncertain) ? 'uncertain' : 'failed';
                run.error = error instanceof TavusError ? error.message : '면접관을 초대하지 못했습니다. 상태를 확인해 주세요.';
            }
            return { status: 201, body: await save(run, res) };
        });
        // Workers may stop pending work once the response is sent.
        res.status(result.status).json(result.body);
    }));
    app.get('/api/meetings/:id', wrap(async (req, res) => res.json(await getRun(req, res))));
    app.put('/api/meetings/:id/archive-consent', wrap(async (req, res) => {
        const { consent } = z.object({ consent: z.union([z.literal(ARCHIVE_CONSENT), z.null()]) }).parse(req.body);
        res.json(await locked(res, async () => {
            const run = await getRun(req, res);
            if (run.archiveConsent === (consent ?? undefined)) return run;
            run.archiveConsent = consent ?? undefined;
            return save(run, res);
        }));
    }));
    app.post('/api/meetings/:id/sync', wrap(async (req, res) => {
        const result = await locked(res, async () => {
            const run = await getRun(req, res);
            if (!run.conversationId && run.state === 'preparing') {
                run.state = 'failed';
                run.error = '참가 요청 전에 준비가 중단되었습니다. 새 면접을 준비해 주세요.';
                return await save(run, res);
            }
            if (!run.conversationId && run.state === 'uncertain') {
                run.conversationId = await client.recoverConversation(run.conversationName);
                if (!run.conversationId) {
                    run.error = '참가 결과를 아직 확인하지 못했습니다. 중복 초대는 보내지 않았습니다. Tavus 관리 화면을 확인해 주세요.';
                    return await save(run, res);
                }
                await save(run, res);
            }
            return await save(await client.tuneConversation(await client.sync(run)), res);
        });
        res.json(result);
    }));
    app.post('/api/meetings/:id/end', wrap(async (req, res) => {
        const result = await locked(res, async () => {
            let run = await getRun(req, res);
            if (!activeMeeting(run.state))
                return run;
            if (!run.conversationId) {
                run.conversationId = await client.recoverConversation(run.conversationName);
                if (!run.conversationId)
                    throw new TavusError('참가 결과를 확인한 뒤 종료할 수 있습니다. Tavus 관리 화면을 확인해 주세요.', 409);
                await save(run, res);
            }
            run = await client.endRun(run);
            return await save(run, res);
        });
        res.json(result);
    }));
    app.delete('/api/meetings/:id', wrap(async (req, res) => {
        await locked(res, async () => {
            const run = await getRun(req, res);
            if (activeMeeting(run.state)) throw new TavusError('진행 중인 회의를 종료한 뒤 기록을 삭제해 주세요.', 409);
            await store.delete('meeting', run.id, owner(res));
            await deleteMeetingAnalysis(store, owner(res), run.id);
        });
        res.json({ ok: true });
    }));
    app.delete('/api/data', wrap(async (_req, res) => {
        const result = await locked(res, async () => {
            if ((await store.list<MeetingRun>('meeting', owner(res))).some(run => activeMeeting(run.state))) throw new TavusError('진행 중인 회의와 요청을 종료한 뒤 삭제해 주세요.', 409);
            await store.deleteOwner(owner(res));
            return { ok: true };
        });
        res.json(result);
    }));
    app.use('/api', (_req, res) => res.status(404).json({ error: 'API 경로를 찾을 수 없습니다.' }));
    if (options.serveStatic !== false && process.env.NODE_ENV === 'production') {
        app.use(express.static(resolve('dist')));
        app.get('/{*path}', (req, res) => req.path.includes('.') ? res.sendStatus(404) : res.sendFile(resolve('dist/index.html')));
    }
    app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
        if (error instanceof z.ZodError)
            return res.status(400).json({ error: '입력 형식이나 허용 범위를 확인해 주세요.', fields: error.issues.map(issue => issue.path.join('.')) });
        if (error instanceof TavusError)
            return res.status(error.status).json({ error: error.message });
        if (error && typeof error === 'object' && 'type' in error && error.type === 'entity.too.large')
            return res.status(413).json({ error: '파일 또는 요청 크기가 너무 큽니다. 파일당 최대 20MB입니다.' });
        return res.status(400).json({ error: error instanceof Error && /문서|파일|PDF|PPTX|DOCX|ZIP|텍스트/.test(error.message) ? error.message : '요청을 처리하지 못했습니다. 다시 시도해 주세요.' });
    });
    return app;
}
