import type { ArchivedInterview, ArchiveFilter } from '../shared/interview-archive';
import { archiveArgs, archiveListSql, archiveOwnerSql, meetingRecordsSql } from './archive-queries';
import { ARCHIVE_CONSENT } from '../shared/interview-archive';
import { activitySql, activityArgs } from './activity';
import type { ActivityFilter, ActivityRow } from '../shared/activity';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export class Store {
  private db: DatabaseSync;
  constructor(path = resolve(process.env.DATA_DIR || '.data', 'persona-interview.sqlite')) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    if (path !== ':memory:') chmodSync(path, 0o600);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS records(kind TEXT NOT NULL,id TEXT NOT NULL,owner TEXT NOT NULL,body TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(kind,id)); CREATE INDEX IF NOT EXISTS by_owner ON records(owner,kind,updated); CREATE TABLE IF NOT EXISTS owner_locks(owner TEXT PRIMARY KEY NOT NULL,token TEXT NOT NULL,expires INTEGER NOT NULL);');
  }
  pendingArchiveTranscripts(now: number) {
    // Foreground sync gets priority. Poll recent missed endings and delayed provider transcripts.
    return this.db.prepare(`SELECT id,owner FROM records WHERE kind='meeting'
      AND json_extract(body,'$.archiveConsent')=? AND json_extract(body,'$.conversationId') IS NOT NULL
      AND (json_extract(body,'$.state') IN ('requested','joined','uncertain')
           OR (json_extract(body,'$.state')='ended' AND coalesce(json_array_length(body,'$.transcript'),0)=0))
      AND coalesce(json_extract(body,'$.endedAt'),json_extract(body,'$.createdAt')) >= ?
      AND max(json_extract(body,'$.updatedAt'),coalesce(json_extract(body,'$.archiveCheckedAt'),0)) < ?
      ORDER BY coalesce(json_extract(body,'$.archiveCheckedAt'),0),updated LIMIT 8`)
      .all(ARCHIVE_CONSENT, now - 86_400_000, now - 120_000) as unknown as {id: string; owner: string}[];
  }
  archivedInterviews(filter: ArchiveFilter): ArchivedInterview[] {
    return this.db.prepare(archiveListSql).all(...archiveArgs(filter)) as unknown as ArchivedInterview[];
  }
  archivedOwner(meetingId: string) {
    const row = this.db.prepare(archiveOwnerSql).get(meetingId);
    return row ? String(row.owner) : undefined;
  }
  meetingRecords<T>(kind: string, owner: string, meetingId: string): T[] {
    return this.db.prepare(meetingRecordsSql).all(kind, owner, meetingId).map(row => JSON.parse(String(row.body)) as T);
  }
  adminActivity(filter: ActivityFilter): ActivityRow[] {
    return this.db.prepare(activitySql).all(...activityArgs(filter)) as unknown as ActivityRow[];
  }
  list<T>(kind:string,owner:string):T[] { return this.db.prepare('SELECT body FROM records WHERE kind=? AND owner=? ORDER BY updated DESC').all(kind,owner).map(row => JSON.parse(String(row.body)) as T); }
  get<T>(kind:string,id:string,owner:string):T|undefined { const row=this.db.prepare('SELECT body FROM records WHERE kind=? AND id=? AND owner=?').get(kind,id,owner); return row ? JSON.parse(String(row.body)) as T : undefined; }
  put<T>(kind:string,id:string,owner:string,value:T) { this.db.prepare('INSERT INTO records VALUES(?,?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body,updated=excluded.updated WHERE records.owner=excluded.owner').run(kind,id,owner,JSON.stringify(value),Date.now()); }
  insertIfAbsent<T>(kind:string,id:string,owner:string,value:T) { return this.db.prepare('INSERT INTO records VALUES(?,?,?,?,?) ON CONFLICT(kind,id) DO NOTHING').run(kind,id,owner,JSON.stringify(value),Date.now()).changes === 1; }
  delete(kind:string,id:string,owner:string) { return this.db.prepare('DELETE FROM records WHERE kind=? AND id=? AND owner=?').run(kind,id,owner).changes; }
  deleteOwner(owner:string) { this.db.prepare('DELETE FROM records WHERE owner=?').run(owner); this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); }
  async acquireLock(owner:string,token:string,expiresAt:number):Promise<boolean> {
    const now = Date.now();
    if (!owner || !token || !Number.isFinite(expiresAt) || expiresAt <= now) throw new Error('유효한 저장소 잠금이 필요합니다.');
    return this.db.prepare('INSERT INTO owner_locks(owner,token,expires) VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET token=excluded.token,expires=excluded.expires WHERE owner_locks.expires<=?')
      .run(owner,token,expiresAt,now).changes === 1;
  }
  async releaseLock(owner:string,token:string):Promise<void> {
    this.db.prepare('DELETE FROM owner_locks WHERE owner=? AND token=?').run(owner,token);
  }
  findPalOwner(palId: string): string | undefined {
    const row = this.db.prepare("SELECT owner FROM records WHERE kind='agent' AND json_extract(body,'$.palId')=?").get(palId);
    return row ? String(row.owner) : undefined;
  }
  close() { this.db.close(); }
}
