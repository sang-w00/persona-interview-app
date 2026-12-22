import { practiceEvidence } from '../shared/practice-score';
import { FINAL_INSTRUCTIONS, finalInput, finalState } from './final-feedback';
import type { FinalFeedbackRecord } from '../shared/analysis';
import { audiovisualNotes } from '../shared/audiovisual';
import express, { type Request, type Response, type NextFunction } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AudioSourceSchema, buildNotes, buildVideoNotes, countFillers, countSyllables, exchangeMetrics, groupExchanges, nonverbalRecord, NonverbalUploadSchema, type AnalysisSnapshot, type AnalysisSegment, type AudioChunk, type AudioNotes, type CaptureSession, type JudgeHistoryEntry, type JudgeReport, type NonverbalRecord, type ObservationNote, type OmniNoteSet, type PromptSettings, type SegmentSources } from '../shared/analysis';
import type { MeetingRun, Turn } from '../shared/contracts';
import type { RecordStore } from './persistence';
import { TavusError } from './tavus';
import { acousticUrl, aiConfig, InterviewAI, JudgeValidationError } from './interview-ai';
import { measureWav } from './audio-measurements';
import { buildJudgeContext, keepsAudio, loadPromptSettings, sttStatus } from './prompt-settings';
import type { InterviewDocument } from '../shared/types';
import { deleteMeetingAudio, saveChunkAudio } from './audio-store';
import { generateOmniNotes, omniChunkIds, omniKey } from './omni-notes';

const wrap = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) => Promise.resolve().then(() => fn(req, res)).catch(next);
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export const ANALYSIS_KINDS = ['capture', 'audio_chunk', 'judge_report', 'judge_history', 'nonverbal_session', 'omni_notes', 'final_feedback'] as const;
const HISTORY_LIMIT = 12;

export function summarizeAudio(chunks: AudioChunk[]): AudioNotes[] {
  return (['microphone', 'meeting_audio'] as const).flatMap(source => {
    const rows = chunks.filter(c => c.source === source && c.status === 'completed').sort((a, b) => a.startMs - b.startMs);
    if (!rows.length) return [];
    let durationMs = 0, voicedMs = 0, energy = 0, clipped = 0, longestSilenceMs = 0, trailing = 0;
    let previous: AudioChunk | undefined;
    for (const row of rows) {
      const m = row.measurements;
      // Never infer silence across a dropped chunk, a capture restart, or an unobserved time gap.
      const contiguous = previous && previous.captureId === row.captureId && Math.abs(previous.endMs - row.startMs) <= 50;
      longestSilenceMs = Math.max(longestSilenceMs, m.longestSilenceMs, (contiguous ? trailing : 0) + m.leadingSilenceMs);
      trailing = m.voicedMs ? m.trailingSilenceMs : (contiguous ? trailing : 0) + m.durationMs;
      durationMs += m.durationMs; voicedMs += m.voicedMs;
      energy += 10 ** (m.rmsDbfs / 10) * m.durationMs; clipped += m.clippingFraction * m.durationMs;
      previous = row;
    }
    const text = rows.map(r => r.text).join(' '), transcribedCharacters = text.replace(/\s/g, '').length;
    const fillers = countFillers(text), syllables = countSyllables(text);
    return [{ source, chunkCount: rows.length, durationMs, voicedMs, longestSilenceMs,
      meanRmsDbfs: 10 * Math.log10(Math.max(energy / durationMs, 1e-12)), clippingFraction: clipped / durationMs,
      transcribedCharacters, charactersPerVoicedMinute: voicedMs ? transcribedCharacters * 60000 / voicedMs : null,
      fillerCount: fillers.high, fillerLowConfidenceCount: fillers.low, syllables, syllablesPerVoicedSecond: voicedMs ? syllables * 1000 / voicedMs : null }];
  });
}

