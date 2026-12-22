import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { createApp } from '../server/app';
import { Store } from '../server/store';
import { extractJson, InterviewAI, JUDGE_INSTRUCTIONS, repairJudgeOutput, validateJudgeOutput } from '../server/interview-ai';
import { promptVersion, defaultPromptSettings } from '../server/prompt-settings';
import { concatWav, hasChunkAudio } from '../server/audio-store';
import { measureWav } from '../server/audio-measurements';
import { analysisSnapshot, summarizeAudio } from '../server/analysis-routes';
import { defaultSetup, type MeetingRun } from '../shared/contracts';
import { buildNotes, buildVideoNotes, countFillers, countSyllables, exchangeMetrics, groupExchanges, nonverbalRecord, type AcousticFeatures, type AnalysisSegment, type AnalysisSnapshot, type AudioChunk, type CaptureSession, type JudgeOutput, type JudgeReport, type NonverbalUpload, type OmniNoteSet, type PromptSettings } from '../shared/analysis';

const segments: AnalysisSegment[] = [
  { id: 'question-1', role: 'interviewer', text: '본인의 기여를 설명해 주세요.', startMs: 0, endMs: 1500, source: 'live' },
  { id: 'answer-1', role: 'candidate', text: '제가 캐시를 설계해서 지연을 20% 줄였습니다.', startMs: 2000, endMs: 4000, source: 'live' },
];
function verdict(input = segments): JudgeOutput {
  const questionIds = input.filter(s => s.role === 'interviewer').map(s => s.id), answers = input.filter(s => s.role === 'candidate');
  const value = { status: 'assessed' as const, score: 3, reason: '직접 기여와 결과를 언급했습니다.', evidence: [{ segmentId: answers[0].id, quote: answers[0].text }] };
  return { practice: {answer:{points:62,reason:'결과까지 설명했어요.'},audio:{points:null,reason:'측정 없음'},video:{points:null,reason:'측정 없음'}}, summary: '기여와 수치를 설명했습니다.', priorities: [], strengths: [], questions: [{ id: 'q1', kind: 'question', parentQuestionId: null, questionIds, answerIds: answers.map(s => s.id), title: '본인의 기여', relevance: structuredClone(value), evidence: structuredClone(value), clarity: structuredClone(value), improvement: '측정 환경과 비교 기준을 덧붙여 보세요.' }], limitations: ['영상 분석은 연결되지 않았습니다.'] };
}
function wav(volume = .2, duration = .4): Buffer {
  const rate = 24000, samples = Math.round(rate * duration), b = Buffer.alloc(44 + samples * 2);
  b.write('RIFF', 0); b.writeUInt32LE(b.length - 8, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) b.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * 200 / rate) * volume * 32767), 44 + i * 2);
  return b;
}
test('audio measurements validate container, duration, signal energy and silence without inventing speech', () => {
  assert.equal(measureWav(wav()).durationMs, 400); assert.equal(measureWav(wav()).voicedMs, 400);
  const silent = measureWav(wav(0)); assert.equal(silent.voicedMs, 0); assert.equal(silent.longestSilenceMs, 400); assert.ok(Number.isFinite(silent.rmsDbfs));
  assert.throws(() => measureWav(new Uint8Array(3))); assert.throws(() => measureWav(wav(.1, 9)));
  const invalid = wav(); invalid.writeUInt16LE(2, 22); assert.throws(() => measureWav(invalid));
});
test('question grouping merges same-speaker chunks and keeps unmatched candidate speech', () => {
  const input = [{ ...segments[1], id: 'unmatched' }, segments[0], { ...segments[0], id: 'q-cont' }, segments[1], { ...segments[0], id: 'follow-up' }];
  const groups = groupExchanges(input);
  assert.equal(groups.length, 3); assert.deepEqual(groups[0].answerIds, ['unmatched']); assert.deepEqual(groups[1].questionIds, ['question-1', 'q-cont']);
});
test('microphone-only grouping splits answers at a 2.5 s pause and counts Korean fillers by confidence', () => {
  const a = (id: string, startMs: number, text = '네, 음, 제가 했습니다.'): AnalysisSegment => ({ id, role: 'candidate', text, startMs, endMs: startMs + 3000, source: 'live' });
  const groups = groupExchanges([a('a1', 0), a('a2', 3100), a('a3', 9000), a('a4', 12200)]);
  assert.equal(groups.length, 2); assert.deepEqual(groups[0].answerIds, ['a1', 'a2']); assert.deepEqual(groups[1].answerIds, ['a3', 'a4']);
  const withQuestion = groupExchanges([a('a1', 0), { id: 'q', role: 'interviewer', text: '다음 질문입니다.', startMs: 3500, endMs: 5000, source: 'tavus' }, a('a2', 9000)]);
  assert.equal(withQuestion.length, 2); assert.deepEqual(withQuestion[1].questionIds, ['q']); assert.deepEqual(withQuestion[1].answerIds, ['a2']);
  assert.deepEqual(countFillers('음, 저는 어 데이터를, 이제, 그 맡았고 그니까 뭐 끝났습니다. 어제 음악을 들었어요.'), { high: 2, low: 1 });
  assert.equal(countSyllables('음, 저는 어 데이터를 맡았습니다. OK 2개'), 14);
});
test('coaching priorities must cite existing observation notes', () => {
  const notes = [{ id: 'n1', exchangeId: 'q-answer-1', index: 0, t: 2000, endMs: 4000, pattern: 'filler_cluster' as const, text: '답변 1 (0:02~0:04): 간투어 5회(음·어), 분당 12회', values: { fillers: 5 } }];
  const priority = { issue: '간투어', observation: '간투어 5회', impact: '전달력 저하', suggestion: '쉼으로 대체', drill: '녹음 연습', nextTarget: '분당 3회', evidence: [{ t: 2000, note: '간투어 5회(음·어)' }] };
  assert.equal(validateJudgeOutput({ ...verdict(), priorities: [priority] }, segments, notes).priorities.length, 1);
  assert.throws(() => validateJudgeOutput({ ...verdict(), priorities: [{ ...priority, evidence: [{ t: 99000, note: '존재하지 않는 관찰' }] }] }, segments, notes));
  assert.throws(() => validateJudgeOutput({ ...verdict(), priorities: [priority] }, segments, []));
});
test('judge accepts real candidate citations and rejects fabricated, misattributed and omitted evidence', () => {
  assert.equal(validateJudgeOutput(verdict(), segments).questions.length, 1);
  const spaced = verdict(); spaced.questions[0].relevance.evidence[0].quote = '캐시를 설계해서, 지연을 20 % 줄였습니다';  // spacing/punctuation differences are not fabrication
  assert.equal(validateJudgeOutput(spaced, segments).questions.length, 1);
  const reworded = verdict(); reworded.questions[0].relevance.evidence[0].quote = '캐시를 설계해서 지연을 30% 줄였습니다'; assert.throws(() => validateJudgeOutput(reworded, segments));
  // A sentence cut across two chunks of the same answer may be quoted whole, cited on either chunk.
  const split: AnalysisSegment[] = [segments[0], { id: 'a-1', role: 'candidate', text: '제가 캐시를 설계해서', startMs: 2000, endMs: 3000, source: 'live' }, { id: 'a-2', role: 'candidate', text: '지연을 20% 줄였습니다.', startMs: 3000, endMs: 4000, source: 'live' }];
  const across = verdict(split); across.questions[0].relevance.evidence[0] = { segmentId: 'a-2', quote: '캐시를 설계해서 지연을 20% 줄였습니다' };
  assert.equal(validateJudgeOutput(across, split).questions.length, 1);
  const elsewhere = verdict(split); elsewhere.questions[0].relevance.evidence[0] = { segmentId: 'a-2', quote: '본인의 기여를 설명해 주세요' }; assert.throws(() => validateJudgeOutput(elsewhere, split), 'interviewer words are not candidate evidence');
  const fake = verdict(); fake.questions[0].evidence.evidence[0].quote = '실제로 하지 않은 말'; assert.throws(() => validateJudgeOutput(fake, segments));
  const role = verdict(); role.questions[0].answerIds = ['question-1']; assert.throws(() => validateJudgeOutput(role, segments));
  const missing = verdict(); missing.questions[0].answerIds = []; assert.throws(() => validateJudgeOutput(missing, segments));
  const nullScore = verdict(); nullScore.questions[0].clarity.status = 'insufficient_evidence'; assert.throws(() => validateJudgeOutput(nullScore, segments));
  const parent = verdict(); parent.questions[0].parentQuestionId = 'invented'; assert.throws(() => validateJudgeOutput(parent, segments));
});

const acoustic = (over: Partial<AcousticFeatures> = {}): AcousticFeatures => ({ durationS: 4, speechS: 3.2, speechSegments: [{ t: 0, end: 3.2 }], pauses: [], longestPauseS: 0,
  loudness: { meanDbfs: -24, stdDb: 6, finalDropDb: -2 }, pitch: { medianHz: 200, semitoneRangeP20P80: 6, semitoneStd: 3, voicedS: 2.5, finalContours: { rise: 1, fall: 1, flat: 1 } },
  rate: { nucleiPerS: 4.5, nuclei: 14 }, fillerCandidates: [], voice: { jitterLocal: 0.01, shimmerLocal: 0.05, hnrDb: 18 }, warnings: [], ...over });
