import type { AnalysisSegment, FinalFeedbackRecord, JudgeHistoryEntry, JudgeOutput, JudgeReport } from './analysis';
import type { MeetingState, Setup } from './contracts';

export const ARCHIVE_CONSENT = 'interview-archive-v1' as const;

export interface ArchiveCursor { createdAt: number; id: string }
export interface ArchiveFilter { before: number; cursor: string; search: string }
export interface ArchivedInterview extends ArchiveCursor {
  participant: string; role: string; interviewType: Setup['interviewType']; state: MeetingState;
  evaluation: JudgeReport['status'] | null;
}
export interface ArchivePage { interviews: ArchivedInterview[]; next: ArchiveCursor | null }

export type ArchiveTurn = Pick<AnalysisSegment, 'id' | 'role' | 'text' | 'startMs'>;
export type ArchiveEvaluation = Pick<JudgeHistoryEntry, 'startedAt' | 'completedAt' | 'model' | 'status'> & { output?: JudgeOutput };
export interface InterviewRecord {
  turns: ArchiveTurn[];
  providerTurns: ArchiveTurn[];
  feedback: Pick<FinalFeedbackRecord, 'status' | 'paragraph'> | null;
  evaluations: ArchiveEvaluation[];
}
