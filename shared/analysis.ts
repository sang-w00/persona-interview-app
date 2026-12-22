import { z } from 'zod';
import { RULES } from '../nonverbal/src/config/rubric.config';
import { detailLabel } from '../nonverbal/src/react/labels';

export const AudioSourceSchema = z.enum(['microphone', 'meeting_audio']);
export type AudioSource = z.infer<typeof AudioSourceSchema>;
/** Default: only the candidate's microphone; interviewer questions come from the Tavus transcript. Tab audio is optional. */
export type CaptureMode = 'microphone' | 'microphone_and_tab';
/** A candidate pause at least this long starts a new provisional answer group when no interviewer segment is between. */
export const ANSWER_GAP_MS = 2500;

const HANGUL = /[가-힣]/g;
export function countSyllables(text: string): number { return (text.match(HANGUL) || []).length; }
// Korean fillers: vocalic ones count always; conditional words only in a filler position (before a comma/ellipsis/period or repeated).
const FILLER_A = /(^|[\s,.!?…])(음+|어+|으음|흠|uh+|um+|hmm)(?=$|[\s,.!?…])/gi;
const FILLER_B = /(^|[\s,.!?…])(그|저|이제|약간|뭐|좀|막|그니까|그러니까|저기|그게)(?=\s*[,.…]|\s+\2(?=$|[\s,.!?…]))/g;
export function countFillers(text: string): { high: number; low: number } {
  return { high: (text.match(FILLER_A) || []).length, low: (text.match(FILLER_B) || []).length };
}
export interface AnalysisCapabilities {
  version: 'live-analysis-v1';
  tavus: { configured: boolean };
  stt: { configured: boolean; model: string };
  judge: { configured: boolean; model: string };
  /** Camera analysis is the on-device nonverbal module (MediaPipe rules in the browser); only its event records reach the server. */
  video: { mode: 'on_device_nonverbal'; modelConnected: true };
}
export interface AudioMeasurements {
  durationMs: number; voicedMs: number; rmsDbfs: number; clippingFraction: number;
  longestSilenceMs: number; leadingSilenceMs: number; trailingSilenceMs: number;
}
export interface CaptureSession {
  id: string; meetingId: string; startedAt: number; stoppedAt?: number;
  consentVersion: 'live-analysis-v1';
  /** Same-page browser time corresponding to startedAt on the server. */
  clock?: { id: string; clientEpochMs: number };
}
export interface AudioChunk {
  id: string; meetingId: string; captureId: string; source: AudioSource; sequence: number;
  startMs: number; endMs: number; audioHash: string;
  status: 'processing' | 'completed' | 'failed'; text: string; measurements: AudioMeasurements;
  createdAt: number; error?: string; model: string;
  acoustic?: AcousticFeatures;
  /** ASR word estimates relative to the original WAV, when provided. */
  words?: { word: string; start: number; end: number; probability?: number }[];
  /** The WAV was kept on the server (settings.keepAnswerAudio) for omni notes. */
  audioStored?: boolean;
  /** Emotion tag returned by a cloud ASR model's audio annotation (informational, never a judge input). */
  asrEmotion?: string;
}
export interface AnalysisSegment {
  id: string; role: 'interviewer' | 'candidate'; text: string;
  startMs: number | null; endMs: number | null; source: 'live' | 'tavus';
  audio?: AudioMeasurements;
}
export interface SegmentSources { candidate: 'live' | 'tavus' | 'none'; interviewer: 'live' | 'tavus' | 'none' }
export interface QuestionExchange {
  id: string; questionIds: string[]; answerIds: string[];
}
export function groupExchanges(segments: AnalysisSegment[], gapMs = ANSWER_GAP_MS): QuestionExchange[] {
  const result: QuestionExchange[] = [];
  let lastAnswerEnd: number | null = null;
  // Once timed interviewer turns exist (Tavus transcript), questions alone delimit answers: a long thinking pause inside an
  // answer must not cut it in two. The pause rule is only the stand-in while no timed question has arrived yet.
  const timedQuestions = segments.some(s => s.role === 'interviewer' && s.startMs !== null);
  for (const segment of segments) {
    let item = result.at(-1);
    // A new group starts at an interviewer turn after answers, or (microphone-only capture, no interviewer segment yet)
    // when the candidate paused at least gapMs: that silence is usually the interviewer asking the next question.
    const pause = !timedQuestions && segment.role === 'candidate' && !!item?.answerIds.length && lastAnswerEnd !== null && segment.startMs !== null && segment.startMs - lastAnswerEnd >= gapMs;
    if (!item || (segment.role === 'interviewer' && item.answerIds.length) || pause) {
      item = { id: `q-${segment.id}`, questionIds: [], answerIds: [] }; result.push(item);
    }
    item[segment.role === 'interviewer' ? 'questionIds' : 'answerIds'].push(segment.id);
    if (segment.role === 'candidate') lastAnswerEnd = segment.endMs ?? lastAnswerEnd;
  }
  return result;
}