/** Tavus turn timestamps are Unix epoch seconds (ms also tolerated); convert to ms relative to meeting creation, else null. */
function tavusTimes(turn: Turn, run: MeetingRun): { startMs: number | null; endMs: number | null } {
  const t = turn.timestamp;
  if (t === undefined || !Number.isFinite(t) || t <= 0) return { startMs: null, endMs: null };
  const epochMs = t > 1e11 ? t : t * 1000, startMs = Math.round(epochMs - run.createdAt);
  if (startMs < -300_000 || startMs > 12 * 3_600_000) return { startMs: null, endMs: null };
  const d = turn.duration, durationMs = d !== undefined && Number.isFinite(d) && d >= 0 ? Math.round(d > 10_000 ? d : d * 1000) : 0;
  return { startMs, endMs: startMs + durationMs };
}
function tavusSegment(turn: Turn, index: number, run: MeetingRun): AnalysisSegment {
  return { id: `tavus-${index}-${hash(turn.text).slice(0, 12)}`, role: turn.role === 'user' ? 'candidate' : 'interviewer', text: turn.text, ...tavusTimes(turn, run), source: 'tavus' };
}

export function interviewTranscript(run: MeetingRun, chunks: AudioChunk[]) {
  const live: AnalysisSegment[] = chunks.filter(c => c.status === 'completed' && c.text).map<AnalysisSegment>(c => ({
    id: c.id, role: c.source === 'microphone' ? 'candidate' : 'interviewer', text: c.text,
    startMs: c.startMs + c.measurements.leadingSilenceMs, endMs: c.endMs - c.measurements.trailingSilenceMs, source: 'live', audio: c.measurements,
  }));
  const liveCandidate = live.filter(s => s.role === 'candidate'), liveInterviewer = live.filter(s => s.role === 'interviewer');
  const tavus = run.transcript.map((t, i) => tavusSegment(t, i, run));
  // Each role comes from exactly one source, so a conversation is never duplicated: the candidate from the microphone when
  // captured (Tavus otherwise); the interviewer from captured tab audio when present, otherwise from the Tavus transcript.
  const sources: SegmentSources = { candidate: liveCandidate.length ? 'live' : tavus.some(s => s.role === 'candidate') ? 'tavus' : 'none',
    interviewer: liveInterviewer.length ? 'live' : tavus.some(s => s.role === 'interviewer') ? 'tavus' : 'none' };
  let segments: AnalysisSegment[] = [
    ...(sources.candidate === 'live' ? liveCandidate : tavus.filter(s => s.role === 'candidate')),
    ...(sources.interviewer === 'live' ? liveInterviewer : tavus.filter(s => s.role === 'interviewer')),
  ];
  if (sources.candidate === 'tavus' && sources.interviewer === 'tavus') segments = tavus;  // keep provider order
  else {
    // Interleave by time; segments without usable time keep their relative order after timed ones of the same role.
    const timed = segments.filter(s => s.startMs !== null).sort((a, b) => a.startMs! - b.startMs! || a.id.localeCompare(b.id));
    segments = [...timed, ...segments.filter(s => s.startMs === null)];
  }
  return { segments, sources, tavus };
}