test('answer metrics aggregate chunk acoustics and notes are written only above the reference ranges', () => {
  const chunk = (sequence: number, startMs: number, text: string, over: Partial<AcousticFeatures> = {}): AudioChunk => ({ id: `cap:microphone:${sequence}`, meetingId: 'm', captureId: 'cap', source: 'microphone', sequence, startMs, endMs: startMs + 4000, audioHash: 'h', status: 'completed', text, model: 'stt', createdAt: 0,
    measurements: { durationMs: 4000, voicedMs: 3200, rmsDbfs: -24, clippingFraction: 0, longestSilenceMs: 300, leadingSilenceMs: 0, trailingSilenceMs: 0 }, acoustic: acoustic(over) });
  const calm = [chunk(0, 5000, '저는 데이터 분석을 맡아서 지연을 줄였습니다.'), chunk(1, 9000, '팀과 함께 검증 시간을 정리해 배포했습니다.')];
  const question: AnalysisSegment = { id: 'q', role: 'interviewer', text: '경험을 말씀해 주세요.', startMs: 0, endMs: 4000, source: 'tavus' };
  const seg = (c: AudioChunk): AnalysisSegment => ({ id: c.id, role: 'candidate', text: c.text, startMs: c.startMs, endMs: c.endMs, source: 'live' });
  const calmSegs = [question, ...calm.map(seg)], calmEx = groupExchanges(calmSegs);
  const m = exchangeMetrics(calmEx[0], 0, calmSegs, calm);
  assert.equal(m.chunks, 2); assert.equal(m.acousticChunks, 2); assert.equal(m.responseLatencyS, 1); assert.equal(m.pitchRangeSemitones, 6); assert.ok(m.syllablesPerSpeechSecond! > 0);
  assert.deepEqual(buildNotes(calmEx, calmSegs, calm), []);
  const rushed = [chunk(0, 5000, '음, 어, 저는 음, 어, 데이터를 음 빠르게 아주 빠르게 정말 많이 많이 말했습니다 그래서 음 어 네', { pauses: [{ t: 0.5, dur: 1.2 }, { t: 2.0, dur: 3.1 }], pitch: { medianHz: 200, semitoneRangeP20P80: 1.5, semitoneStd: 0.8, voicedS: 2.5, finalContours: { rise: 0, fall: 3, flat: 0 } } }),
    chunk(1, 9000, '음 어 그리고 음 더 많이 정말 많이 빠르게 빠르게 말을 이어서 했습니다 어 네 음', { pauses: [{ t: 1, dur: 1.5 }], pitch: { medianHz: 200, semitoneRangeP20P80: 1.5, semitoneStd: 0.8, voicedS: 2.5, finalContours: { rise: 0, fall: 2, flat: 0 } } })];
  const rushedSegs = [question, ...rushed.map(seg)], notes = buildNotes(groupExchanges(rushedSegs), rushedSegs, rushed);
  const patterns = notes.map(n => n.pattern);
  assert.ok(patterns.includes('filler_cluster') && patterns.includes('long_pauses') && patterns.includes('monotone') && patterns.includes('falling_ends'), patterns.join(','));
  assert.ok(notes.every(n => n.t === 5000 && /답변 1 \(0:05~0:13\)/.test(n.text)));
});

interface JudgeProbe { reject: number; fence: boolean; systems: string[]; formats: string[]; models: string[]; audio: Record<string, unknown>[] }
async function fixture(action: (f: {
  request: (path: string, options?: { method?: string; json?: unknown; raw?: Buffer; other?: boolean; headers?: Record<string, string> }) => Promise<{ status: number; body: unknown }>;
  store: Store; run: MeetingRun; calls: { stt: number; judge: number; analyze: number; audio: number }; owner: string; failStt: () => void; badJudge: () => void; judge: JudgeProbe;
}) => Promise<void>) {
  const names = ['STT_API_KEY', 'STT_BASE_URL', 'STT_MODEL', 'JUDGE_API_KEY', 'JUDGE_BASE_URL', 'JUDGE_MODEL', 'JUDGE_REQUEST_EXTRA', 'OMNI_API_KEY', 'OMNI_BASE_URL', 'OMNI_MODEL', 'OPENAI_API_KEY', 'APP_ORIGIN', 'APP_ACCESS_TOKEN', 'APP_FRONTEND_ORIGIN', 'ADMIN_KEY', 'NODE_ENV', 'DATA_DIR'], before = names.map(name => [name, process.env[name]] as const);
  names.forEach(name => delete process.env[name]); process.env.STT_API_KEY = 'synthetic-stt-key'; process.env.JUDGE_API_KEY = 'synthetic-judge-key';
  const dataDir = mkdtempSync(join(tmpdir(), 'persona-test-')); process.env.DATA_DIR = dataDir;
  const judge: JudgeProbe = { reject: 0, fence: false, systems: [], formats: [], models: [], audio: [] };
  const owner = 'a'.repeat(64), store = new Store(':memory:'), setup = defaultSetup(); setup.participantName = '합성 지원자'; setup.target.role = '합성 개발자';
  const run: MeetingRun = { id: randomUUID(), setup, meetingUrl: 'https://zoom.us/j/123456789', platform: 'zoom', state: 'joined', conversationName: 'synthetic interview', createdAt: Date.now() - 10_000, updatedAt: Date.now(), transcript: [{ role: 'assistant', text: segments[0].text }, { role: 'user', text: segments[1].text }] };
  store.put('meeting', run.id, owner, run);
  const calls = { stt: 0, judge: 0, analyze: 0, audio: 0 }; let failStt = false, badJudge = false;
  const ai = new InterviewAI(async (url, init) => {
    assert.equal(init?.redirect, 'manual');
    if (String(url).endsWith('/audio/analyze')) { calls.analyze++; return Response.json(acoustic({ pauses: [{ t: 0.1, dur: 1.1 }, { t: 1.5, dur: 1.2 }] })); }
    assert.ok(String(url).startsWith(process.env.STT_BASE_URL ? process.env.STT_BASE_URL : 'https://api.openai.com/v1/'));
    if (String(url).endsWith('/audio/transcriptions')) {
      calls.stt++; assert.ok(init?.body instanceof FormData); assert.equal(init.body.get('model'), 'gpt-transcribe'); assert.equal(init.body.get('languages[]'), 'ko');
      assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer synthetic-stt-key');
      if (failStt) throw new Error('PRIVATE_PROVIDER_INTERNALS');
      return Response.json({ text: segments[1].text });
    }
    const body = JSON.parse(String(init?.body));
    if (body.messages?.[0].content.startsWith?.('한국어 면접 연습 코치입니다.')) {
      calls.judge++;
      const input=JSON.parse(body.messages[1].content);
      assert.ok(input.transcript.some((t:{role:string})=>t.role==='candidate'));
      if (badJudge) return Response.json({error:'synthetic failure'},{status:503});
      return Response.json({choices:[{message:{content:'본인의 기여를 분명히 설명했어요. 다음에는 비교 기준도 말해 보세요.'}}]});
    }
    if (body.input?.messages) {  // native DashScope ASR: base64 audio + parameters.format, sentence text back
      calls.audio++; judge.audio.push(body); assert.equal(body.parameters.format, 'wav'); assert.ok(String(body.input.messages.at(-1).content[0].audio).startsWith('data:audio/wav;base64,'));
      assert.ok(String(url).endsWith('/api/v1/services/aigc/multimodal-generation/generation'));
      return Response.json({ sentence: { text: segments[1].text, emotion: 'neutral' } });
    }
    if (body.messages.some((m: { content: unknown }) => Array.isArray(m.content))) {
      // Cloud audio call (Qwen ASR or omni): one input_audio item, streamed text answer. Omni notes are recognised by their user text.
      calls.audio++; judge.audio.push(body); assert.equal(body.stream, true);
      const user = body.messages.at(-1).content as { type: string; input_audio?: { data: string; format: string }; text?: string }[];
      assert.equal(user.filter(p => p.type === 'input_audio').length, 1); assert.ok(user.find(p => p.type === 'input_audio')!.input_audio!.data.startsWith('data:audio/wav;base64,'));
      const isNotes = user.some(p => p.type === 'text' && /answer \d+ of the candidate/.test(p.text || ''));
      const text = isNotes ? JSON.stringify({ notes: [{ t: 0.5, text: '첫 문장 시작 전 짧은 망설임', severity: 'caution' }, { t: 1.2, text: '또박또박 안정적인 속도', severity: 'info' }] }) : segments[1].text;
      const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: text.slice(0, 4) } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: { content: text.slice(4), annotations: [{ type: 'audio_info', language: 'ko', emotion: 'neutral' }] } }] })}\n\ndata: [DONE]\n\n`;
      return new Response(sse, { headers: { 'Content-Type': 'text/event-stream' } });
    }
    calls.judge++; const input = JSON.parse(body.messages[1].content);
    judge.systems.push(body.messages[0].content); judge.formats.push(body.response_format.type); judge.models.push(body.model);
    assert.ok(['json_schema', 'json_object'].includes(body.response_format.type)); assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer synthetic-judge-key');
    if (judge.reject > 0) { judge.reject--; return Response.json({ error: { message: 'response_format.type json_schema is not supported by synthetic-judge-key' } }, { status: 400 }); }
    const output = verdict(input.segments); if (badJudge) output.questions[0].clarity.evidence[0].quote = '환각 인용';
    if (input.draft) output.summary = `${input.draft.summary} 다듬은 문장입니다.`;
    const content = judge.fence ? `Here is the report:\n\`\`\`json\n${JSON.stringify(output)}\n\`\`\`` : JSON.stringify(output);
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
  });
  let server: Server | undefined;
  try {
    server = await new Promise<Server>(resolve => { const s = createApp(store, undefined, { ai, serveStatic: false }).listen(0, '127.0.0.1', () => resolve(s)); });
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    await action({ store, run, calls, owner, judge, failStt: () => { failStt = true; }, badJudge: () => { badJudge = true; }, request: async (path, opts = {}) => {
      const response = await fetch(`http://127.0.0.1:${address.port}${path.startsWith('/api/') ? path : `/api/meetings/${run.id}${path}`}`, {
        method: opts.method || 'GET', headers: { Cookie: `persona_interview_owner=${opts.other ? 'b'.repeat(64) : owner}`, ...(opts.raw ? { 'Content-Type': 'audio/wav' } : opts.json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
        body: opts.raw ? new Uint8Array(opts.raw) : opts.json !== undefined ? JSON.stringify(opts.json) : undefined,
      }); return { status: response.status, body: await response.json() };
    } });
  } finally {
    if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); }
    store.close(); rmSync(dataDir, { recursive: true, force: true });
    for (const [name, value] of before) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}

