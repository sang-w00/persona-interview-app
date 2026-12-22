import type { ArchivedInterview, ArchiveFilter } from '../shared/interview-archive';
import type { ActivityFilter, ActivityRow } from '../shared/activity';
export type Awaitable<T> = T | Promise<T>;

/** Shared contract for local SQLite and the hosted D1 database. */
export interface RecordStore {
  archivedInterviews(filter: ArchiveFilter): Awaitable<ArchivedInterview[]>;
  archivedOwner(meetingId: string): Awaitable<string | undefined>;
  meetingRecords<T>(kind: string, owner: string, meetingId: string): Awaitable<T[]>;
  adminActivity(filter: ActivityFilter): Awaitable<ActivityRow[]>;
  list<T>(kind: string, owner: string): Awaitable<T[]>;
  get<T>(kind: string, id: string, owner: string): Awaitable<T | undefined>;
  put<T>(kind: string, id: string, owner: string, value: T): Awaitable<void>;
  insertIfAbsent<T>(kind: string, id: string, owner: string, value: T): Awaitable<boolean>;
  delete(kind: string, id: string, owner: string): Awaitable<number | bigint>;
  deleteOwner(owner: string): Awaitable<void>;
  findPalOwner?(palId: string): Awaitable<string | undefined>;
  /** Optional cross-process lease for mutations that can create external resources. */
  acquireLock?(owner: string, token: string, expiresAt: number): Awaitable<boolean>;
  /** Release only the lease owned by this token. */
  releaseLock?(owner: string, token: string): Awaitable<void>;
}