export async function analysisSnapshot(store: RecordStore, owner: string, run: MeetingRun, settings?: PromptSettings): Promise<AnalysisSnapshot> {
  settings ??= await loadPromptSettings(store);
  const captures = (await store.list<CaptureSession>('capture', owner)).filter(c => c.meetingId === run.id).sort((a, b) => a.startedAt - b.startedAt);
  const chunks = (await store.meetingRecords<AudioChunk>('audio_chunk', owner, run.id)).sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
  const { segments, sources } = interviewTranscript(run, chunks);
  const audioNotes = summarizeAudio(chunks), missingChunks = chunks.filter(c => c.status !== 'completed').map(c => ({ id: c.id, status: c.status }));
  const exchanges = groupExchanges(segments), metrics = exchanges.map((e, i) => exchangeMetrics(e, i, segments, chunks));
  const nonverbal = (await store.list<NonverbalRecord>('nonverbal_session', owner)).filter(r => r.meetingId === run.id).sort((a, b) => a.startMs - b.startMs || a.sessionId.localeCompare(b.sessionId));
  const combined = settings.includeVideoNotes ? audiovisualNotes(exchanges, segments, chunks, captures, nonverbal, settings.noteThresholds.videoMinDurationS) : [];
  const videoNotes = settings.includeVideoNotes ? buildVideoNotes(nonverbal, metrics, settings.noteThresholds, combined) : [];
  const notes = [...buildNotes(exchanges, segments, chunks, settings.noteThresholds), ...videoNotes, ...combined].sort((a, b) => a.t - b.t || a.id.localeCompare(b.id));
  // The prompt version is part of the hash: editing the harness marks existing reports stale so the next judgement uses the new prompt.
  const snapshotHash = hash(JSON.stringify({ rubric:'interview-rubric-v2', segments, audioNotes, missingChunks, notes, deliveryEvidence:practiceEvidence(segments, audioNotes, settings.includeVideoNotes ? nonverbal : []), promptVersion: settings.version }));
  const report = await store.get<JudgeReport>('judge_report', run.id, owner) || null;
  const history = (await store.list<JudgeHistoryEntry>('judge_history', owner)).filter(h => h.meetingId === run.id).sort((a, b) => b.startedAt - a.startedAt).map(({ output: _output, ...rest }) => { void _output; return rest; });
  const events = nonverbal.reduce((s, r) => s + r.events.length, 0);
  const omniNotes = await store.get<OmniNoteSet>('omni_notes', run.id, owner) || null, stt = sttStatus(settings);
  const finalFeedback = run.state === 'ended' ? finalState(run, {segments, audioNotes, nonverbal, notes, captures, chunks, report, reportStale: !!report && report.snapshotHash !== snapshotHash}, settings.includeVideoNotes,
    settings.judgeModel || aiConfig('judge').model, !!aiConfig('judge').key, await store.get<FinalFeedbackRecord>('final_feedback', run.id, owner)) : undefined;
  return { meetingId: run.id, captures, chunks, segments, exchanges, audioNotes, sources, metrics, notes, snapshotHash, finalFeedback,
    report, reportStale: !!report && report.snapshotHash !== snapshotHash, nonverbal, history,
    omniNotes, omniNotesCurrent: !!omniNotes && omniNotes.key === omniKey(settings, omniChunkIds(chunks)), audioStored: chunks.filter(c => c.audioStored).length,
    video: nonverbal.length
      ? { status: 'uploaded', description: `기기에서 분석한 비언어 감지 기록 ${nonverbal.length}건(이벤트 ${events}개, 이미지 없음)이 회의 시간축으로 변환되어 ${settings.includeVideoNotes ? '관찰 메모와 평가 입력에 포함됩니다.' : '저장만 되었습니다(관리자 설정에서 영상 메모 포함 꺼짐).'}`, sessions: nonverbal.length, events }
      : { status: 'not_connected', description: '영상은 기기 안에서만 분석합니다. 비언어 분석을 종료하면 감지 기록(이벤트 시각·종류만)을 이 회의에 반영할 수 있습니다.', sessions: 0, events: 0 },
    prompts: { version: settings.version, refineEnabled: settings.refineEnabled, includeVideoNotes: settings.includeVideoNotes, model: settings.judgeModel || aiConfig('judge').model,
      sttProvider: settings.sttProvider, audioNotesSource: settings.audioNotesSource, omniModel: settings.omniModel || aiConfig('omni').model, keepAnswerAudio: keepsAudio(settings),
      judgeContext: { basics: settings.judgeContextBasics, posting: settings.judgeContextPosting, items: settings.judgeContextItems, documents: settings.judgeContextDocuments, maxChars: settings.judgeContextMaxChars } },
    configured: { stt: stt.configured, judge: !!aiConfig('judge').key, omni: !!aiConfig('omni').key } };
}