test('analysis endpoints require ownership, explicit consent and a configured STT provider', async () => fixture(async ({ request }) => {
  assert.equal((await request('/analysis', { other: true })).status, 404);
  assert.equal((await request('/analysis/captures', { method: 'POST', json: { captureId: randomUUID() } })).status, 400);
  delete process.env.STT_API_KEY;
  assert.equal((await request('/analysis/captures', { method: 'POST', json: { captureId: randomUUID(), consent: true } })).status, 503);
  const snapshot = (await request('/analysis')).body as AnalysisSnapshot;
  assert.equal(snapshot.configured.stt, false); assert.equal(snapshot.video.status, 'not_connected');
  assert.equal(JSON.stringify(snapshot).includes('synthetic-judge-key'), false);
}));
test('analysis setup can be inspected before inviting a meeting without calling providers or returning keys', async () => fixture(async ({ request, calls }) => {
  const configured = await request('/api/analysis/config');
  assert.equal(configured.status, 200);
  const data = configured.body as { version: string; stt: { configured: boolean }; judge: { configured: boolean }; video: { modelConnected: boolean } };
  assert.equal(data.version, 'live-analysis-v1'); assert.equal(data.stt.configured, true); assert.equal(data.judge.configured, true); assert.equal(data.video.modelConnected, true);
  assert.equal(JSON.stringify(configured.body).includes('synthetic-stt-key'), false); assert.equal(JSON.stringify(configured.body).includes('synthetic-judge-key'), false);
  delete process.env.STT_API_KEY; delete process.env.JUDGE_API_KEY;
  const missing = (await request('/api/analysis/config')).body as typeof data;
  assert.equal(missing.stt.configured, false); assert.equal(missing.judge.configured, false); assert.deepEqual(calls, { stt: 0, judge: 0, analyze: 0, audio: 0 });
}));
test('capture chunks are idempotent, time ordered and cannot overwrite Tavus transcripts', async () => fixture(async ({ request, run, store, owner, calls }) => {
  const captureId = randomUUID();
  const path = `/analysis/captures/${captureId}/audio?source=microphone&sequence=0&offsetMs=0`;
  assert.equal((await request('/analysis/captures', { method: 'POST', json: { captureId, consent: true } })).status, 201);
  assert.equal((await request('/analysis/captures', { method: 'POST', json: { captureId, consent: true } })).status, 201);
  assert.equal((await request('/analysis/captures', { method: 'POST', json: { captureId: randomUUID(), consent: true } })).status, 409);
  const first = await request(path, { method: 'POST', raw: wav() }); assert.equal(first.status, 200);
  assert.equal((await request(path, { method: 'POST', raw: wav() })).status, 200); assert.equal(calls.stt, 1);
  assert.equal((await request(path, { method: 'POST', raw: wav(.1) })).status, 409);
  assert.equal((await request(path, { method: 'POST', raw: wav(), other: true })).status, 404);
  const snapshot = (await request('/analysis')).body as AnalysisSnapshot;
  // Candidate text comes from the microphone; the interviewer question stays available from the Tavus transcript.
  assert.deepEqual(snapshot.sources, { candidate: 'live', interviewer: 'tavus' });
  assert.equal(snapshot.segments.filter(s => s.role === 'candidate').length, 1); assert.equal(snapshot.segments.find(s => s.role === 'candidate')?.source, 'live');
  assert.equal(snapshot.segments.filter(s => s.role === 'interviewer').length, 1); assert.equal(snapshot.segments.find(s => s.role === 'interviewer')?.source, 'tavus');
  assert.equal(snapshot.audioNotes.length, 1); assert.equal(snapshot.audioNotes[0].fillerCount, 0); assert.ok(snapshot.audioNotes[0].syllables > 0);
  assert.deepEqual(store.get<MeetingRun>('meeting', run.id, owner)?.transcript, run.transcript);
  assert.equal((await request(`/analysis/captures/${captureId}/stop`, { method: 'POST', json: {} })).status, 200);
}));
test('a local analysis worker adds acoustic features to microphone chunks and the judge receives notes', async () => fixture(async ({ request, calls }) => {
  process.env.STT_BASE_URL = 'http://127.0.0.1:7871/v1';
  const captureId = randomUUID(); await request('/analysis/captures', { method: 'POST', json: { captureId, consent: true } });
  const result = await request(`/analysis/captures/${captureId}/audio?source=microphone&sequence=0&offsetMs=0`, { method: 'POST', raw: wav(.2, 2) });
  assert.equal(result.status, 200); assert.equal(calls.analyze, 1); assert.equal(((result.body as AudioChunk).acoustic as AcousticFeatures).pauses.length, 2);
  const snapshot = (await request('/analysis')).body as AnalysisSnapshot;
  const answered = snapshot.metrics.find(m => m.chunks > 0)!;
  assert.ok(answered); assert.equal(answered.pausesOver1s, 2); assert.ok(snapshot.notes.some(n => n.pattern === 'long_pauses'));
  delete process.env.STT_BASE_URL;
}));
test('silence retains audio measurements without an STT call; malformed audio is rejected', async () => fixture(async ({ request, calls }) => {
  const captureId = randomUUID(); await request('/analysis/captures', { method: 'POST', json: { captureId, consent: true } });
  const path = `/analysis/captures/${captureId}/audio?source=meeting_audio&sequence=0&offsetMs=0`;
  assert.equal((await request(path, { method: 'POST', raw: Buffer.from('not-wav') })).status, 400);
  assert.equal((await request(path, { method: 'POST', raw: wav(0) })).status, 200); assert.equal(calls.stt, 0);
}));
test('provider transport failure is saved as failed with redacted details and no automatic paid retry', async () => fixture(async ({ request, calls, failStt }) => {
  const captureId = randomUUID(); await request('/analysis/captures', { method: 'POST', json: { captureId, consent: true } }); failStt();
  const path = `/analysis/captures/${captureId}/audio?source=microphone&sequence=0&offsetMs=0`;
  const result = await request(path, { method: 'POST', raw: wav() }); assert.equal(result.status, 502); assert.equal((result.body as AudioChunk).status, 'failed');
  assert.equal(JSON.stringify(result.body).includes('PRIVATE_PROVIDER_INTERNALS'), false); assert.equal(calls.stt, 1);
  assert.equal((await request(path, { method: 'POST', raw: wav() })).status, 409); assert.equal(calls.stt, 1);
}));
test('final judge uses a versioned snapshot, validates evidence and caches an identical completed result', async () => fixture(async ({ request, calls, store, owner, run }) => {
  const snapshot = (await request('/analysis')).body as AnalysisSnapshot;
  const input = { consent: true, snapshotHash: snapshot.snapshotHash };
  assert.equal((await request('/analysis/judge', { method: 'POST', json: input, other: true })).status, 404);
  assert.equal((await request('/analysis/judge', { method: 'POST', json: { ...input, snapshotHash: '0'.repeat(64) } })).status, 409);
  const result = await request('/analysis/judge', { method: 'POST', json: input }); assert.equal(result.status, 200);
  assert.equal((result.body as { status: string }).status, 'completed'); assert.equal(calls.judge, 1);
  assert.equal((await request('/analysis/judge', { method: 'POST', json: input })).status, 200); assert.equal(calls.judge, 1);
  const updated = structuredClone(run); updated.transcript.push({ role: 'user', text: '추가 답변입니다.' }); store.put('meeting', run.id, owner, updated);
  const latest = (await request('/analysis')).body as AnalysisSnapshot;
  assert.equal(latest.reportStale, true); assert.notEqual(latest.snapshotHash, snapshot.snapshotHash);
}));
test('hallucinated judge citation fails explicitly and displays no scores', async () => fixture(async ({ request, badJudge }) => {
  badJudge(); const snapshot = (await request('/analysis')).body as AnalysisSnapshot;
  const result = await request('/analysis/judge', { method: 'POST', json: { consent: true, snapshotHash: snapshot.snapshotHash } });
  assert.equal(result.status, 502); assert.equal((result.body as { status: string }).status, 'failed'); assert.equal('output' in (result.body as object), false);
}));
test('judge refuses open capture and requires candidate speech; deletion removes analysis alongside the meeting', async () => fixture(async ({ request, store, run, owner }) => {
  const captureId = randomUUID(); await request('/analysis/captures', { method: 'POST', json: { captureId, consent: true } });
  const snapshot = (await request('/analysis')).body as AnalysisSnapshot;
  assert.equal((await request('/analysis/judge', { method: 'POST', json: { consent: true, snapshotHash: snapshot.snapshotHash } })).status, 409);
  await request(`/analysis/captures/${captureId}/stop`, { method: 'POST', json: {} });
  store.put('meeting', run.id, owner, { ...run, state: 'ended' });
  assert.equal((await request('', { method: 'DELETE' })).status, 200);
  assert.equal(store.list('capture', owner).length, 0); assert.equal(store.list('audio_chunk', owner).length, 0);
}));
test('aggregation never treats a dropped interval or a capture restart as measured silence', () => {
  const make = (startMs: number, captureId = 'same') => ({ source: 'microphone', status: 'completed', captureId, startMs, endMs: startMs + 400, text: '', measurements: measureWav(wav(0)) } as AudioChunk);
  assert.equal(summarizeAudio([make(0), make(400)])[0].longestSilenceMs, 800);
  assert.equal(summarizeAudio([make(0), make(800)])[0].longestSilenceMs, 400);
  assert.equal(summarizeAudio([make(0), make(400, 'new')])[0].longestSilenceMs, 400);
});
test('snapshot falls back to original Tavus transcript without guessed timestamp units', async () => fixture(async ({ store, owner, run }) => {
  const data = await analysisSnapshot(store, owner, run);
  assert.equal(data.segments[0].startMs, null); assert.equal(data.segments[0].source, 'tavus');
  assert.equal(data.exchanges.length, 1); assert.deepEqual(data.audioNotes, []); assert.deepEqual(data.sources, { candidate: 'tavus', interviewer: 'tavus' });
  const capture: CaptureSession = { id: randomUUID(), meetingId: run.id, startedAt: Date.now(), consentVersion: 'live-analysis-v1' };
  store.put('capture', capture.id, owner, capture);
}));
test('Tavus interviewer turns with epoch timestamps interleave with microphone answers; unusable times are kept without timing', async () => fixture(async ({ store, owner, run }) => {
  const captureId = randomUUID();
  store.put('capture', captureId, owner, { id: captureId, meetingId: run.id, startedAt: run.createdAt, consentVersion: 'live-analysis-v1' } satisfies CaptureSession);
  const chunk = (sequence: number, startMs: number, text: string): AudioChunk => ({ id: `${captureId}:microphone:${sequence}`, meetingId: run.id, captureId, source: 'microphone', sequence, startMs, endMs: startMs + 3000, audioHash: 'h', status: 'completed', text, measurements: measureWav(wav()), createdAt: Date.now(), model: 'stt' });
  store.put('audio_chunk', chunk(0, 4000, '첫 답변입니다.').id, owner, chunk(0, 4000, '첫 답변입니다.'));
  store.put('audio_chunk', chunk(1, 20000, '둘째 답변입니다.').id, owner, chunk(1, 20000, '둘째 답변입니다.'));
  const timed = { ...run, transcript: [
    { role: 'assistant' as const, text: '첫 질문입니다.', timestamp: run.createdAt / 1000 + 1, duration: 2 },
    { role: 'user' as const, text: 'Tavus가 들은 내 답변 (사용 안 함)', timestamp: run.createdAt / 1000 + 4, duration: 3 },
    { role: 'assistant' as const, text: '둘째 질문입니다.', timestamp: run.createdAt / 1000 + 15, duration: 2 },
    { role: 'assistant' as const, text: '시각 없는 질문입니다.' },
  ] };
  store.put('meeting', run.id, owner, timed);
  const data = await analysisSnapshot(store, owner, timed);
  assert.deepEqual(data.sources, { candidate: 'live', interviewer: 'tavus' });
  assert.deepEqual(data.segments.map(s => [s.role, s.startMs]), [['interviewer', 1000], ['candidate', 4000], ['interviewer', 15000], ['candidate', 20000], ['interviewer', null]]);
  assert.equal(data.segments.some(s => s.text.includes('사용 안 함')), false);
  assert.equal(data.exchanges.length, 3); assert.deepEqual(data.exchanges[1].questionIds.length, 1); assert.deepEqual(data.exchanges[1].answerIds, [`${captureId}:microphone:1`]);
}));

