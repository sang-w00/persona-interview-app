import type { AnalysisSegment, AudioChunk, FinalFeedbackRecord, JudgeHistoryEntry, JudgeReport } from '../shared/analysis';
import type { MeetingRun } from '../shared/contracts';
import { ARCHIVE_CONSENT, type ArchiveEvaluation, type ArchiveTurn, type InterviewRecord } from '../shared/interview-archive';
import { interviewTranscript } from './analysis-routes';
import type { RecordStore } from './persistence';
import { TavusError } from './tavus';

export async function readInterviewRecord(store: RecordStore, id: string): Promise<InterviewRecord> {
  const owner = await store.archivedOwner(id);
  const run = owner && await store.get<MeetingRun>('meeting', id, owner);
  if (!run || run.archiveConsent !== ARCHIVE_CONSENT) throw new TavusError('공유된 면접 기록을 찾을 수 없습니다.', 404);
  const [chunks, report, history, feedback] = await Promise.all([
    store.meetingRecords<AudioChunk>('audio_chunk', owner, id),
    store.get<JudgeReport>('judge_report', id, owner),
    store.meetingRecords<JudgeHistoryEntry>('judge_history', owner, id),
    store.get<FinalFeedbackRecord>('final_feedback', id, owner),
  ]);
  const { segments, tavus } = interviewTranscript(run, chunks);
  const evaluations = [...(report ? [report] : []), ...history]
    .sort((a, b) => b.startedAt - a.startedAt)
    .map(({ startedAt, completedAt, model, status, output }): ArchiveEvaluation => ({ startedAt, completedAt, model, status, output }));
  const transcript = segments.length ? segments : report?.input?.segments ?? [];
  const turn = ({ id, role, startMs, text }: AnalysisSegment): ArchiveTurn => ({ id, role, startMs, text });
  return {
    turns: transcript.map(turn),
    providerTurns: segments.some(s => s.source === 'live') ? tavus.map(turn) : [],
    evaluations, feedback: feedback ? { status: feedback.status, paragraph: feedback.paragraph } : null,
  };
}