/** Acoustic features returned by analysis-worker `/v1/audio/analyze` for one chunk (times in seconds from chunk start). */
export interface AcousticFeatures {
  durationS: number; speechS: number; speechSegments: { t: number; end: number }[];
  pauses: { t: number; dur: number }[]; longestPauseS: number;
  loudness: { meanDbfs: number | null; stdDb: number | null; finalDropDb: number | null };
  pitch: { medianHz: number | null; semitoneRangeP20P80: number | null; semitoneStd: number | null; voicedS: number; finalContours: { rise: number; fall: number; flat: number } };
  rate: { nucleiPerS: number | null; nuclei: number };
  fillerCandidates: { t: number; dur: number }[];
  voice: { jitterLocal: number | null; shimmerLocal: number | null; hnrDb: number | null };
  warnings: string[];
}
/** Per answer-group aggregates (one provisional question/answer exchange). Null = not measurable from the available chunks. */
export interface ExchangeMetrics {
  exchangeId: string; index: number; startMs: number | null; endMs: number | null; answerSecs: number; speechSecs: number; chunks: number; acousticChunks: number;
  syllables: number; syllablesPerSpeechSecond: number | null; nucleiPerS: number | null;
  fillers: number; fillersLowConfidence: number; fillerCandidates: number; fillersPerMinute: number | null;
  pausesOver1s: number; pausesOver3s: number; longestPauseS: number; responseLatencyS: number | null;
  pitchMedianHz: number | null; pitchRangeSemitones: number | null; finalContours: { rise: number; fall: number; flat: number };
  loudnessMeanDbfs: number | null; loudnessFinalDropDb: number | null; jitter: number | null; shimmer: number | null;
}
export type NotePattern = 'fast_rate' | 'slow_rate' | 'filler_cluster' | 'long_pauses' | 'monotone' | 'falling_ends' | 'loud_drop' | 'shaky' | 'slow_start';
/** Video rule ids of the on-device nonverbal module (nonverbal/src/config/rubric.config.ts) plus one per-session summary note. */
export type VideoPattern = 'gaze_away' | 'face_out_of_frame' | 'hand_face_contact' | 'head_tilt' | 'body_lean_lateral' | 'slouch_or_too_close' | 'video_summary';
/**
 * A timestamped observation the judge may cite. `channel` audio (default) and video are written from numbers by fixed templates;
 * `omni` notes are impressions of an audio language model that listened to the answer (pattern 'omni').
 */
export interface ObservationNote { id: string; exchangeId: string; index: number; t: number; endMs: number | null; pattern: NotePattern | VideoPattern | 'omni' | 'gaze_filler' | 'gaze_pause'; answerId?: string; videoSessionId?: string; text: string; values: Record<string, number>; channel?: 'audio' | 'video' | 'omni' | 'audiovisual' }

const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const wmean = (pairs: [number, number][]) => { const w = pairs.reduce((s, [, x]) => s + x, 0); return w > 0 ? pairs.reduce((s, [v, x]) => s + v * x, 0) / w : null; };
const round = (v: number | null, d = 2) => v === null ? null : Math.round(v * 10 ** d) / 10 ** d;