export function analysisRouter(store: RecordStore, ai = new InterviewAI()) {
  const router = express.Router({ mergeParams: true }), localLocks = new Set<string>();
  const ownerOf = (res: Response) => String(res.locals.owner);
  const runOf = async (req: Request, res: Response) => {
    const run = await store.get<MeetingRun>('meeting', z.string().uuid().parse(req.params.id), ownerOf(res));
    if (!run) throw new TavusError('회의 기록을 찾을 수 없습니다.', 404);
    return run;
  };
  async function lock<T>(key: string, action: () => Promise<T>, leaseMs = 120_000): Promise<T> {
    const token = randomUUID(); let acquired = false;
    if (localLocks.has(key)) throw new TavusError('같은 분석 요청을 처리하고 있습니다.', 409);
    localLocks.add(key);
    try {
      if (store.acquireLock) { acquired = await store.acquireLock(key, token, Date.now() + leaseMs); if (!acquired) throw new TavusError('같은 분석 요청을 처리하고 있습니다.', 409); }
      return await action();
    } finally { if (acquired) await store.releaseLock?.(key, token); localLocks.delete(key); }
  }
  const captureOf = async (req: Request, res: Response, run: MeetingRun) => {
    const capture = await store.get<CaptureSession>('capture', z.string().uuid().parse(req.params.captureId), ownerOf(res));
    if (!capture || capture.meetingId !== run.id) throw new TavusError('수집 세션을 찾을 수 없습니다.', 404);
    return capture;
  };
  router.get('/', wrap(async (req, res) => res.json(await analysisSnapshot(store, ownerOf(res), await runOf(req, res)))));
  router.post('/captures', express.json({ limit: '2kb' }), wrap(async (req, res) => {
    const run = await runOf(req, res), owner = ownerOf(res);
    const input = z.object({ captureId: z.string().uuid(), consent: z.literal(true), clock: z.object({ id: z.string().uuid(), clientEpochMs: z.number().int().positive().safe() }).optional() }).parse(req.body);
    const result = await lock(`${owner}:capture:${run.id}`, async () => {
      const existing = await store.get<CaptureSession>('capture', input.captureId, owner);
      if (existing) { if (existing.meetingId !== run.id) throw new TavusError('이미 사용된 수집 ID입니다.', 409); return existing; }
      if (!['requested', 'joined'].includes(run.state)) throw new TavusError('면접관 참가 요청 후 음성 수집을 시작할 수 있습니다.', 409);
      if (!sttStatus(await loadPromptSettings(store)).configured) throw new TavusError('실시간 전사 API가 아직 연결되지 않았습니다.', 503);
      const captures = (await store.list<CaptureSession>('capture', owner)).filter(c => c.meetingId === run.id);
      if (captures.some(c => !c.stoppedAt)) throw new TavusError('기존 수집을 중지한 뒤 다시 시작해 주세요.', 409);
      if (captures.length >= 12) throw new TavusError('이 회의의 수집 재시작 한도에 도달했습니다.', 400);
      const startedAt = Date.now();
      const anchor = input.clock && captures.find(c => c.clock?.id === input.clock!.id);
      const clock = anchor?.clock ? { id: anchor.clock.id, clientEpochMs: anchor.clock.clientEpochMs + startedAt - anchor.startedAt } : input.clock;
      const capture: CaptureSession = { id: input.captureId, meetingId: run.id, startedAt, consentVersion: 'live-analysis-v1', clock };
      if (!await store.insertIfAbsent('capture', capture.id, owner, capture)) throw new TavusError('수집 ID를 다시 확인해 주세요.', 409);
      return capture;
    });
    res.status(201).json(result);
  }));
  router.post('/captures/:captureId/stop', express.json({ limit: '2kb' }), wrap(async (req, res) => {
    const run = await runOf(req, res), capture = await captureOf(req, res, run);
    capture.stoppedAt ||= Date.now(); await store.put('capture', capture.id, ownerOf(res), capture); res.json(capture);
  }));
  router.post('/captures/:captureId/audio', express.raw({ type: 'audio/wav', limit: '800kb' }), wrap(async (req, res) => {
    const run = await runOf(req, res), owner = ownerOf(res), capture = await captureOf(req, res, run);
    const input = z.object({ source: AudioSourceSchema, sequence: z.coerce.number().int().min(0).max(1800), offsetMs: z.coerce.number().int().min(0).max(3_600_000), retry: z.enum(['1']).optional() }).parse(req.query);
    if (!Buffer.isBuffer(req.body)) throw new TavusError('WAV 오디오를 보내 주세요.', 415);
    if (capture.stoppedAt && Date.now() - capture.stoppedAt > 120_000) throw new TavusError('종료된 수집의 업로드 허용 시간이 지났습니다.', 409);
    const settings = await loadPromptSettings(store), stt = sttStatus(settings);
    const measurements = measureWav(req.body), id = `${capture.id}:${input.source}:${input.sequence}`, audioHash = hash(req.body);
    const startMs = capture.startedAt - run.createdAt + input.offsetMs;
    if (startMs > Date.now() - run.createdAt + 10_000) throw new TavusError('오디오 시간축을 확인해 주세요.', 400);
    const chunk = await lock(`${owner}:audio:${id}`, async () => {
      const existing = await store.get<AudioChunk>('audio_chunk', id, owner);
      if (existing) {
        if (existing.audioHash !== audioHash || existing.startMs !== startMs) throw new TavusError('같은 오디오 ID에 다른 데이터가 전달되었습니다.', 409);
        if (existing.status === 'processing' && Date.now() - existing.createdAt < 45_000) return existing;
        if (existing.status === 'completed') return existing;
        if (!input.retry) throw new TavusError('전사되지 않은 오디오입니다. 명시적으로 재시도해 주세요.', 409);
      }
      const record: AudioChunk = { id, meetingId: run.id, captureId: capture.id, source: input.source, sequence: input.sequence,
        startMs, endMs: startMs + measurements.durationMs, audioHash, status: 'processing', text: '', measurements, createdAt: Date.now(), model: stt.model };
      await store.put('audio_chunk', id, owner, record);
      return { ...record, claimed: true };
    });
    if (!('claimed' in chunk)) return res.status(chunk.status === 'processing' ? 202 : 200).json(chunk);
    const { claimed: _claimed, ...record } = chunk;
    void _claimed;
    try {
      // Silence-only chunks still retain measurements; never send them to an ASR model to invent speech.
      if (measurements.voicedMs >= 160) {
        const previous = (await store.list<AudioChunk>('audio_chunk', owner)).filter(c => c.meetingId === run.id && c.source === input.source && c.status === 'completed' && c.startMs < startMs).sort((a, b) => a.startMs - b.startMs);
        const [transcript, acoustic] = await Promise.all([
          ai.transcribe(req.body, run.setup.language, previous.slice(-2).map(c => c.text).join(' '), { provider: settings.sttProvider, model: settings.sttCloudModel || undefined, prompt: settings.sttPrompt }),
          // Acoustic features are optional: a missing/failed worker leaves the chunk transcribed but "not measured".
          acousticUrl() && input.source === 'microphone' ? ai.analyze(req.body).catch(() => undefined) : Promise.resolve(undefined),
        ]);
        record.text = transcript.text; record.model = transcript.model;
        if (input.source === 'microphone' && transcript.words?.length) {
          record.words = transcript.words.filter(w => w.start < w.end && w.end * 1000 <= measurements.durationMs + 1);
        }
        if (transcript.emotion) record.asrEmotion = transcript.emotion;
        if (acoustic) record.acoustic = acoustic;
        // Answer audio is kept only for omni notes (admin setting); a read-only filesystem just leaves the chunk unstored.
        if (keepsAudio(settings) && input.source === 'microphone') { try { saveChunkAudio(run.id, id, req.body); record.audioStored = true; } catch { /* not stored */ } }
      }
      record.status = 'completed';
    } catch (error) { record.status = 'failed'; record.error = error instanceof TavusError ? error.message : '전사하지 못했습니다.'; }
    // A response arriving after deletion must not resurrect private records.
    if (await store.get('meeting', run.id, owner)) await store.put('audio_chunk', id, owner, record);
    res.status(record.status === 'failed' ? 502 : 200).json(record);
  }));
  /** The on-device nonverbal module's session JSON (events, quality, metrics; no images). Times are converted to the meeting axis here. */
  router.post('/nonverbal', express.json({ limit: '1mb' }), wrap(async (req, res) => {
    const run = await runOf(req, res), owner = ownerOf(res);
    const upload = NonverbalUploadSchema.parse(req.body);
    if (upload.meetingId !== run.id) throw new TavusError('다른 회의의 비언어 기록입니다.', 400);
    const anchor = upload.clock.id ? (await store.list<CaptureSession>('capture', owner))
      .find(c => c.meetingId === run.id && c.clock?.id === upload.clock.id) : undefined;
    const record = nonverbalRecord(upload, run.id, run.createdAt, Date.now(), anchor);
    if (record.startMs < -600_000 || record.startMs > 12 * 3_600_000) throw new TavusError('비언어 기록의 시간축이 이 회의와 맞지 않습니다.', 400);
    const existing = (await store.list<NonverbalRecord>('nonverbal_session', owner)).filter(r => r.meetingId === run.id);
    if (!existing.some(r => r.id === record.id) && existing.length >= 12) throw new TavusError('이 회의의 비언어 기록 한도에 도달했습니다.', 400);
    await store.put('nonverbal_session', record.id, owner, record);
    res.status(201).json(record);
  }));
  /** Omni (audio LLM) notes for the stored answer audio; cached by settings + chunk ids, `force` regenerates. */
  router.post('/omni-notes', express.json({ limit: '2kb' }), wrap(async (req, res) => {
    const run = await runOf(req, res), owner = ownerOf(res);
    const input = z.object({ consent: z.literal(true), force: z.boolean().optional() }).parse(req.body);
    const result = await lock(`${owner}:omni:${run.id}`, async () => {
      const settings = await loadPromptSettings(store), snapshot = await analysisSnapshot(store, owner, run, settings);
      if (!aiConfig('omni').key) throw new TavusError('클라우드 오디오 모델 키(OMNI_API_KEY 또는 JUDGE_API_KEY)가 설정되지 않았습니다.', 503);
      if (snapshot.captures.some(c => !c.stoppedAt)) throw new TavusError('음성 수집을 중지한 뒤 음성 LLM 메모를 만들어 주세요.', 409);
      if (!omniChunkIds(snapshot.chunks).length) throw new TavusError('저장된 답변 오디오가 없습니다. 관리자 설정에서 답변 오디오 보관(또는 음성 LLM 메모)을 켜고 다시 수집해 주세요.', 400);
      if (snapshot.omniNotes && snapshot.omniNotesCurrent && !input.force) return snapshot.omniNotes;
      const generated = await generateOmniNotes(run, snapshot, settings, ai);
      if (await store.get('meeting', run.id, owner)) await store.put('omni_notes', run.id, owner, generated);
      return generated;
    }, 600_000);
    res.json(result);
  }));
  router.get('/reports/:startedAt', wrap(async (req, res) => {
    const run = await runOf(req, res), startedAt = z.coerce.number().int().positive().parse(req.params.startedAt);
    const entry = await store.get<JudgeHistoryEntry>('judge_history', `${run.id}:${startedAt}`, ownerOf(res));
    if (!entry) throw new TavusError('이전 평가를 찾을 수 없습니다.', 404);
    res.json(entry);
  }));
  router.post('/final-feedback', express.json({limit:'2kb'}), wrap(async (req,res) => {
    const run = await runOf(req,res), owner = ownerOf(res);
    if (run.state !== 'ended') throw new TavusError('면접이 끝난 뒤 피드백을 받을 수 있습니다.',409);
    const input = z.object({ consent:z.literal(true), key:z.string().regex(/^[a-f0-9]{64}$/), retry:z.boolean().optional() }).parse(req.body);
    const result = await lock(`${owner}:final:${run.id}`, async () => {
      const settings=await loadPromptSettings(store), snapshot=await analysisSnapshot(store,owner,run,settings);
      const final=snapshot.finalFeedback!;
      if (input.key!==final.key) throw new TavusError('기록이 바뀌었습니다. 새 피드백을 확인해 주세요.',409);
      if (final.status==='completed' || final.status==='running') return final;
      if (final.status!=='ready' && !(final.status==='failed' && input.retry)) throw new TavusError('아직 피드백을 생성할 수 없습니다.',409);
      const model=settings.judgeModel || aiConfig('judge').model;
      const record: FinalFeedbackRecord={meetingId:run.id,key:final.key,status:'running',startedAt:Date.now(),model};
      await store.put('final_feedback',run.id,owner,record);
      try {
        record.paragraph=await ai.finalParagraph(FINAL_INSTRUCTIONS,finalInput(run,snapshot,settings.includeVideoNotes),model);
        record.status='completed';
      } catch { record.status='failed'; }
      record.completedAt=Date.now();
      if(await store.get('meeting',run.id,owner)) await store.put('final_feedback',run.id,owner,record);
      return {key:record.key,status:record.status,paragraph:record.paragraph};
    },90000);
    res.json(result);
  }));
  router.post('/judge', express.json({ limit: '2kb' }), wrap(async (req, res) => {
    const run = await runOf(req, res), owner = ownerOf(res);
    const input = z.object({ consent: z.literal(true), background: z.boolean().optional(), snapshotHash: z.string().regex(/^[a-f0-9]{64}$/) }).parse(req.body);
    const report = await lock(`${owner}:judge:${run.id}`, async () => {
      const settings = await loadPromptSettings(store), snapshot = await analysisSnapshot(store, owner, run, settings);
      if (input.snapshotHash !== snapshot.snapshotHash) throw new TavusError('전사나 평가 설정이 갱신되었습니다. 최신 기록을 확인한 뒤 평가해 주세요.', 409);
      if (snapshot.captures.some(c => !c.stoppedAt)) throw new TavusError('음성 수집을 중지하고 남은 전사를 저장한 뒤 평가해 주세요.', 409);
      if (snapshot.chunks.some(c => c.status === 'processing' && Date.now() - c.createdAt < 45_000)) throw new TavusError('마지막 음성 전사가 처리 중입니다.', 409);
      if (!snapshot.segments.some(s => s.role === 'candidate')) throw new TavusError('평가할 지원자 발화가 없습니다.', 400);
      if (snapshot.report?.status === 'completed' && !snapshot.reportStale) return snapshot.report;
      if (snapshot.report?.status === 'running' && Date.now() - snapshot.report.startedAt < 590_000) throw new TavusError('평가를 처리하고 있습니다. 잠시 후 확인해 주세요.', 409);
      if (!aiConfig('judge').key) throw new TavusError('LLM 평가 API가 아직 연결되지 않았습니다.', 503);
      // Omni notes (audio LLM) replace or join the rule-based audio notes according to the admin setting; video notes stay as they are.
      let notes: ObservationNote[] = snapshot.notes, omni: OmniNoteSet | null = null;
      if (settings.audioNotesSource !== 'rules') {
        if (snapshot.omniNotes && snapshot.omniNotesCurrent) omni = snapshot.omniNotes;
        else if (omniChunkIds(snapshot.chunks).length && aiConfig('omni').key) {
          omni = await generateOmniNotes(run, snapshot, settings, ai);
          if (await store.get('meeting', run.id, owner)) await store.put('omni_notes', run.id, owner, omni);
        }
        const video = notes.filter(n => n.channel === 'video' || n.channel === 'audiovisual'), rules = notes.filter(n => !n.channel || n.channel === 'audio');
        notes = [...(settings.audioNotesSource === 'both' ? rules : []), ...(omni?.notes || []), ...video].sort((a, b) => a.t - b.t || a.id.localeCompare(b.id));
      }
      const videoNotes = notes.filter(n => n.channel === 'video').length, omniNotes = notes.filter(n => n.channel === 'omni').length, audioNotes = notes.filter(n => !n.channel || n.channel === 'audio').length;
      const limitations = [
        'Live times are threshold-trimmed capture intervals in milliseconds relative to meeting creation, not word timestamps.',
        snapshot.sources.candidate === 'live' ? 'Candidate segments come from the candidate microphone (headset recommended); avatar audio leaking into the microphone can contaminate candidate text.' : 'Candidate text is the Tavus transcript: precise audio timing and acoustic notes are unavailable.',
        snapshot.sources.interviewer === 'tavus' ? 'Interviewer questions are the Tavus transcript aligned by provider timestamps (seconds relative to meeting creation); when timestamps are missing, questions are appended without timing and answers may be unmatched.' : snapshot.sources.interviewer === 'live' ? 'Interviewer segments come from captured meeting-tab audio.' : 'No interviewer transcript yet; candidate answers were split at pauses of 2.5 s or more and have no recorded question.',
        `${snapshot.chunks.filter(c => c.status !== 'completed').length} audio chunks are missing/failed.`,
        audioNotes ? `${audioNotes} delivery notes were written by fixed rules from acoustic measurements; cite them, do not invent others.` : settings.audioNotesSource === 'omni' ? 'Rule-based audio notes were switched off by the admin setting.' : 'No audio delivery notes: acoustic measurement was unavailable or nothing exceeded the reference ranges.',
        omniNotes ? `${omniNotes} notes with channel "omni" ([음성 LLM]) are impressions of the audio model ${omni?.model} that listened to each answer's audio (cut at ${settings.omniMaxAnswerSeconds} s); they are not measurements and may be wrong, so quote them as the audio model's observation.` : settings.audioNotesSource !== 'rules' ? `Omni audio notes were requested but none exist (${omni?.errors.length ? omni.errors.join(' / ').slice(0, 300) : 'no stored answer audio or no cloud audio key'}).` : '',
        (videoNotes || notes.some(n => n.channel === 'audiovisual')) ? `${videoNotes} video notes come from the candidate's on-device rule-based nonverbal module (gaze, face framing, hand-face contact, head tilt, posture; rubric ${snapshot.nonverbal.map(r => r.rubricVersion).filter((v, i, a) => a.indexOf(v) === i).join('/')}, thresholds not yet validated). They describe detected behaviour only, never emotion or honesty.` : 'No video notes: no on-device nonverbal session was uploaded or it produced no events. Do not comment on video.',
        notes.some(n=>n.channel==='audiovisual') ? 'Audiovisual observations link measured overlapping intervals of the same candidate answer. Read the continuation before suggesting changes. A filler, pause and glance may be a natural moment to formulate a response. Never infer thoughts or attention, lower a score, or list this same scene twice.' : '',
        snapshot.notes.length ? '' : 'There are no notes at all, so priorities must be empty.',
      ].filter(Boolean);
      const previous = snapshot.report;
      if (previous && previous.status !== 'running') {
        // Keep earlier reports (bounded) so prompt iterations on the same meeting can be compared.
        const entry: JudgeHistoryEntry = { id: `${run.id}:${previous.startedAt}`, meetingId: run.id, startedAt: previous.startedAt, completedAt: previous.completedAt, model: previous.model, promptVersion: previous.promptVersion, refined: previous.refined, status: previous.status, summary: previous.output?.summary.slice(0, 400) || '', output: previous.output, error: previous.error };
        await store.put('judge_history', entry.id, owner, entry);
        const all = (await store.list<JudgeHistoryEntry>('judge_history', owner)).filter(h => h.meetingId === run.id).sort((a, b) => b.startedAt - a.startedAt);
        for (const old of all.slice(HISTORY_LIMIT)) await store.delete('judge_history', old.id, owner);
      }
      const model = settings.judgeModel || aiConfig('judge').model;
      // The candidate's own preparation (setup + uploaded documents) goes to the judge according to the admin setting; it is recorded with the report.
      const documents = settings.judgeContextItems || settings.judgeContextDocuments ? (await store.list<InterviewDocument>('document', owner)).filter(d => run.setup.documentIds.includes(d.id)) : [];
      const context = buildJudgeContext(run.setup, documents, settings);
      if (context.documents?.length) limitations.push(`Document excerpts are cut at ${settings.judgeContextMaxChars} characters in total${context.documents.some(d => d.truncated) ? ' (some were truncated)' : ''}.`);
      const result: JudgeReport = { meetingId: run.id, status: 'running', snapshotHash: snapshot.snapshotHash, model, rubricVersion: 'interview-rubric-v2', startedAt: Date.now(), promptVersion: settings.version, input: { segments: snapshot.segments, audioNotes: snapshot.audioNotes, limitations, notes, metrics: snapshot.metrics, context } };
      await store.put('judge_report', run.id, owner, result);
      if (input.background) res.status(202).json({ status: 'running', startedAt: result.startedAt });
      try {
        const judged = await ai.judge(run.setup, snapshot.segments, snapshot.audioNotes, limitations, notes, snapshot.metrics,
          { video: settings.includeVideoNotes ? snapshot.nonverbal : [], instructions: settings.judgeInstructions, model: settings.judgeModel || undefined, refine: settings.refineEnabled ? { instructions: settings.refineInstructions } : undefined, context });
        result.output = judged.output; result.status = 'completed'; if (judged.usage) result.usage = judged.usage; if (judged.repairs?.length) result.repairs = judged.repairs;
        if (judged.draft) { result.draft = judged.draft; result.refined = !judged.refineError; }
        if (judged.refineError) result.refineError = judged.refineError;
      } catch (error) {
        result.status = 'failed'; result.error = error instanceof TavusError ? error.message : '평가를 완료하지 못했습니다.';
        if (error instanceof JudgeValidationError) { result.validationError = error.rule; const raw = JSON.stringify(error.value ?? null); result.invalidOutput = raw.length > 60_000 ? raw.slice(0, 60_000) : error.value; }
      }
      result.completedAt = Date.now();
      if (await store.get('meeting', run.id, owner)) await store.put('judge_report', run.id, owner, result);
      return result;
    }, 600_000);
    if (!res.headersSent) res.status(report.status === 'failed' ? 502 : 200).json(report);
  }));
  return router;
}

export async function deleteMeetingAnalysis(store: RecordStore, owner: string, meetingId: string) {
  for (const kind of ANALYSIS_KINDS) for (const row of await store.list<{ id?: string; meetingId: string }>(kind, owner)) {
    if (row.meetingId === meetingId) await store.delete(kind, row.id || meetingId, owner);
  }
  try { deleteMeetingAudio(meetingId); } catch { /* no filesystem (hosted) */ }
}
