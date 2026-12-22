import { createHash } from 'node:crypto';
import type { AnalysisSnapshot, AudioChunk, ObservationNote, OmniNoteSet, PromptSettings, TokenUsage } from '../shared/analysis';
import type { MeetingRun } from '../shared/contracts';
import { concatWav, readChunkAudio } from './audio-store';
import { addUsage, aiConfig, type InterviewAI } from './interview-ai';
import { TavusError } from './tavus';

const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
/** Completed microphone chunks whose WAV is on disk: the only audio an omni model can listen to. */
export const omniChunkIds = (chunks: AudioChunk[]) => chunks.filter(c => c.source === 'microphone' && c.status === 'completed' && c.audioStored).map(c => c.id).sort();
/** Cache key: same model, prompt, cut length and stored answer chunks → same notes, no new paid call. */
export function omniKey(settings: PromptSettings, chunkIds: string[]): string {
  return createHash('sha256').update(JSON.stringify({ model: settings.omniModel || aiConfig('omni').model, prompt: settings.omniNotesPrompt, max: settings.omniMaxAnswerSeconds, chunkIds })).digest('hex').slice(0, 16);
}
/**
 * One omni call per answer group: its stored chunks are joined (gaps kept, cut at omniMaxAnswerSeconds) and the model's timestamped
 * impressions become notes with channel "omni". Failures of single answers are recorded in `errors`, never thrown.
 */
export async function generateOmniNotes(run: MeetingRun, snapshot: Pick<AnalysisSnapshot, 'chunks' | 'exchanges'>, settings: PromptSettings, ai: InterviewAI): Promise<OmniNoteSet> {
  const chunkById = new Map(snapshot.chunks.map(c => [c.id, c]));
  const notes: ObservationNote[] = [], errors: string[] = [];
  let answers = 0, audioSeconds = 0, model = settings.omniModel || aiConfig('omni').model, usage: TokenUsage | undefined;
  const startedAt = Date.now();
  for (const [index, exchange] of snapshot.exchanges.entries()) {
    const rows = exchange.answerIds.map(id => chunkById.get(id)).filter((c): c is AudioChunk => !!c && c.source === 'microphone' && c.status === 'completed' && !!c.audioStored).sort((a, b) => a.startMs - b.startMs);
    if (!rows.length) continue;
    const parts = rows.map((c, i) => ({ bytes: readChunkAudio(run.id, c.id), gapMs: i ? Math.max(0, c.startMs - rows[i - 1].endMs) : 0 })).filter((p): p is { bytes: Buffer; gapMs: number } => !!p.bytes);
    const joined = concatWav(parts, settings.omniMaxAnswerSeconds);
    if (!joined) continue;
    const startMs = rows[0].startMs; answers++; audioSeconds += joined.seconds;
    try {
      const result = await ai.omniNotes(joined.wav, settings.omniNotesPrompt, settings.omniModel || undefined, { answer: index + 1, seconds: joined.seconds });
      model = result.model; usage = addUsage(usage, result.usage);
      result.items.forEach((item, i) => {
        const t = startMs + Math.round(Math.min(item.t, joined.seconds) * 1000);
        notes.push({ id: `omni:${exchange.id}:${i}`, exchangeId: exchange.id, index, t, endMs: null, pattern: 'omni', channel: 'omni',
          text: `답변 ${index + 1} (${clock(t)}): ${item.text}${item.severity === 'caution' ? ' · 주의' : ''} [음성 LLM]`,
          values: { offsetS: item.t, ...(joined.truncated ? { truncatedAtS: settings.omniMaxAnswerSeconds } : {}) } });
      });
    } catch (error) { errors.push(`답변 ${index + 1}: ${error instanceof TavusError ? error.message : '음성 LLM 호출에 실패했습니다.'}`); }
  }
  return { meetingId: run.id, key: omniKey(settings, omniChunkIds(snapshot.chunks)), model, createdAt: Date.now(), notes: notes.sort((a, b) => a.t - b.t || a.id.localeCompare(b.id)), errors, answers, audioSeconds: Math.round(audioSeconds * 10) / 10, ...(usage ? { usage } : {}), elapsedMs: Date.now() - startedAt };
}