export function exchangeMetrics(exchange: QuestionExchange, index: number, segments: AnalysisSegment[], chunks: AudioChunk[]): ExchangeMetrics {
  const byId = new Map(segments.map(s => [s.id, s])), chunkById = new Map(chunks.map(c => [c.id, c]));
  const answers = exchange.answerIds.map(id => byId.get(id)).filter((s): s is AnalysisSegment => !!s);
  const rows = exchange.answerIds.map(id => chunkById.get(id)).filter((c): c is AudioChunk => !!c).sort((a, b) => a.startMs - b.startMs);
  const timed = answers.filter(s => s.startMs !== null && s.endMs !== null);
  const startMs = timed.length ? Math.min(...timed.map(s => s.startMs!)) : null, endMs = timed.length ? Math.max(...timed.map(s => s.endMs!)) : null;
  const answerSecs = startMs !== null && endMs !== null ? Math.max(0, endMs - startMs) / 1000 : rows.reduce((s, c) => s + c.measurements.durationMs, 0) / 1000;
  const speechSecs = rows.reduce((s, c) => s + (c.acoustic ? c.acoustic.speechS : c.measurements.voicedMs / 1000), 0);
  const text = answers.map(s => s.text).join(' '), syllables = countSyllables(text), fillers = countFillers(text);
  const acoustic = rows.map(c => c.acoustic).filter((a): a is AcousticFeatures => !!a);
  let over1 = 0, over3 = 0, longest = 0;
  for (const a of acoustic) for (const p of a.pauses) { if (p.dur >= 1) over1++; if (p.dur >= 3) over3++; longest = Math.max(longest, p.dur); }
  for (let i = 1; i < rows.length; i++) {
    // A pause that straddles a chunk boundary is the previous chunk's trailing silence + the gap + the next chunk's leading silence
    // (the browser cuts a chunk ~650 ms into a pause, so the rest of the pause lands at the start of the next chunk). Never across captures.
    const gap = ((rows[i].startMs + rows[i].measurements.leadingSilenceMs) - (rows[i - 1].endMs - rows[i - 1].measurements.trailingSilenceMs)) / 1000;
    if (rows[i].captureId === rows[i - 1].captureId && gap >= 1) { over1++; if (gap >= 3) over3++; longest = Math.max(longest, gap); }
  }
  const questions = exchange.questionIds.map(id => byId.get(id)).filter((s): s is AnalysisSegment => !!s && s.endMs !== null);
  const questionEnd = questions.length ? Math.max(...questions.map(s => s.endMs!)) : null;
  const contours = acoustic.reduce((s, a) => ({ rise: s.rise + a.pitch.finalContours.rise, fall: s.fall + a.pitch.finalContours.fall, flat: s.flat + a.pitch.finalContours.flat }), { rise: 0, fall: 0, flat: 0 });
  const voiced = (a: AcousticFeatures) => a.pitch.voicedS;
  return {
    exchangeId: exchange.id, index, startMs, endMs, answerSecs: round(answerSecs, 1)!, speechSecs: round(speechSecs, 1)!, chunks: rows.length, acousticChunks: acoustic.length,
    syllables, syllablesPerSpeechSecond: speechSecs > 0 ? round(syllables / speechSecs) : null,
    nucleiPerS: round(wmean(acoustic.filter(a => a.rate.nucleiPerS !== null).map(a => [a.rate.nucleiPerS!, a.speechS]))),
    fillers: fillers.high, fillersLowConfidence: fillers.low, fillerCandidates: acoustic.reduce((s, a) => s + a.fillerCandidates.length, 0),
    fillersPerMinute: answerSecs >= 5 ? round(fillers.high / (answerSecs / 60), 1) : null,
    pausesOver1s: over1, pausesOver3s: over3, longestPauseS: round(longest, 1)!,
    responseLatencyS: questionEnd !== null && startMs !== null ? round(Math.max(0, startMs - questionEnd) / 1000, 1) : null,
    pitchMedianHz: round(wmean(acoustic.filter(a => a.pitch.medianHz !== null).map(a => [a.pitch.medianHz!, voiced(a)])), 1),
    pitchRangeSemitones: round(wmean(acoustic.filter(a => a.pitch.semitoneRangeP20P80 !== null).map(a => [a.pitch.semitoneRangeP20P80!, voiced(a)]))),
    finalContours: contours,
    loudnessMeanDbfs: round(wmean(acoustic.filter(a => a.loudness.meanDbfs !== null).map(a => [a.loudness.meanDbfs!, a.speechS])), 1),
    loudnessFinalDropDb: round(mean(acoustic.filter(a => a.loudness.finalDropDb !== null && a.speechS >= 1).map(a => a.loudness.finalDropDb!)), 1),
    jitter: round(mean(acoustic.filter(a => a.voice.jitterLocal !== null).map(a => a.voice.jitterLocal!)), 4),
    shimmer: round(mean(acoustic.filter(a => a.voice.shimmerLocal !== null).map(a => a.voice.shimmerLocal!)), 4),
  };
}

