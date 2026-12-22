import type { ArchivedInterview, ArchiveFilter } from '../shared/interview-archive';
import { archiveArgs, archiveListSql, archiveOwnerSql, meetingRecordsSql } from './archive-queries';
import { activitySql, activityArgs } from './activity';
import type { ActivityFilter, ActivityRow } from '../shared/activity';
import type { RecordStore } from './persistence';

export type D1Value = string | number | null | ArrayBuffer;
export interface D1Result<T = Record<string, unknown>> {
  success: boolean;
  results?: T[];
  meta: { changes: number };
}
export interface D1Statement {
  bind(...values: D1Value[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}
/** Small structural interface, implemented by Cloudflare's DB binding. */
export interface D1Database {
  prepare(query: string): D1Statement;
}

function checked<T>(result: D1Result<T>) {
  if (!result.success) throw new Error('저장소 요청을 처리하지 못했습니다.');
  return result;
}

export class D1Store implements RecordStore {
  constructor(private readonly database: D1Database) {}

  async archivedInterviews(filter: ArchiveFilter): Promise<ArchivedInterview[]> {
    const page = checked(await this.database.prepare(archiveListSql).bind(...archiveArgs(filter)).all<ArchivedInterview>());
    return page.results || [];
  }
  async archivedOwner(meetingId: string) {
    const row = await this.database.prepare(archiveOwnerSql).bind(meetingId).first<{owner: string}>();
    return row?.owner;
  }
  async meetingRecords<T>(kind: string, owner: string, meetingId: string): Promise<T[]> {
    const rows = checked(await this.database.prepare(meetingRecordsSql).bind(kind, owner, meetingId).all<{body: string}>());
    return (rows.results || []).map(row => JSON.parse(row.body) as T);
  }
  async adminActivity(filter: ActivityFilter): Promise<ActivityRow[]> {
    const page = checked(await this.database.prepare(activitySql).bind(...activityArgs(filter)).all<ActivityRow>());
    return page.results || [];
  }
  async list<T>(kind: string, owner: string): Promise<T[]> {
    const result = checked(await this.database.prepare('SELECT body FROM records WHERE kind=? AND owner=? ORDER BY updated DESC').bind(kind, owner).all<{ body: string }>());
    return (result.results || []).map(row => JSON.parse(row.body) as T);
  }

  async get<T>(kind: string, id: string, owner: string): Promise<T | undefined> {
    const row = await this.database.prepare('SELECT body FROM records WHERE kind=? AND id=? AND owner=?').bind(kind, id, owner).first<{ body: string }>();
    return row ? JSON.parse(row.body) as T : undefined;
  }

  async put<T>(kind: string, id: string, owner: string, value: T): Promise<void> {
    checked(await this.database.prepare('INSERT INTO records(kind,id,owner,body,updated) VALUES(?,?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body,updated=excluded.updated WHERE records.owner=excluded.owner')
      .bind(kind, id, owner, JSON.stringify(value), Date.now()).run());
  }

  async insertIfAbsent<T>(kind: string, id: string, owner: string, value: T): Promise<boolean> {
    const result = checked(await this.database.prepare('INSERT INTO records(kind,id,owner,body,updated) VALUES(?,?,?,?,?) ON CONFLICT(kind,id) DO NOTHING')
      .bind(kind, id, owner, JSON.stringify(value), Date.now()).run());
    return result.meta.changes === 1;
  }

  async delete(kind: string, id: string, owner: string): Promise<number> {
    return checked(await this.database.prepare('DELETE FROM records WHERE kind=? AND id=? AND owner=?').bind(kind, id, owner).run()).meta.changes;
  }

  async deleteOwner(owner: string): Promise<void> {
    checked(await this.database.prepare('DELETE FROM records WHERE owner=?').bind(owner).run());
  }

  async acquireLock(owner: string, token: string, expiresAt: number): Promise<boolean> {
    const now = Date.now();
    if (!owner || !token || !Number.isFinite(expiresAt) || expiresAt <= now) throw new Error('유효한 저장소 잠금이 필요합니다.');
    const result = checked(await this.database.prepare('INSERT INTO owner_locks(owner,token,expires) VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET token=excluded.token,expires=excluded.expires WHERE owner_locks.expires<=?')
      .bind(owner, token, expiresAt, now).run());
    return result.meta.changes === 1;
  }

  async releaseLock(owner: string, token: string): Promise<void> {
    checked(await this.database.prepare('DELETE FROM owner_locks WHERE owner=? AND token=?').bind(owner, token).run());
  }
}