// ---- Judge harness: admin prompt settings, refine pass, provider fallbacks, video notes ----
const session = (run: MeetingRun, startOffsetMs = 1_000): NonverbalUpload => ({
  schemaVersion: 1, sessionId: 'nv-1', meetingId: run.id, rubricVersion: '0.1.0', status: 'succeeded',
  clock: { unit: 'epoch-ms', startedAt: run.createdAt + startOffsetMs, endedAt: run.createdAt + startOffsetMs + 60_000 },
  quality: { frames: 900, meanFps: 15, lowFps: false, faceDetectedRatio: 0.97, poseDetectedRatio: 0.9, missingSpans: [], droppedEvents: 0 },
  metrics: { screenGazeRatio: 0.72, smileRatio: 0.1, blinkPerMin: 14 },
  events: [{ id: 'e1', ruleId: 'gaze_away', direction: 'left', startMs: run.createdAt + 2_500, endMs: run.createdAt + 9_800, severity: 'improve', measures: { yawDeg: 31.2, handsInContact: 0 }, knownRatio: 0.95 },
    { id: 'e2', ruleId: 'hand_face_contact', subtype: 'chin_rest', startMs: run.createdAt + 40_000, endMs: run.createdAt + 43_000, severity: 'caution', measures: {}, knownRatio: 1 }],
});
test('extractJson tolerates code fences, prose and trailing text; promptVersion is a stable content hash', () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('Sure. {"a":"x}y","b":{"c":[1,2]}} trailing'), { a: 'x}y', b: { c: [1, 2] } });
  assert.equal(extractJson('no json here'), undefined); assert.equal(extractJson('{"broken":'), undefined);
  const defaults = defaultPromptSettings(); assert.equal(defaults.judgeInstructions, JUDGE_INSTRUCTIONS);
  assert.equal(promptVersion(defaults), promptVersion(defaultPromptSettings())); assert.match(promptVersion(defaults), /^[a-f0-9]{12}$/);
  assert.notEqual(promptVersion({ ...defaults, noteThresholds: { ...defaults.noteThresholds, fastRate: 7 } }), promptVersion(defaults));
  assert.equal(promptVersion({ ...defaults, refineInstructions: 'x' }), promptVersion(defaults), 'refine text is irrelevant while the pass is off');
});
test('uploaded nonverbal sessions convert epoch times to the meeting axis and become video notes attributed to answers', () => {
  const createdAt = 1_700_000_000_000, run = { id: 'm', createdAt } as MeetingRun, record = nonverbalRecord(session(run), run.id, createdAt, 5);
  assert.equal(record.startMs, 1000); assert.equal(record.endMs, 61_000); assert.equal(record.events[0].startMs, 2500); assert.equal(record.events[0].label, '시선 이탈 지속'); assert.equal(record.events[0].detail, '왼쪽');
  assert.equal(record.events[1].detail, '턱 괴기'); assert.equal(JSON.stringify(record).includes('captureIds'), false);
  const metrics = [exchangeMetrics({ id: 'q-a', questionIds: [], answerIds: ['a'] }, 0, [{ id: 'a', role: 'candidate', text: '답변', startMs: 2000, endMs: 12_000, source: 'live' }], [])];
  const notes = buildVideoNotes([record], metrics);
  assert.equal(notes.length, 3); assert.ok(notes.every(n => n.channel === 'video'));
  const gaze = notes.find(n => n.pattern === 'gaze_away')!; assert.equal(gaze.index, 0); assert.match(gaze.text, /^답변 1 중 0:02~0:09: 시선 이탈 지속 7.3초 \(왼쪽\) · 개선 필요 \[영상\]$/);
  const chin = notes.find(n => n.pattern === 'hand_face_contact')!; assert.equal(chin.index, -1); assert.match(chin.text, /답변 구간 밖/);
  assert.match(notes.find(n => n.pattern === 'video_summary')!.text, /화면 응시 72%/);
  assert.equal(buildVideoNotes([record], metrics, { ...defaultPromptSettings().noteThresholds, videoMinDurationS: 5 }).filter(n => n.pattern !== 'video_summary').length, 1);
  assert.equal(buildVideoNotes([{ ...record, status: 'unavailable' }], metrics).length, 0);
});
test('admin prompt settings sit behind the admin password, are versioned and drive the judge prompt, model and refine pass', async () => fixture(async ({ request, judge, calls }) => {
  assert.equal((await request('/api/admin/prompts')).status, 403, 'password required even to read');
  assert.equal((await request('/api/admin/prompts', { headers: { 'x-admin-key': 'nope' } })).status, 403);
  const initial = await request('/api/admin/prompts', { headers: { 'x-admin-key': '1234' } }); assert.equal(initial.status, 200, 'dev default password');
  const payload = initial.body as { settings: PromptSettings; defaults: { judgeInstructions: string }; admin: { required: boolean; allowed: boolean } };
  assert.equal(payload.settings.judgeInstructions, JUDGE_INSTRUCTIONS); assert.deepEqual(payload.admin, { required: true, allowed: true }); assert.equal(payload.settings.updatedAt, 0);
  assert.equal(JSON.stringify(initial.body).includes('synthetic-judge-key'), false);
  process.env.ADMIN_KEY = 'synthetic-admin';
  assert.equal((await request('/api/admin/prompts', { headers: { 'x-admin-key': '1234' } })).status, 403, 'an explicit ADMIN_KEY replaces the dev default');
  const custom = { ...payload.settings, judgeInstructions: `${JUDGE_INSTRUCTIONS}\nCustom rule: 항상 존댓말로 쓴다.`, judgeModel: 'qwen4-max', refineEnabled: true };
  assert.equal((await request('/api/admin/prompts', { method: 'PUT', json: custom })).status, 403);
  assert.equal((await request('/api/admin/prompts', { method: 'PUT', json: custom, headers: { 'x-admin-key': 'wrong' } })).status, 403);
  assert.equal((await request('/api/admin/prompts', { method: 'PUT', json: { ...custom, judgeInstructions: 'short' }, headers: { 'x-admin-key': 'synthetic-admin' } })).status, 400);
  const saved = await request('/api/admin/prompts', { method: 'PUT', json: custom, headers: { 'x-admin-key': 'synthetic-admin' } });
  assert.equal(saved.status, 200); const settings = (saved.body as { settings: PromptSettings }).settings;
  assert.notEqual(settings.version, payload.settings.version); assert.ok(settings.updatedAt > 0);
  const snapshot = (await request('/analysis')).body as AnalysisSnapshot;
  assert.deepEqual(snapshot.prompts, { version: settings.version, refineEnabled: true, includeVideoNotes: true, model: 'qwen4-max', sttProvider: 'worker', audioNotesSource: 'rules', omniModel: 'qwen3.8-omni-flash', keepAnswerAudio: false, judgeContext: { basics: true, posting: true, items: true, documents: true, maxChars: 12000 } });
  const result = await request('/analysis/judge', { method: 'POST', json: { consent: true, snapshotHash: snapshot.snapshotHash } });
  assert.equal(result.status, 200); const report = result.body as JudgeReport;
  assert.equal(calls.judge, 2, 'judge + refine'); assert.ok(judge.systems[0].startsWith(custom.judgeInstructions)); assert.ok(judge.systems[1].startsWith(settings.refineInstructions)); assert.deepEqual(judge.models, ['qwen4-max', 'qwen4-max']);
  assert.equal(report.promptVersion, settings.version); assert.equal(report.refined, true); assert.equal(report.model, 'qwen4-max');
  assert.match(report.output!.summary, /다듬은 문장입니다\.$/); assert.equal(report.draft!.summary.includes('다듬은'), false);
  // Editing the harness marks the report stale; the next judgement keeps the previous one in history.
  const edited = await request('/api/admin/prompts', { method: 'PUT', json: { ...custom, refineEnabled: false, noteThresholds: { ...custom.noteThresholds, fastRate: 7 } }, headers: { 'x-admin-key': 'synthetic-admin' } });
  assert.equal(edited.status, 200);
  const stale = (await request('/analysis')).body as AnalysisSnapshot; assert.equal(stale.reportStale, true);
  assert.equal((await request('/analysis/judge', { method: 'POST', json: { consent: true, snapshotHash: snapshot.snapshotHash } })).status, 409);
  const again = await request('/analysis/judge', { method: 'POST', json: { consent: true, snapshotHash: stale.snapshotHash } });
  assert.equal(again.status, 200); assert.equal(calls.judge, 3); assert.equal((again.body as JudgeReport).refined, undefined);
  const latest = (await request('/analysis')).body as AnalysisSnapshot;
  assert.equal(latest.history.length, 1); assert.equal(latest.history[0].promptVersion, settings.version); assert.equal('output' in latest.history[0], false);
  const old = await request(`/analysis/reports/${latest.history[0].startedAt}`); assert.equal(old.status, 200); assert.equal((old.body as JudgeReport).output!.summary, report.output!.summary);
  assert.equal((await request('/api/admin/prompts/reset', { method: 'POST', json: {} })).status, 403);
  const reset = await request('/api/admin/prompts/reset', { method: 'POST', json: {}, headers: { 'x-admin-key': 'synthetic-admin' } });
  assert.equal((reset.body as { settings: PromptSettings }).settings.version, payload.settings.version);
  process.env.NODE_ENV = 'production'; delete process.env.ADMIN_KEY;
  assert.equal((await request('/api/admin/prompts', { method: 'PUT', json: custom, headers: { 'x-admin-key': '1234' } })).status, 403, 'production has no default password');
  assert.equal((await request('/api/admin/prompts', { headers: { 'x-admin-key': '1234' } })).status, 403);
}));
test('judge falls back to json_object when json_schema is rejected, reads fenced JSON and surfaces a provider hint on failure', async () => fixture(async ({ request, judge, calls }) => {
  judge.reject = 1; judge.fence = true;
  const snapshot = (await request('/analysis')).body as AnalysisSnapshot;
  const result = await request('/analysis/judge', { method: 'POST', json: { consent: true, snapshotHash: snapshot.snapshotHash } });
  assert.equal(result.status, 200); assert.equal(calls.judge, 2); assert.deepEqual(judge.formats, ['json_schema', 'json_object']);
  assert.match(judge.systems[1], /JSON Schema/); assert.equal((result.body as JudgeReport).status, 'completed');
  judge.reject = 2; const nextSnapshot = (await request('/analysis')).body as AnalysisSnapshot;
  // Force a new judgement: the previous one is complete, so change the transcript settings by a threshold edit.
  await request('/api/admin/prompts', { method: 'PUT', json: { ...defaultPromptSettings(), noteThresholds: { ...defaultPromptSettings().noteThresholds, slowRate: 3 } }, headers: { 'x-admin-key': '1234' } });
  const changed = (await request('/analysis')).body as AnalysisSnapshot; assert.notEqual(changed.snapshotHash, nextSnapshot.snapshotHash);
  const failed = await request('/analysis/judge', { method: 'POST', json: { consent: true, snapshotHash: changed.snapshotHash } });
  assert.equal(failed.status, 502); assert.match((failed.body as JudgeReport).error!, /provider: response_format\.type json_schema is not supported by \[key\]/);
}));
test('nonverbal session upload is validated, time-converted, included in notes and judge input, and deleted with the meeting', async () => fixture(async ({ request, run, judge, store, owner }) => {
  assert.equal((await request('/analysis/nonverbal', { method: 'POST', json: { ...session(run), meetingId: randomUUID() } })).status, 400);
  assert.equal((await request('/analysis/nonverbal', { method: 'POST', json: session(run, 24 * 3_600_000) })).status, 400);
  assert.equal((await request('/analysis/nonverbal', { method: 'POST', json: { ...session(run), events: 'nope' } })).status, 400);
  assert.equal((await request('/analysis/nonverbal', { method: 'POST', json: session(run), other: true })).status, 404);
  const created = await request('/analysis/nonverbal', { method: 'POST', json: session(run) }); assert.equal(created.status, 201);
  assert.equal((await request('/analysis/nonverbal', { method: 'POST', json: session(run) })).status, 201, 'idempotent per sessionId');
  const snapshot = (await request('/analysis')).body as AnalysisSnapshot;
  assert.equal(snapshot.nonverbal.length, 1); assert.equal(snapshot.video.status, 'uploaded'); assert.equal(snapshot.video.events, 2);
  const video = snapshot.notes.filter(n => n.channel === 'video'); assert.equal(video.length, 3); assert.equal(video[0].t, 1000);
  const result = await request('/analysis/judge', { method: 'POST', json: { consent: true, snapshotHash: snapshot.snapshotHash } });
  assert.equal(result.status, 200); const report = result.body as JudgeReport;
  assert.ok(report.input!.notes!.some(n => n.channel === 'video')); assert.ok(report.input!.limitations.some(l => /video notes come from/.test(l)));
  assert.match(judge.systems[0], /channel "video"/);
  await request('/api/admin/prompts', { method: 'PUT', json: { ...defaultPromptSettings(), includeVideoNotes: false }, headers: { 'x-admin-key': '1234' } });
  const excluded = (await request('/analysis')).body as AnalysisSnapshot; assert.equal(excluded.notes.some(n => n.channel === 'video'), false); assert.equal(excluded.reportStale, true);
  store.put('meeting', run.id, owner, { ...run, state: 'ended' });
  assert.equal((await request('', { method: 'DELETE' })).status, 200); assert.equal(store.list('nonverbal_session', owner).length, 0); assert.equal(store.list('judge_history', owner).length, 0);
}));

