import { countFillers, type AnalysisSegment, type AudioChunk, type CaptureSession, type NonverbalRecord, type ObservationNote, type QuestionExchange } from './analysis';

interface Span { startMs: number; endMs: number }
interface Cue extends Span { kind: 'word' | 'phrase' | 'pause'; quote: string; after: string }
const spoken = (s: string) => s.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '');
const filler = /^(?:음+|으음+|어+|흠+|um+|uh+|hmm+)$/i;
const excerpt = (text: string) => text.trim().slice(0, 60);
const voicedStart = (c: AudioChunk) => c.startMs + c.measurements.leadingSilenceMs;
const voicedEnd = (c: AudioChunk) => c.endMs - c.measurements.trailingSilenceMs;
const overlap = (a: Span, b: Span) => Math.max(0, Math.min(a.endMs,b.endMs) - Math.max(a.startMs,b.startMs));

function cues(chunk: AudioChunk, next?: AudioChunk): Cue[] {
  const following = next && next.captureId === chunk.captureId && next.sequence === chunk.sequence + 1 && Math.abs(next.startMs - chunk.endMs) <= 100 ? next : undefined;
  const afterChunk = following ? excerpt(following.text) : '';
  const found: Cue[] = [];
  if (chunk.words?.length) {
    chunk.words.forEach((w, i, words) => {
      const quote = spoken(w.word);
      if (!filler.test(quote) || (w.probability ?? 1) < .55) return;
      found.push({ kind:'word', startMs:chunk.startMs+Math.round(w.start*1000), endMs:chunk.startMs+Math.round(w.end*1000),
        quote, after:excerpt(words.slice(i+1).map(t=>t.word).join(' ')) || afterChunk });
    });
  } else if (countFillers(chunk.text).high) {
    const words = chunk.text.match(/[\p{L}\p{N}]+/gu) ?? [];
    const i = words.findIndex(w => filler.test(w));
    if (i >= 0) found.push({ kind:'phrase', startMs:voicedStart(chunk), endMs:voicedEnd(chunk), quote:words[i],
      after:excerpt(words.slice(i+1).join(' ')) || afterChunk });
  }
  for (const p of chunk.acoustic?.pauses ?? []) {
    const startMs = chunk.startMs+Math.round(p.t*1000), endMs = startMs+Math.round(p.dur*1000);
    if (p.dur >= 1 && startMs > voicedStart(chunk) && endMs < voicedEnd(chunk))
      found.push({kind:'pause', startMs, endMs, quote:'', after:''});
  }
  if (following && voicedStart(following)-voicedEnd(chunk) >= 1000) {
    found.push({kind:'pause', startMs:voicedEnd(chunk), endMs:voicedStart(following), quote:'', after:afterChunk});
  }
  return found;
}

/** All times are on the meeting axis, calibrated using the clock shared by the page's mic and camera. */
export function audiovisualNotes(exchanges: QuestionExchange[], segments: AnalysisSegment[], chunks: AudioChunk[], captures: CaptureSession[], video: NonverbalRecord[], minGazeSeconds: number): ObservationNote[] {
  const spans = new Map<string, (Span & {sessionId:string})[]>();
  for (const record of video) {
    if (record.status !== 'succeeded' || !record.clockId || !record.gazeSpans) continue;
    const ranges = spans.get(record.clockId) ?? [];
    ranges.push(...record.gazeSpans.filter(s => s.endMs - s.startMs >= Math.max(600, minGazeSeconds * 1000)).map(s=>({...s,sessionId:record.sessionId})));
    spans.set(record.clockId, ranges);
  }
  if (!spans.size) return [];
  for (const ranges of spans.values()) ranges.sort((a,b)=>a.startMs-b.startMs);
  const clocks = new Map(captures.map(c=>[c.id,c.clock?.id]));
  const mic = new Map(chunks.filter(c=>c.source==='microphone' && c.status==='completed' && c.measurements.voicedMs >= 160).map(c=>[c.id,c]));
  const questions = segments.flatMap(s => s.role==='interviewer' && s.startMs!==null && s.endMs!==null ? [{startMs:s.startMs,endMs:Math.max(s.startMs+1,s.endMs)}] : []);
  const notes: ObservationNote[] = [];
  exchanges.forEach((exchange,index) => {
    const rows = exchange.answerIds.flatMap(id=>mic.get(id) ?? []);
    const scenes = new Map<Span,ObservationNote>();
    rows.forEach((row,i)=>{
      const ranges = spans.get(clocks.get(row.captureId) ?? '');
      if (!ranges?.length) return;
      for (const cue of cues(row,rows[i+1])) {
        const duration = cue.endMs-cue.startMs;
        if (duration <= 0 || questions.some(q=>overlap(q,cue)>0)) continue;
        const range = ranges.find(s=>{
          if (cue.kind==='phrase') return s.startMs<=cue.startMs && s.endMs>=cue.endMs;
          return overlap(s,cue) >= (cue.kind==='pause' ? Math.min(700,duration*.6) : duration*.65);
        });
        if (!range || (scenes.has(range) && (cue.kind==='pause' || scenes.get(range)?.pattern==='gaze_filler'))) continue;
        const pause = cue.kind==='pause', t = Math.max(cue.startMs,range.startMs);
        const observation = pause ? `말 사이에 ${(duration/1000).toFixed(1)}초 쉼이 있었고, 그동안 시선이 화면 밖을 향한 구간이 겹쳤어요.` :
          cue.kind==='word' ? `“${cue.quote}”라고 말할 때 잠시 시선이 화면 밖을 향했어요.` : `“${cue.quote}”가 담긴 발화 구간에 시선이 화면 밖을 향했어요.`;
        const hasFollowingWords = (cue.after.match(/[\p{L}\p{N}]+/gu) ?? []).some(w=>!filler.test(w));
        const continuation = hasFollowingWords ? ` 이어서 “${cue.after}”라고 말했어요.` : pause ? ' 그 뒤 다시 말을 이었어요.' : '';
        const coaching = pause && duration>=3000 ? ' 긴 쉼이 필요할 때는 “잠깐 생각을 정리해 볼게요”라고 알려 주면 듣는 사람이 기다리기 쉬워요.' :
          continuation ? ' 다음 말을 정리하는 자연스러운 흐름일 수 있어요.' : ' 이 장면만으로 쉰 이유를 알기는 어려워요.';
        scenes.set(range,{id:`av:${row.id}:${t}`, exchangeId:exchange.id, index, answerId:row.id, videoSessionId:range.sessionId, channel:'audiovisual', pattern:pause?'gaze_pause':'gaze_filler',
          t, endMs:Math.min(cue.endMs,range.endMs), text:observation+continuation+coaching, values:{overlapMs:overlap(range,cue), cueMs:duration} });
      }
    });
    notes.push(...scenes.values());
  });
  return notes.sort((a,b)=>a.t-b.t || a.id.localeCompare(b.id));
}