export interface NoteThresholds {
  fastRate: number; slowRate: number; fillersPerAnswer: number; fillersPerMinute: number; pausesOver1s: number; monotoneSemitones: number;
  fallingEndsMin: number; loudDropDb: number; jitter: number; shimmer: number; slowStartS: number;
  /** Video events shorter than this (seconds) are not written as notes; 0 keeps every confirmed event. */
  videoMinDurationS: number;
}
/** Reference ranges are first guesses from reading/conversation norms (survey §2.5); recalibrate with your own recordings (editable in the admin page). */
// jitter/shimmer: Praat local values on 4 s chunks of connected speech run far above sustained-vowel norms. Synthetic Korean speech
// (very steady) measured jitter 0.027–0.037 and shimmer 0.077–0.099 (experiments/, 2026-11-17), so 0.02/0.1 flagged every answer.
export const NOTE_THRESHOLDS: NoteThresholds = { fastRate: 6.5, slowRate: 3.5, fillersPerAnswer: 4, fillersPerMinute: 6, pausesOver1s: 2, monotoneSemitones: 3, fallingEndsMin: 3, loudDropDb: -6, jitter: 0.045, shimmer: 0.13, slowStartS: 3, videoMinDurationS: 0 };
const finite = z.number().finite();
export const NoteThresholdsSchema = z.object({
  fastRate: finite.min(0), slowRate: finite.min(0), fillersPerAnswer: finite.min(0), fillersPerMinute: finite.min(0), pausesOver1s: finite.min(0), monotoneSemitones: finite.min(0),
  fallingEndsMin: finite.min(0), loudDropDb: finite.max(0), jitter: finite.min(0), shimmer: finite.min(0), slowStartS: finite.min(0), videoMinDurationS: finite.min(0),
});
/** Labels for the admin page: what each threshold switches on. */
export const NOTE_THRESHOLD_INFO: Record<keyof NoteThresholds, { label: string; unit: string; hint: string }> = {
  fastRate: { label: '빠른 말속도', unit: '음절/초 이상', hint: '발화 시간 기준 음절 속도가 이 값 이상이면 fast_rate 메모' },
  slowRate: { label: '느린 말속도', unit: '음절/초 이하', hint: '이 값 이하이면 slow_rate 메모' },
  fillersPerAnswer: { label: '간투어 횟수', unit: '회/답변 이상', hint: '음·어 등 확실한 간투어가 한 답변에서 이 횟수 이상' },
  fillersPerMinute: { label: '간투어 빈도', unit: '회/분 이상', hint: '분당 간투어가 이 값 이상 (5초 이상 답변만)' },
  pausesOver1s: { label: '1초 이상 쉼', unit: '회 이상', hint: '1초 이상 쉼이 이 횟수 이상이거나 3초 이상 쉼이 1회 이상' },
  monotoneSemitones: { label: '단조로운 음높이', unit: '반음 미만', hint: '음높이 P20~P80 폭이 이 값 미만이면 monotone 메모' },
  fallingEndsMin: { label: '문장 끝 하강', unit: '회 이상', hint: '하강 종결이 이 횟수 이상이고 전체 종결의 70% 이상' },
  loudDropDb: { label: '말끝 음량 하락', unit: 'dB 이하', hint: '문장 끝 음량 하락이 이 값 이하 (음수)' },
  jitter: { label: 'jitter', unit: '이상', hint: '목소리 떨림 지표 (local jitter)' },
  shimmer: { label: 'shimmer', unit: '이상', hint: '목소리 떨림 지표 (local shimmer)' },
  slowStartS: { label: '답변 시작 지연', unit: '초 이상', hint: '질문 끝에서 답변 시작까지의 시간' },
  videoMinDurationS: { label: '영상 메모 최소 지속', unit: '초 이상', hint: '비언어(영상) 이벤트가 이보다 짧으면 메모에서 제외 (0 = 전부)' },
};