// ---- Cloud STT providers, stored answer audio and omni (audio LLM) notes ----
const adminPut = (request: Parameters<Parameters<typeof fixture>[0]>[0]['request'], patch: Record<string, unknown>) =>
  request('/api/admin/prompts', { method: 'PUT', json: { ...defaultPromptSettings(), ...patch }, headers: { 'x-admin-key': '1234' } });
test('concatWav joins same-format PCM chunks with gaps, skips other formats and cuts at the limit', () => {
  const joined = concatWav([{ bytes: wav(.2, .4) }, { bytes: wav(.2, .4), gapMs: 100 }], 10)!;
  assert.equal(joined.seconds, 0.9); assert.equal(joined.truncated, false); assert.equal(measureWav(joined.wav).durationMs, 900);
  const cut = concatWav([{ bytes: wav(.2, .4) }, { bytes: wav(.2, .4), gapMs: 100 }], 0.5)!; assert.equal(cut.seconds, 0.5); assert.equal(cut.truncated, true);
  const other = wav(.2, .4); other.writeUInt32LE(16000, 24); other.writeUInt32LE(32000, 28);
  assert.equal(concatWav([{ bytes: wav(.2, .4) }, { bytes: other, gapMs: 0 }], 10)!.seconds, 0.4);
  assert.equal(concatWav([{ bytes: Buffer.from('nope') }], 10), undefined);
});
test('cloud transcription providers send input_audio to the omni endpoint and answer audio is kept when enabled', async () => fixture(async ({ request, calls, judge, run }) => {
  assert.equal((await adminPut(request, { sttProvider: 'qwen_asr', keepAnswerAudio: true })).status, 200);
  const config = (await request('/api/analysis/config')).body as { stt: { configured: boolean; model: string } };
  assert.equal(config.stt.model, 'qwen-audio-3.0-asr-flash (Qwen ASR)'); assert.equal(config.stt.configured, true);
  const captureId = randomUUID(); assert.equal((await request('/analysis/captures', { method: 'POST', json: { captureId, consent: true } })).status, 201);
  const first = await request(`/analysis/captures/${captureId}/audio?source=microphone&sequence=0&offsetMs=0`, { method: 'POST', raw: wav(.2, .4) });
  assert.equal(first.status, 200); const chunk = first.body as AudioChunk;
  assert.equal(calls.stt, 0); assert.equal(calls.audio, 1); assert.equal(chunk.text, segments[1].text); assert.equal(chunk.model, 'qwen-audio-3.0-asr-flash');
  assert.equal(chunk.asrEmotion, 'neutral'); assert.equal(chunk.audioStored, true); assert.equal(hasChunkAudio(run.id, chunk.id), true);
  assert.deepEqual((judge.audio[0].parameters as { asr_options: unknown }).asr_options, { language: 'ko', enable_itn: false }); assert.equal(((judge.audio[0].input as { messages: unknown[] }).messages).length, 1, 'no context yet, so no system message');
  await adminPut(request, { sttProvider: 'omni', sttCloudModel: 'qwen3.5-omni-flash', sttPrompt: 'Transcribe verbatim for the synthetic test, keep fillers.' });
  const second = await request(`/analysis/captures/${captureId}/audio?source=microphone&sequence=1&offsetMs=3000`, { method: 'POST', raw: wav(.2, .4) });
  assert.equal(second.status, 200); assert.equal((second.body as AudioChunk).model, 'qwen3.5-omni-flash'); assert.equal((second.body as AudioChunk).audioStored, undefined, 'keepAnswerAudio off again');
  const omniBody = judge.audio[1] as { model: string; modalities: string[]; messages: { role: string; content: unknown }[] };
  assert.equal(omniBody.model, 'qwen3.5-omni-flash'); assert.deepEqual(omniBody.modalities, ['text']); assert.equal(omniBody.messages[0].content, 'Transcribe verbatim for the synthetic test, keep fillers.');
  const snapshot = (await request('/analysis')).body as AnalysisSnapshot;
  assert.equal(snapshot.audioStored, 1); assert.equal(snapshot.configured.omni, true); assert.equal(snapshot.prompts.sttProvider, 'omni');
  delete process.env.JUDGE_API_KEY;
  assert.equal(((await request('/analysis')).body as AnalysisSnapshot).configured.stt, false, 'cloud STT needs the omni/judge key');
}));
test('omni notes are generated from stored answer audio, cached by key, and replace or join rule notes for the judge', async () => fixture(async ({ request, calls, judge, store, owner, run }) => {
  await adminPut(request, { audioNotesSource: 'omni' });
  const captureId = randomUUID(); await request('/analysis/captures', { method: 'POST', json: { captureId, consent: true } });
  for (const [sequence, offsetMs] of [[0, 0], [1, 2000]]) assert.equal((await request(`/analysis/captures/${captureId}/audio?source=microphone&sequence=${sequence}&offsetMs=${offsetMs}`, { method: 'POST', raw: wav(.2, .4) })).status, 200);
  assert.equal((await request('/analysis/omni-notes', { method: 'POST', json: { consent: true } })).status, 409, 'capture still open');
  await request(`/analysis/captures/${captureId}/stop`, { method: 'POST', json: {} });
  const generated = await request('/analysis/omni-notes', { method: 'POST', json: { consent: true } });
  assert.equal(generated.status, 200); const set = generated.body as OmniNoteSet;
  assert.equal(set.answers, 1); assert.equal(set.notes.length, 2); assert.ok(set.notes.every(n => n.channel === 'omni' && n.pattern === 'omni' && / \[음성 LLM\]$/.test(n.text)));
  const firstChunk = (store.list<AudioChunk>('audio_chunk', owner)).sort((a, b) => a.startMs - b.startMs)[0];
  assert.equal(set.notes[0].t, firstChunk.startMs + 500, 'offset inside the answer is placed on the meeting axis'); assert.match(set.notes[0].text, /^답변 1 \(\d+:\d\d\): 첫 문장 시작 전 짧은 망설임 · 주의/); assert.equal(calls.audio, 1);
  const notesCall = judge.audio[0] as { messages: { content: { type: string; text?: string }[] }[] };
  assert.ok(notesCall.messages[1].content.some(p => p.type === 'text' && /answer 1 of the candidate, 1\.8 seconds/.test(p.text || '')));
  const snapshot = (await request('/analysis')).body as AnalysisSnapshot;
  assert.equal(snapshot.omniNotes?.key, set.key); assert.equal(snapshot.omniNotesCurrent, true);
  assert.equal(((await request('/analysis/omni-notes', { method: 'POST', json: { consent: true } })).body as OmniNoteSet).createdAt, set.createdAt, 'cached'); assert.equal(calls.audio, 1);
  const result = await request('/analysis/judge', { method: 'POST', json: { consent: true, snapshotHash: snapshot.snapshotHash } });
  assert.equal(result.status, 200); const report = result.body as JudgeReport;
  assert.equal(report.input!.notes!.filter(n => n.channel === 'omni').length, 2); assert.equal(report.input!.notes!.some(n => n.channel === undefined || n.channel === 'audio'), false, 'rule audio notes excluded');
  assert.ok(report.input!.limitations.some(l => /impressions of the audio model/.test(l))); assert.equal(calls.audio, 1, 'cached notes reused by the judge');
  await adminPut(request, { audioNotesSource: 'both' });
  const stale = (await request('/analysis')).body as AnalysisSnapshot; assert.equal(stale.reportStale, true); assert.equal(stale.omniNotesCurrent, true);
  const again = (await request('/analysis/judge', { method: 'POST', json: { consent: true, snapshotHash: stale.snapshotHash } })).body as JudgeReport;
  assert.equal(again.input!.notes!.filter(n => n.channel === 'omni').length, 2); assert.equal(calls.audio, 1);
  await adminPut(request, { audioNotesSource: 'omni', omniNotesPrompt: 'Different prompt for the synthetic test, return notes JSON.' });
  assert.equal(((await request('/analysis')).body as AnalysisSnapshot).omniNotesCurrent, false, 'prompt change invalidates the cache');
  delete process.env.JUDGE_API_KEY;
  assert.equal((await request('/analysis/omni-notes', { method: 'POST', json: { consent: true, force: true } })).status, 503);
  process.env.JUDGE_API_KEY = 'synthetic-judge-key';
  store.put('meeting', run.id, owner, { ...run, state: 'ended' });
  assert.equal((await request('', { method: 'DELETE' })).status, 200);
  assert.equal(store.list('omni_notes', owner).length, 0); assert.equal(hasChunkAudio(run.id, `${captureId}:microphone:0`), false, 'audio files deleted with the meeting');
}));
test('omni notes need stored audio; the rules-only default keeps the pipeline unchanged', async () => fixture(async ({ request, calls }) => {
  const captureId = randomUUID(); await request('/analysis/captures', { method: 'POST', json: { captureId, consent: true } });
  await request(`/analysis/captures/${captureId}/audio?source=microphone&sequence=0&offsetMs=0`, { method: 'POST', raw: wav(.2, .4) });
  await request(`/analysis/captures/${captureId}/stop`, { method: 'POST', json: {} });
  const missing = await request('/analysis/omni-notes', { method: 'POST', json: { consent: true } });
  assert.equal(missing.status, 400); assert.match((missing.body as { error: string }).error, /저장된 답변 오디오가 없습니다/);
  const snapshot = (await request('/analysis')).body as AnalysisSnapshot;
  assert.equal(snapshot.audioStored, 0); assert.equal(snapshot.omniNotes, null); assert.equal(snapshot.prompts.audioNotesSource, 'rules'); assert.equal(calls.audio, 0);
}));

test('the judge receives the candidate preparation (basics, posting, experiences, document excerpts) as context, capped and switchable', async () => fixture(async ({ request, judge, store, owner, run }) => {
  const docId = randomUUID();
  store.put('document', docId, owner, { id: docId, name: '자기소개서.pdf', type: 'pdf', text: `${'캐시 설계 경험. '.repeat(400)}끝`, segments: [], included: true, createdAt: Date.now() });
  const setup = structuredClone(run.setup); setup.posting = '백엔드 개발자: 대규모 트래픽 경험 우대'; setup.documentIds = [docId];
  setup.items = [{ id: randomUUID(), title: '캐시 설계', summary: '지연 20% 감소', quote: '캐시를 설계했습니다.', probePoints: ['본인의 기여'], priority: 'must', sourceDoc: docId }, { id: randomUUID(), title: '제외 항목', summary: '', quote: '빼 주세요', probePoints: [], priority: 'exclude' }];
  store.put('meeting', run.id, owner, { ...run, setup });
  await adminPut(request, { judgeContextMaxChars: 1000 });
  const snapshot = (await request('/analysis')).body as AnalysisSnapshot;
  const result = await request('/analysis/judge', { method: 'POST', json: { consent: true, snapshotHash: snapshot.snapshotHash } });
  assert.equal(result.status, 200); const report = result.body as JudgeReport;
  const context = report.input!.context!;
  assert.equal(context.participant?.name, '합성 지원자'); assert.equal(context.participant?.role, '합성 개발자'); assert.equal(context.posting, '백엔드 개발자: 대규모 트래픽 경험 우대');
  assert.equal(context.items?.length, 1, 'excluded experiences are dropped'); assert.equal(context.items?.[0].source, '자기소개서.pdf');
  assert.equal(context.documents?.length, 1); assert.equal(context.documents?.[0].text.length, 1000); assert.equal(context.documents?.[0].truncated, true); assert.ok(context.documents![0].chars > 1000);
  assert.ok(report.input!.limitations.some(l => /truncated/.test(l)));
  assert.match(judge.systems[0], /`context`/);
  await adminPut(request, { judgeContextBasics: false, judgeContextPosting: false, judgeContextItems: false, judgeContextDocuments: false });
  const stale = (await request('/analysis')).body as AnalysisSnapshot; assert.equal(stale.reportStale, true, 'context switches are part of the prompt version');
  const again = (await request('/analysis/judge', { method: 'POST', json: { consent: true, snapshotHash: stale.snapshotHash } })).body as JudgeReport;
  assert.deepEqual(again.input!.context, {});
}));