const clock = (ms: number | null) => ms === null ? '?' : `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/** Fixed Korean templates: numbers and timestamps only, no interpretation. */
export function buildNotes(exchanges: QuestionExchange[], segments: AnalysisSegment[], chunks: AudioChunk[], thresholds: NoteThresholds = NOTE_THRESHOLDS): ObservationNote[] {
  const notes: ObservationNote[] = [];
  exchanges.forEach((exchange, index) => {
    const m = exchangeMetrics(exchange, index, segments, chunks);
    if (!m.chunks || m.startMs === null) return;
    const head = `답변 ${index + 1} (${clock(m.startMs)}~${clock(m.endMs)})`;
    const add = (pattern: NotePattern, text: string, values: Record<string, number>) => notes.push({ id: `${exchange.id}:${pattern}`, exchangeId: exchange.id, index, t: m.startMs!, endMs: m.endMs, pattern, text: `${head}: ${text}`, values });
    const T = thresholds;
    if (m.syllablesPerSpeechSecond !== null && m.speechSecs >= 5) {
      if (m.syllablesPerSpeechSecond >= T.fastRate) add('fast_rate', `말속도 ${m.syllablesPerSpeechSecond}음절/초로 빠름 (발화 시간 기준, 참고 4.5~6.5)`, { syllablesPerSpeechSecond: m.syllablesPerSpeechSecond });
      else if (m.syllablesPerSpeechSecond <= T.slowRate) add('slow_rate', `말속도 ${m.syllablesPerSpeechSecond}음절/초로 느림 (참고 4.5~6.5)`, { syllablesPerSpeechSecond: m.syllablesPerSpeechSecond });
    }
    if (m.fillers >= T.fillersPerAnswer || (m.fillersPerMinute !== null && m.fillersPerMinute >= T.fillersPerMinute)) add('filler_cluster', `간투어 ${m.fillers}회(음·어)${m.fillersLowConfidence ? ` + 추정 ${m.fillersLowConfidence}회(그·이제 등)` : ''}${m.fillersPerMinute !== null ? `, 분당 ${m.fillersPerMinute}회` : ''}`, { fillers: m.fillers, fillersLowConfidence: m.fillersLowConfidence, fillersPerMinute: m.fillersPerMinute ?? 0 });
    if (m.pausesOver1s >= T.pausesOver1s || m.pausesOver3s >= 1) add('long_pauses', `1초 이상 쉼 ${m.pausesOver1s}회, 가장 긴 쉼 ${m.longestPauseS}초`, { pausesOver1s: m.pausesOver1s, pausesOver3s: m.pausesOver3s, longestPauseS: m.longestPauseS });
    if (m.pitchRangeSemitones !== null && m.pitchRangeSemitones < T.monotoneSemitones && m.speechSecs >= 5) add('monotone', `음높이 변동폭 ${m.pitchRangeSemitones}반음으로 단조로움 (참고 4반음 이상)`, { pitchRangeSemitones: m.pitchRangeSemitones });
    const ends = m.finalContours.rise + m.finalContours.fall + m.finalContours.flat;
    if (m.finalContours.fall >= T.fallingEndsMin && m.finalContours.fall >= 0.7 * ends) add('falling_ends', `문장 끝 하강 ${m.finalContours.fall}회 (상승 ${m.finalContours.rise}회)`, { fall: m.finalContours.fall, rise: m.finalContours.rise });
    if (m.loudnessFinalDropDb !== null && m.loudnessFinalDropDb <= T.loudDropDb && m.acousticChunks >= 2) add('loud_drop', `문장 끝 음량 ${m.loudnessFinalDropDb}dB 하락 (말끝 흐림)`, { loudnessFinalDropDb: m.loudnessFinalDropDb });
    if (m.speechSecs >= 5 && ((m.jitter !== null && m.jitter >= T.jitter) || (m.shimmer !== null && m.shimmer >= T.shimmer))) add('shaky', `목소리 흔들림 지표 상승 (jitter ${m.jitter ?? '-'}, shimmer ${m.shimmer ?? '-'})`, { jitter: m.jitter ?? 0, shimmer: m.shimmer ?? 0 });
    if (m.responseLatencyS !== null && m.responseLatencyS >= T.slowStartS) add('slow_start', `질문 뒤 ${m.responseLatencyS}초 만에 답변 시작`, { responseLatencyS: m.responseLatencyS });
  });
  return notes;
}

/** One confirmed event of the on-device video module, with times converted to ms relative to meeting creation. No image data. */
export interface VideoEvent { id: string; ruleId: string; label: string; detail: string; startMs: number; endMs: number; severity: 'caution' | 'improve'; measures: Record<string, number>; knownRatio: number | null }
/** A nonverbal (video) session uploaded by the candidate's browser after the analysis stopped. Stored per meeting, never with captures. */
export interface NonverbalRecord {
  id: string; meetingId: string; sessionId: string; rubricVersion: string; status: 'running' | 'succeeded' | 'failed' | 'unavailable'; error?: string;
  startMs: number; endMs: number | null;
  quality: { frames: number; meanFps: number; faceDetectedRatio: number; poseDetectedRatio: number; missingSpans: number; droppedEvents: number };
  metrics: { screenGazeRatio: number | null; smileRatio: number | null; blinkPerMin: number | null };
  clockId?: string;
  gazeSpans?: { startMs: number; endMs: number }[];
  events: VideoEvent[]; uploadedAt: number;
}
/** Accepts the module's `NonverbalSession` JSON (epoch ms). Unknown fields such as captureIds are dropped. */
export const NonverbalUploadSchema = z.object({
  schemaVersion: z.literal(1), sessionId: z.string().min(1).max(80), meetingId: z.string().max(80), rubricVersion: z.string().max(40),
  status: z.enum(['running', 'succeeded', 'failed', 'unavailable']), error: z.string().max(500).optional(),
  gazeSpans: z.array(z.object({ startMs: finite, endMs: finite })).max(1200).optional(),
  clock: z.object({ unit: z.literal('epoch-ms'), id: z.string().uuid().optional(), startedAt: finite, endedAt: finite.optional() }),
  quality: z.object({ frames: z.number().int().min(0), meanFps: finite, lowFps: z.boolean().optional(), faceDetectedRatio: finite.min(0).max(1), poseDetectedRatio: finite.min(0).max(1), missingSpans: z.array(z.object({ startMs: finite, endMs: finite })).max(2000), droppedEvents: z.number().int().min(0) }),
  metrics: z.object({ screenGazeRatio: finite.nullable(), smileRatio: finite.nullable(), blinkPerMin: finite.nullable() }),
  events: z.array(z.object({
    id: z.string().min(1).max(80), ruleId: z.string().min(1).max(40), subtype: z.string().max(40).optional(), direction: z.string().max(20).optional(),
    startMs: finite, endMs: finite, severity: z.enum(['caution', 'improve']), measures: z.record(z.string().max(40), finite).optional(), knownRatio: finite.optional(),
  })).max(500),
});
export type NonverbalUpload = z.infer<typeof NonverbalUploadSchema>;
export const videoRuleLabel = (ruleId: string) => RULES[ruleId as keyof typeof RULES]?.label ?? ruleId;

/** Converts an uploaded session to meeting-relative time. `meetingCreatedAt` is the server's epoch ms of meeting creation (same axis as audio chunks). */
export function nonverbalRecord(upload: NonverbalUpload, meetingId: string, meetingCreatedAt: number, now = Date.now(), anchor?: CaptureSession): NonverbalRecord {
  const clock = anchor?.clock && anchor.clock.id === upload.clock.id ? anchor.clock : undefined;
  const correction = clock && anchor ? anchor.startedAt - clock.clientEpochMs : 0;
  const rel = (epochMs: number) => Math.round(epochMs + correction - meetingCreatedAt);
  return {
    id: `${meetingId}:${upload.sessionId}`, meetingId, sessionId: upload.sessionId, rubricVersion: upload.rubricVersion, status: upload.status, ...(upload.error ? { error: upload.error } : {}),
    startMs: rel(upload.clock.startedAt), endMs: upload.clock.endedAt === undefined ? null : rel(upload.clock.endedAt),
    quality: { frames: upload.quality.frames, meanFps: upload.quality.meanFps, faceDetectedRatio: upload.quality.faceDetectedRatio, poseDetectedRatio: upload.quality.poseDetectedRatio, missingSpans: upload.quality.missingSpans.length, droppedEvents: upload.quality.droppedEvents },
    ...(clock && upload.gazeSpans ? { clockId: clock.id, gazeSpans: upload.gazeSpans
      .filter(s => s.endMs > s.startMs && s.startMs >= upload.clock.startedAt && s.endMs <= (upload.clock.endedAt ?? Infinity))
      .map(s => ({ startMs: rel(s.startMs), endMs: rel(s.endMs) })) } : {}),
    metrics: upload.metrics,
    events: upload.events.filter(e => e.endMs >= e.startMs).map(e => ({
      id: e.id, ruleId: e.ruleId, label: videoRuleLabel(e.ruleId), detail: detailLabel(e), startMs: rel(e.startMs), endMs: rel(e.endMs), severity: e.severity,
      measures: Object.fromEntries(Object.entries(e.measures || {}).slice(0, 20).map(([k, v]) => [k, Math.round(v * 1e4) / 1e4])), knownRatio: e.knownRatio ?? null,
    })).sort((a, b) => a.startMs - b.startMs),
    uploadedAt: now,
  };
}

/** Video notes in the same shape as audio notes: an event is attributed to the answer whose window contains its start, else marked outside answers. */
export function buildVideoNotes(records: NonverbalRecord[], metrics: ExchangeMetrics[], thresholds: NoteThresholds = NOTE_THRESHOLDS, synchronized: ObservationNote[] = []): ObservationNote[] {
  const notes: ObservationNote[] = [];
  for (const record of records) {
    if (record.status === 'failed' || record.status === 'unavailable') continue;
    for (const e of record.events) {
      const durationS = Math.round((e.endMs - e.startMs) / 100) / 10;
      if (durationS < thresholds.videoMinDurationS) continue;
      const m = metrics.find(x => x.startMs !== null && x.endMs !== null && e.startMs >= x.startMs && e.startMs <= x.endMs);
      const contextual = e.ruleId === 'gaze_away' && synchronized.some(n =>
        n.videoSessionId === record.sessionId && n.t < e.endMs && (n.endMs ?? n.t) > e.startMs);
      const assessment = contextual ? '일부 구간은 추임새·쉼과 함께 관측됨' : e.severity === 'improve' ? '개선 필요' : '주의';
      const head = m ? `답변 ${m.index + 1} 중 ${clock(e.startMs)}~${clock(e.endMs)}` : `${clock(e.startMs)}~${clock(e.endMs)} (답변 구간 밖)`;
      notes.push({ id: `video:${record.sessionId}:${e.id}`, exchangeId: m?.exchangeId ?? '', index: m?.index ?? -1, t: e.startMs, endMs: e.endMs, pattern: e.ruleId as VideoPattern, channel: 'video',
        text: `${head}: ${e.label} ${durationS}초${e.detail ? ` (${e.detail})` : ''} · ${assessment} [영상]`,
        values: { durationS, ...(e.knownRatio !== null ? { knownRatio: e.knownRatio } : {}), ...e.measures } });
    }
    if (record.metrics.screenGazeRatio !== null && record.endMs !== null) {
      const minutes = Math.round((record.endMs - record.startMs) / 6000) / 10;
      notes.push({ id: `video:${record.sessionId}:summary`, exchangeId: '', index: -1, t: Math.max(0, record.startMs), endMs: record.endMs, pattern: 'video_summary', channel: 'video',
        text: `영상 전체 (${clock(Math.max(0, record.startMs))}~${clock(record.endMs)}, ${minutes}분): 화면 응시 ${Math.round(record.metrics.screenGazeRatio * 100)}%, 얼굴 검출 ${Math.round(record.quality.faceDetectedRatio * 100)}%, 감지 ${record.events.length}건 [영상]`,
        values: { minutes, screenGazeRatio: record.metrics.screenGazeRatio, faceDetectedRatio: record.quality.faceDetectedRatio, events: record.events.length, ...(record.metrics.smileRatio !== null ? { smileRatio: record.metrics.smileRatio } : {}), ...(record.metrics.blinkPerMin !== null ? { blinkPerMin: record.metrics.blinkPerMin } : {}) } });
    }
  }
  return notes.sort((a, b) => a.t - b.t);
}

/** Transcription backend: the local analysis worker (STT_BASE_URL), Qwen ASR or an omni audio LLM on the cloud endpoint (OMNI_ or JUDGE_ env). */
export type SttProvider = 'worker' | 'qwen_asr' | 'omni';
/** Delivery notes from fixed rules, from an omni audio LLM that listens to each answer (needs stored answer audio), or both. */
export type AudioNotesSource = 'rules' | 'omni' | 'both';
/** Editable pipeline harness: STT backend, audio/video note sources, thresholds, judge prompts and models. Stored server-side (admin page), versioned by hash. */
export interface PromptSettingsInput {
  judgeInstructions: string; refineEnabled: boolean; refineInstructions: string;
  /** Empty = the server's JUDGE_MODEL. */
  judgeModel: string; includeVideoNotes: boolean; noteThresholds: NoteThresholds;
  sttProvider: SttProvider;
  /** Model for qwen_asr / omni transcription; empty = provider default. */
  sttCloudModel: string;
  /** Instruction for omni transcription (verbatim, keep fillers). */
  sttPrompt: string;
  audioNotesSource: AudioNotesSource;
  /** Empty = the server's OMNI_MODEL (default qwen3.8-omni-flash). */
  omniModel: string; omniNotesPrompt: string;
  /** Each answer's audio is cut to this many seconds before the omni call (10–120; base64 audio must stay under the provider's 10 MB). */
  omniMaxAnswerSeconds: number;
  /** Store candidate microphone chunks (WAV) on the server so omni notes can listen to whole answers. Deleted with the meeting. */
  keepAnswerAudio: boolean;
  /** Preparation material attached to the judge input: basic info, job posting, listed experiences, uploaded document text (capped). */
  judgeContextBasics: boolean; judgeContextPosting: boolean; judgeContextItems: boolean; judgeContextDocuments: boolean;
  /** Total character budget for document excerpts in the judge input (1,000–60,000). */
  judgeContextMaxChars: number;
}
export interface PromptSettings extends PromptSettingsInput { updatedAt: number; version: string }
const modelName = z.string().trim().max(80).regex(/^[\w.:/-]*$/);
export const PromptSettingsInputSchema = z.object({
  judgeInstructions: z.string().trim().min(40).max(24_000), refineEnabled: z.boolean(), refineInstructions: z.string().trim().max(24_000),
  judgeModel: modelName, includeVideoNotes: z.boolean(), noteThresholds: NoteThresholdsSchema,
  sttProvider: z.enum(['worker', 'qwen_asr', 'omni']), sttCloudModel: modelName, sttPrompt: z.string().trim().max(4_000),
  audioNotesSource: z.enum(['rules', 'omni', 'both']), omniModel: modelName, omniNotesPrompt: z.string().trim().max(12_000),
  omniMaxAnswerSeconds: z.number().int().min(10).max(120), keepAnswerAudio: z.boolean(),
  judgeContextBasics: z.boolean(), judgeContextPosting: z.boolean(), judgeContextItems: z.boolean(), judgeContextDocuments: z.boolean(),
  judgeContextMaxChars: z.number().int().min(1_000).max(60_000),
});
/** What the judge saw of the candidate's preparation (settings.judgeContext*): never documents beyond the character budget. */
export interface JudgeContext {
  participant?: { name: string; interviewType: string; org: string; role: string; durationMin: number; language: string; practiceGoal?: string };
  posting?: string;
  items?: { title: string; summary: string; quote: string; probePoints: string[]; priority: string; source?: string }[];
  documents?: { name: string; type: string; chars: number; text: string; truncated: boolean }[];
}
/** Omni (audio LLM) notes for a meeting, cached by `key` = hash of model, prompt, cut length and the answer chunk ids they were made from. */
export interface OmniNoteSet { meetingId: string; key: string; model: string; createdAt: number; notes: ObservationNote[]; errors: string[]; answers: number; audioSeconds: number; usage?: TokenUsage; elapsedMs?: number }

const EvidenceSchema = z.object({ segmentId: z.string().min(1).max(160), quote: z.string().min(1).max(700) });
const CriterionSchema = z.object({
  status: z.enum(['assessed', 'insufficient_evidence']), score: z.number().int().min(1).max(5).nullable(),
  reason: z.string().min(1).max(1800), evidence: z.array(EvidenceSchema).max(6),
});
const PriorityEvidenceSchema = z.object({ t: z.number().nullable(), note: z.string().min(1).max(400) });
const scoreCriterion = (max: number) => z.object({
  points: z.number().int().min(0).max(max).nullable(),
  reason: z.string().trim().min(1).max(500),
});
export const PracticeAssessmentSchema = z.object({ answer: scoreCriterion(70), audio: scoreCriterion(15), video: scoreCriterion(15) });
export type PracticeAssessment = z.infer<typeof PracticeAssessmentSchema>;
export const JudgeOutputSchema = z.object({
  practice: PracticeAssessmentSchema.optional(),
  summary: z.string().min(1).max(3000),
  /** Observation → impact → suggestion coaching, at most 3, each grounded in the timestamped observation notes. */
  priorities: z.array(z.object({
    issue: z.string().min(1).max(200), observation: z.string().min(1).max(600), impact: z.string().min(1).max(600), suggestion: z.string().min(1).max(800),
    drill: z.string().max(600), nextTarget: z.string().max(300), evidence: z.array(PriorityEvidenceSchema).max(4),
  })).max(3),
  strengths: z.array(z.object({ text: z.string().min(1).max(400), evidence: z.string().max(400) })).max(3),
  questions: z.array(z.object({
    id: z.string().min(1).max(80), kind: z.enum(['question', 'follow_up', 'opening', 'closing', 'unmatched_answer']),
    parentQuestionId: z.string().max(80).nullable(),
    questionIds: z.array(z.string().max(160)).max(100), answerIds: z.array(z.string().max(160)).max(200),
    title: z.string().min(1).max(250),
    relevance: CriterionSchema, evidence: CriterionSchema, clarity: CriterionSchema,
    improvement: z.string().max(2000),
  })).max(100),
  limitations: z.array(z.string().max(500)).max(12),
});
export type JudgeOutput = z.infer<typeof JudgeOutputSchema>;
export interface JudgeReport {
  meetingId: string; status: 'running' | 'completed' | 'failed'; snapshotHash: string;
  model: string; rubricVersion: 'interview-rubric-v1' | 'interview-rubric-v2'; startedAt: number; completedAt?: number;
  output?: JudgeOutput; error?: string;
  input?: { segments: AnalysisSegment[]; audioNotes: AudioNotes[]; limitations: string[]; notes?: ObservationNote[]; metrics?: ExchangeMetrics[]; context?: JudgeContext };
  /** Hash of the prompt settings used; `draft` is the first-pass output when the refine pass replaced it. */
  promptVersion?: string; refined?: boolean; refineError?: string; draft?: JudgeOutput;
  /** Provider-reported tokens summed over the judge (and refine) calls, when the provider returns `usage`. */
  usage?: TokenUsage;
  /** When validation rejected the model's JSON: the rule it broke and the (capped) output, for prompt iteration in the admin page. */
  validationError?: string; invalidOutput?: unknown;
  /** Structural fixes applied before validation (segments the model forgot, scores without evidence downgraded…): a quality signal per prompt version. */
  repairs?: string[];
}
export interface TokenUsage { promptTokens: number; completionTokens: number; calls: number }
/** Earlier reports of the same meeting, kept when a new judgement starts so prompt iterations can be compared. */
export interface JudgeHistoryEntry { id: string; meetingId: string; startedAt: number; completedAt?: number; model: string; promptVersion?: string; refined?: boolean; status: JudgeReport['status']; summary: string; output?: JudgeOutput; error?: string }
export interface AudioNotes {
  source: AudioSource; chunkCount: number; durationMs: number; voicedMs: number;
  longestSilenceMs: number; meanRmsDbfs: number; clippingFraction: number;
  transcribedCharacters: number; charactersPerVoicedMinute: number | null; fillerCount: number;
  /** Korean syllables (Hangul characters) and syllables per second of voiced audio; conditional fillers (그/저/이제…) counted separately. */
  syllables: number; syllablesPerVoicedSecond: number | null; fillerLowConfidenceCount: number;
}
export interface FinalFeedback {
  key: string; status: 'collecting'|'insufficient'|'unconfigured'|'ready'|'running'|'completed'|'failed'; paragraph?: string;
}
export interface FinalFeedbackRecord {
  meetingId: string; key: string; status: 'running'|'completed'|'failed'; startedAt: number; completedAt?: number; paragraph?: string; model: string;
}
export interface AnalysisSnapshot {
  finalFeedback?: FinalFeedback;
  meetingId: string; captures: CaptureSession[]; chunks: AudioChunk[];
  segments: AnalysisSegment[]; exchanges: QuestionExchange[]; audioNotes: AudioNotes[]; sources: SegmentSources;
  metrics: ExchangeMetrics[]; notes: ObservationNote[];
  snapshotHash: string; report: JudgeReport | null; reportStale: boolean;
  /** Uploaded on-device video sessions (events only) and what the judge gets from them. */
  nonverbal: NonverbalRecord[]; video: { status: 'not_connected' | 'uploaded'; description: string; sessions: number; events: number };
  history: Omit<JudgeHistoryEntry, 'output'>[];
  /** Cached omni notes and whether they match the current settings and answer audio. */
  omniNotes: OmniNoteSet | null; omniNotesCurrent: boolean; audioStored: number;
  prompts: { version: string; refineEnabled: boolean; includeVideoNotes: boolean; model: string; sttProvider: SttProvider; audioNotesSource: AudioNotesSource; omniModel: string; keepAnswerAudio: boolean;
    judgeContext: { basics: boolean; posting: boolean; items: boolean; documents: boolean; maxChars: number } };
  configured: { stt: boolean; judge: boolean; omni: boolean };
}