test('a pause split across a chunk boundary (trailing + leading silence) still counts as one pause', () => {
  const m = (leadingSilenceMs: number, trailingSilenceMs: number, durationMs = 2000) => ({ durationMs, voicedMs: durationMs - leadingSilenceMs - trailingSilenceMs, rmsDbfs: -20, clippingFraction: 0, longestSilenceMs: Math.max(leadingSilenceMs, trailingSilenceMs), leadingSilenceMs, trailingSilenceMs });
  const chunk = (id: string, startMs: number, measurements: ReturnType<typeof m>): AudioChunk => ({ id, meetingId: 'm', captureId: 'c', source: 'microphone', sequence: 0, startMs, endMs: startMs + measurements.durationMs, audioHash: 'h', status: 'completed', text: '답변', measurements, createdAt: 0, model: 'x' });
  const chunks = [chunk('c0', 0, m(0, 650)), chunk('c1', 2000, m(950, 0))];  // 650 ms + 0 ms gap + 950 ms = 1.6 s of silence
  const segments: AnalysisSegment[] = chunks.map(c => ({ id: c.id, role: 'candidate', text: c.text, startMs: c.startMs, endMs: c.endMs, source: 'live' }));
  const metrics = exchangeMetrics({ id: 'q', questionIds: [], answerIds: ['c0', 'c1'] }, 0, segments, chunks);
  assert.equal(metrics.pausesOver1s, 1); assert.equal(metrics.longestPauseS, 1.6);
  assert.equal(exchangeMetrics({ id: 'q', questionIds: [], answerIds: ['c0', 'c1'] }, 0, segments, [chunks[0], { ...chunks[1], captureId: 'other' }]).pausesOver1s, 0, 'never across captures');
});

test('repairs duplicates and unsupported scores but leaves missing turns for the LLM', () => {
  const three: AnalysisSegment[] = [segments[0], segments[1], { id: 'answer-2', role: 'candidate', text: '추가로 테스트도 작성했습니다.', startMs: 4500, endMs: 6000, source: 'live' }];
  const sloppy = verdict(three); sloppy.questions[0].answerIds = ['answer-1', 'answer-1', 'question-1'];  // forgot answer-2, duplicated, wrong role
  sloppy.questions[0].clarity = { status: 'assessed', score: 4, reason: '명료함', evidence: [] };
  sloppy.priorities = [{ issue: '근거 없는 지적', observation: 'x', impact: 'y', suggestion: 'z', drill: '', nextTarget: '', evidence: [{ t: 999999, note: '없는 메모' }] }];
  const { output, repairs } = repairJudgeOutput(sloppy, three, []);
  assert.throws(() => validateJudgeOutput(output, three, []), /Incomplete transcript coverage/);
  const fixed = validateJudgeOutput(output, three.slice(0, 2), []);
  assert.deepEqual(fixed.questions[0].answerIds, ['answer-1']); assert.equal(fixed.questions[0].clarity.status, 'insufficient_evidence'); assert.equal(fixed.priorities.length, 0);
  assert.ok(repairs.some(r => /duplicate/.test(r)) && repairs.some(r => /wrong role/.test(r)) && repairs.some(r => /downgraded/.test(r)) && repairs.some(r => /dropped \(no note evidence\)/.test(r)), repairs.join('; '));
  assert.equal(repairJudgeOutput({ nonsense: true }, three).repairs.length, 0, 'schema failures are left to the validator');
  assert.deepEqual(repairJudgeOutput(verdict(), segments).repairs, [], 'a clean output needs no repair');
});

test('with timed interviewer turns, a long thinking pause does not split an answer; without them it still does', () => {
  const a = (id: string, startMs: number): AnalysisSegment => ({ id, role: 'candidate', text: '답변입니다.', startMs, endMs: startMs + 3000, source: 'live' });
  const q = (id: string, startMs: number): AnalysisSegment => ({ id, role: 'interviewer', text: '질문입니다.', startMs, endMs: startMs + 2000, source: 'tavus' });
  const timed = groupExchanges([q('q1', 0), a('a1', 3000), a('a2', 10_000), q('q2', 15_000), a('a3', 18_000)]);  // 4 s pause between a1 and a2
  assert.equal(timed.length, 2); assert.deepEqual(timed[0].answerIds, ['a1', 'a2']); assert.deepEqual(timed[1].answerIds, ['a3']);
  assert.equal(groupExchanges([a('a1', 3000), a('a2', 10_000)]).length, 2, 'microphone-only capture still splits at the pause');
  assert.equal(groupExchanges([{ ...q('q1', 0), startMs: null, endMs: null }, a('a1', 3000), a('a2', 10_000)]).length, 2, 'untimed questions do not count');
});

test('one final paragraph per evidence version requires an ended meeting, consent and the owner, and keeps upstream failures retryable', async () => fixture(async ({run,request,store,owner,calls,badJudge})=>{
  const post=(key:string, retry=false, consent=true)=>request('/analysis/final-feedback',{method:'POST',json:{key,retry,consent}});
  assert.equal((await post('a'.repeat(64))).status,409);
  run.state='ended';run.endedAt=Date.now()-60000;store.put('meeting',run.id,owner,run);
  const state=async ()=>(await request('/analysis')).body as AnalysisSnapshot;
  const final=(await state()).finalFeedback!;
  assert.equal(final.status,'ready');
  assert.equal((await post(final.key,false,false)).status,400);
  assert.equal((await request('/analysis/final-feedback',{method:'POST',json:{key:final.key,consent:true},other:true})).status,404);
  await Promise.all([post(final.key),post(final.key)]);
  assert.equal(calls.judge,1);
  assert.match((await state()).finalFeedback!.paragraph!,/기여/);
  assert.equal((await post(final.key)).status,200);assert.equal(calls.judge,1);
  run.transcript.push({role:'user',text:'두 번째 합성 답변입니다.'});store.put('meeting',run.id,owner,run);
  const renewed=(await state()).finalFeedback!;
  assert.notEqual(renewed.key,final.key);assert.equal(renewed.paragraph,undefined);
  assert.equal((await post(final.key)).status,409);
  badJudge(); await post(renewed.key);assert.equal((await state()).finalFeedback!.status,'failed');
  assert.equal((await post(renewed.key)).status,409);assert.equal(calls.judge,2);
  await post(renewed.key,true);assert.equal(calls.judge,3);
}));

test('capture and camera upload normalize a shared browser clock and isolate it from a different page', async () => fixture(async ({request,run,store,owner})=>{
  const clock={id:randomUUID(),clientEpochMs:Date.now()+90000};
  const capture=(await request('/analysis/captures',{method:'POST',json:{captureId:randomUUID(),consent:true,clock}})).body as CaptureSession;
  assert.deepEqual(capture.clock,clock);
  const start=capture.startedAt-run.createdAt+2000;
  const row:AudioChunk={id:'answer',meetingId:run.id,captureId:capture.id,source:'microphone',sequence:0,startMs:start,endMs:start+900,
    audioHash:'h',status:'completed',text:'음, 그 결과를 확인했어요.',words:[{word:'음',start:.2,end:.4},{word:'그 결과를 확인했어요.',start:.5,end:.8}],
    measurements:measureWav(wav(.2,.9)),createdAt:Date.now(),model:'test'};
  store.put('audio_chunk',row.id,owner,row);
  const video={...session(run),clock:{id:clock.id,unit:'epoch-ms',startedAt:clock.clientEpochMs,endedAt:clock.clientEpochMs+4000},events:[],
    gazeSpans:[{startMs:clock.clientEpochMs+1950,endMs:clock.clientEpochMs+2900}]};
  assert.equal((await request('/analysis/nonverbal',{method:'POST',json:video})).status,201);
  const snapshot=(await request('/analysis')).body as AnalysisSnapshot;
  assert.equal(snapshot.notes.find(n=>n.channel==='audiovisual')?.t,start+200);
  assert.equal((await request('/analysis/nonverbal',{method:'POST',json:{...video,clock:{...video.clock,id:randomUUID()}}})).status,201);
  assert.equal(((await request('/analysis')).body as AnalysisSnapshot).notes.filter(n=>n.channel==='audiovisual').length,0);
}));
test('worker word estimates survive transcription and an incompatible optional word payload preserves the plain transcript', async()=>{
  const prev=process.env.STT_API_KEY;process.env.STT_API_KEY='synthetic';
  try {
    const word={word:'음',start:.25,end:.55,probability:.9};
    const adapter=(words:unknown)=>new InterviewAI(async()=>Response.json({text:'음',words}));
    assert.deepEqual((await adapter([word]).transcribe(wav(),'ko','')).words,[word]);
    const old=await adapter({unexpected:true}).transcribe(wav(),'ko','');
    assert.equal(old.text,'음');assert.equal(old.words,undefined);
  } finally { if(prev===undefined)delete process.env.STT_API_KEY;else process.env.STT_API_KEY=prev; }
});


test('GPT-6.2 Sol gets only max_completion_tokens on final and structured requests, including legacy limit overrides', async () => fixture(async () => {
  process.env.JUDGE_REQUEST_EXTRA = JSON.stringify({ max_tokens: 2500 });
  const ai = new InterviewAI(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, 'gpt-6.2-sol');
    assert.equal(body.max_completion_tokens, 2500);
    assert.ok(!('max_tokens' in body));
    const content = body.stream ? '합성 답변의 근거가 구체적입니다.' : JSON.stringify(verdict(JSON.parse(body.messages[1].content).segments));
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
  });
  assert.match(await ai.finalParagraph('합성 지침', {}, 'gpt-6.2-sol'), /합성 답변/);
  const result = await ai.judge(defaultSetup(), segments, [], [], [], [], { model: 'gpt-6.2-sol' });
  assert.equal(result.output.questions.length, 1);
}));

test('a truncated Sol report retries once with more room and restores compact transcript IDs in every citation', async () => fixture(async () => {
  const full = Array.from({ length: 40 }, (_, i) => ({ ...segments[i ? 1 : 0], id: randomUUID() }));
  const budgets: number[] = [];
  const ai = new InterviewAI(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    budgets.push(body.max_completion_tokens);
    const rows = JSON.parse(body.messages[1].content).segments as AnalysisSegment[];
    assert.equal(rows.at(-1)?.id, 's40');
    return Response.json({ choices: [budgets.length === 1
      ? { finish_reason: 'length', message: { content: '{' } }
      : { finish_reason: 'stop', message: { content: JSON.stringify(verdict(rows)) } }] });
  });
  const result = await ai.judge(defaultSetup(), full, [], [], [], [], { model: 'gpt-6.2-sol' });
  assert.equal(budgets.length, 2);
  assert.ok(budgets[0] > 8000 && budgets[1] > budgets[0]);
  assert.deepEqual(result.output.questions[0].answerIds, full.slice(1).map(s => s.id));
  assert.equal(validateJudgeOutput(result.output, full).questions[0].clarity.evidence[0].segmentId, full[1].id);
}));

test('missing transcript assignments are requested from the model and an explicit output cap is respected', async () => fixture(async () => {
  process.env.JUDGE_REQUEST_EXTRA = JSON.stringify({ max_completion_tokens: 2500 });
  let calls = 0;
  const extra = { ...segments[1], id: 'extra' }, rows = [...segments, extra];
  const ai = new InterviewAI(async (_url, init) => {
    const body = JSON.parse(String(init?.body)); calls++;
    assert.equal(body.max_completion_tokens, 2500);
    const sent = JSON.parse(body.messages[1].content).segments as AnalysisSegment[];
    assert.deepEqual(sent.map(s => s.id), ['s1', 's2', 's3']);
    const output = verdict(sent.slice(0, 2));
    if (calls === 1) return Response.json({ choices: [{ finish_reason:'stop', message:{ content: JSON.stringify(output) } }] });
    assert.match(body.messages[0].content, /missed these IDs.*s3/);
    const schema = body.response_format.json_schema.schema;
    assert.deepEqual(schema.properties.turnBySegment.required, ['s1','s2','s3']);
    assert.ok(!schema.properties.questions.items.properties.answerIds);
    const content = JSON.stringify({ ...output, turnBySegment: { s1:'q1', s2:'q1', s3:'q1' } });
    return Response.json({ choices: [{ finish_reason:'stop', message:{ content } }] });
  });
  const result = await ai.judge(defaultSetup(), rows, [], [], [], [], { model: 'gpt-6.2-sol' });
  assert.equal(calls, 2); assert.deepEqual(result.output.questions[0].answerIds, ['answer-1','extra']);
  assert.equal(validateJudgeOutput(result.output, rows).questions[0].clarity.evidence[0].segmentId, 'answer-1');
}));

test('a 13-part interview with four omissions restores all three model-selected turns and original citations', async () => fixture(async () => {
  const capture = randomUUID();
  const rows = Array.from({length: 13}, (_, i) => ({
    ...segments[[0, 5, 9].includes(i) ? 0 : 1], id: capture + ':microphone:' + (i + 1),
  }));
  let calls = 0;
  const ai = new InterviewAI(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const sent = JSON.parse(body.messages[1].content).segments as AnalysisSegment[];
    const groups = [sent.slice(0, 5), sent.slice(5, 9), sent.slice(9)];
    const output = verdict(sent);
    const missing = ['s4','s8','s9','s13'];
    output.questions = groups.map((group, i) => ({
      ...verdict(group.filter(s => !missing.includes(s.id))).questions[0], id: 'q' + (i + 1),
    }));
    if (++calls === 1) return Response.json({ choices: [{ message: { content: JSON.stringify(output) } }] });
    assert.match(body.messages[0].content, /s4, s8, s9, s13/);
    const questions = output.questions.map(q => {
      const { questionIds, answerIds, ...turn } = q;
      assert.ok(questionIds.length && answerIds.length);
      return turn;
    });
    const turnBySegment = Object.fromEntries(groups.flatMap((group, i) => group.map(s => [s.id, questions[i].id])));
    return Response.json({ choices: [{ message: { content: JSON.stringify({ ...output, questions, turnBySegment }) } }] });
  });
  const result = await ai.judge(defaultSetup(), rows, [], []);
  assert.equal(calls, 2);
  const report = validateJudgeOutput(result.output, rows);
  assert.deepEqual(report.questions.flatMap(q => [...q.questionIds, ...q.answerIds]), rows.map(s => s.id));
  assert.deepEqual(report.questions.map(q => q.clarity.evidence[0].segmentId), [rows[1].id, rows[6].id, rows[10].id]);
}));

test('a short transcript retry cannot score missing assignments, unknown turns or fabricated evidence', async () => fixture(async () => {
  const rows = [...segments, { ...segments[1], id: randomUUID() + ':microphone:4' }];
  for (const scenario of ['missing','unknown','fabricated']) {
    let calls = 0;
    const ai = new InterviewAI(async (_url, init) => {
      const sent = JSON.parse(JSON.parse(String(init?.body)).messages[1].content).segments;
      const output = verdict(sent.slice(0, 2));
      const turnBySegment = { s1:'q1', s2:'q1', ...(scenario === 'missing' ? {} : { s3:scenario === 'unknown' ? 'q2' : 'q1' }) };
      if (++calls === 2 && scenario === 'fabricated') output.questions[0].clarity.evidence[0].quote = '없는 발언';
      const content = JSON.stringify(calls === 1 ? output : { ...output, turnBySegment });
      return Response.json({ choices: [{ finish_reason:'stop', message:{ content } }] });
    });
    await assert.rejects(ai.judge(defaultSetup(), rows, [], []), (error: Error) => {
      assert.match(error.message, /저장된 전사/);
      assert.doesNotMatch(error.message, /microphone|turnBySegment/);
      return true;
    });
    assert.equal(calls, 2);
  }
}));

test('admin archive reads shared interviews across visitors without exposing judge inputs or starting new evaluations', async () => fixture(async ({ request, owner, run, store, calls }) => {
  const archive = '/api/admin/interviews', headers = { 'x-admin-key': '1234' };
  const shared = { consent: 'interview-archive-v1' };
  assert.equal((await request(archive)).status, 403);
  assert.equal((await request(archive + '/' + run.id, { headers })).status, 404);
  assert.equal((await request('/archive-consent', { method: 'PUT', json: shared, other: true })).status, 404);
  const permission = await request('/archive-consent', { method: 'PUT', json: shared });
  assert.equal(permission.status, 200);
  const snapshot = (await request('/analysis')).body as AnalysisSnapshot;
  const judge = await request('/analysis/judge', { method: 'POST', json: { consent: true, snapshotHash: snapshot.snapshotHash } });
  assert.equal(judge.status, 200);
  store.put('final_feedback', run.id, owner, { meetingId: run.id, status: 'completed', paragraph: '합성 한 문단 피드백' });
  const secondId = randomUUID();
  store.put('meeting', secondId, 'b'.repeat(64), { ...run, archiveConsent: 'interview-archive-v1', id: secondId, setup: { ...run.setup, participantName: '다른 합성 참가자' }, transcript: [] });
  const page = (await request(archive, { headers })).body as import('../shared/interview-archive').ArchivePage;
  assert.deepEqual(new Set(page.interviews.map(i => i.id)), new Set([run.id, secondId]));
  assert.ok(!JSON.stringify(page).includes(segments[1].text));
  const search = (await request(archive + '?search=' + encodeURIComponent('다른 합성'), { headers })).body as typeof page;
  assert.deepEqual(search.interviews.map(i => i.id), [secondId]);
  const judgesBeforeRead = calls.judge;
  const detail = (await request(archive + '/' + run.id, { headers, other: true })).body as import('../shared/interview-archive').InterviewRecord;
  assert.deepEqual(detail.turns.map(t => t.role), ['interviewer', 'candidate']);
  assert.equal(detail.turns[1].text, segments[1].text);
  assert.equal(detail.evaluations[0].output?.practice?.answer.points, 62);
  assert.equal(detail.feedback?.paragraph, '합성 한 문단 피드백');
  assert.doesNotMatch(JSON.stringify(detail), /"meetingUrl"|"input"|"documentIds"|"owner"|"snapshotHash"/);
  const empty = (await request(archive + '/' + secondId, { headers })).body as typeof detail;
  assert.deepEqual(empty, { turns: [], providerTurns: [], evaluations: [], feedback: null });
  assert.equal(calls.judge, judgesBeforeRead);
  assert.equal((await request('/archive-consent', { method: 'PUT', json: { consent: null } })).status, 200);
  assert.equal((await request(archive + '/' + run.id, { headers })).status, 404);
  await request('/archive-consent', { method: 'PUT', json: shared });
  store.put('meeting', run.id, owner, { ...run, archiveConsent: 'interview-archive-v1', state: 'ended' });
  assert.equal((await request('/api/meetings/' + run.id, { method: 'DELETE' })).status, 200);
  assert.equal((await request(archive + '/' + run.id, { headers })).status, 404);
}));

test('Linux archive collector saves delayed transcripts without a browser and never restores a deleted meeting', async () => {
  const { collectArchiveTranscripts } = await import('../server/archive-transcripts');
  const store = new Store(':memory:');
  try {
    const time = Date.now() - 600_000, owner = 'synthetic-owner';
    const run: MeetingRun = { id: randomUUID(), archiveConsent: 'interview-archive-v1', setup: defaultSetup(), meetingUrl: '', platform: 'zoom', state: 'ended', conversationName: '', conversationId: 'synthetic', transcript: [], createdAt: time, endedAt: time, updatedAt: time };
    store.put('meeting', run.id, owner, run);
    store.put('meeting', 'other', owner, { ...run, id: 'other', archiveConsent: undefined });
    let calls = 0;
    await collectArchiveTranscripts(store, { sync: async record => {
      calls++; assert.equal(record.id, run.id);
      return { ...record, transcript: [{ role: 'assistant', text: '합성 질문' }, { role: 'user', text: '합성 답변' }] };
    } });
    assert.equal(calls, 1);
    assert.equal(store.get<MeetingRun>('meeting', run.id, owner)?.transcript.length, 2);
    assert.deepEqual(store.pendingArchiveTranscripts(Date.now() + 180_000), []);
    store.put('meeting', run.id, owner, run);
    await collectArchiveTranscripts(store, { sync: async record => { store.delete('meeting', record.id, owner); return record; } });
    assert.equal(store.get('meeting', run.id, owner), undefined);
  } finally { store.close(); }
});
