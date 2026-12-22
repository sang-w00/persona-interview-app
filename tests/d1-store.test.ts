import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { D1Store, type D1Database, type D1Statement, type D1Value, type D1Result } from '../server/d1-store';

/** Real SQLite executes the SQL; only the D1 asynchronous transport is doubled. */
class SqliteD1 implements D1Database {
  readonly db = new DatabaseSync(':memory:');
  constructor() {
    this.db.exec(readFileSync(new URL('../drizzle/0000_records_and_owner_locks.sql', import.meta.url), 'utf8').replaceAll('--> statement-breakpoint', ''));
  }
  prepare(query: string): D1Statement {
    const statement = this.db.prepare(query);
    let values: SQLInputValue[] = [];
    const bound: D1Statement = {
      bind(...input: D1Value[]) { values = input.map(value => value instanceof ArrayBuffer ? new Uint8Array(value) : value); return bound; },
      async first<T>() { return (statement.get(...values) as T | undefined) || null; },
      async all<T>() { return { success: true, results: statement.all(...values) as T[], meta: { changes: 0 } }; },
      async run() { const result = statement.run(...values); return { success: true, meta: { changes: Number(result.changes) } }; },
    };
    return bound;
  }
  close() { this.db.close(); }
}

test('D1 records preserve owner isolation, immutable request IDs, upserts and deletion', async () => {
  const database = new SqliteD1(), store = new D1Store(database);
  try {
    assert.equal(await store.insertIfAbsent('meeting', 'request-1', 'owner-a', { state: 'preparing', quote: '실제 답변' }), true);
    assert.equal(await store.insertIfAbsent('meeting', 'request-1', 'owner-a', { state: 'duplicate' }), false);
    assert.equal(await store.insertIfAbsent('meeting', 'request-1', 'owner-b', { state: 'forged' }), false);
    assert.deepEqual(await store.get('meeting', 'request-1', 'owner-a'), { state: 'preparing', quote: '실제 답변' });
    assert.equal(await store.get('meeting', 'request-1', 'owner-b'), undefined);
    await store.put('meeting', 'request-1', 'owner-b', { state: 'forged-update' });
    assert.deepEqual(await store.get('meeting', 'request-1', 'owner-a'), { state: 'preparing', quote: '실제 답변' });
    await store.put('meeting', 'request-1', 'owner-a', { state: 'requested' });
    assert.deepEqual(await store.get('meeting', 'request-1', 'owner-a'), { state: 'requested' });
    await store.put('draft', 'draft-1', 'owner-a', { target: '연구원' });
    await store.put('draft', 'draft-2', 'owner-b', { target: '개발자' });
    assert.deepEqual(await store.list('meeting', 'owner-a'), [{ state: 'requested' }]);
    assert.deepEqual(await store.list('meeting', 'owner-b'), []);
    assert.equal(await store.delete('meeting', 'request-1', 'owner-b'), 0);
    await store.deleteOwner('owner-a');
    assert.deepEqual(await store.list('draft', 'owner-a'), []);
    assert.deepEqual(await store.list('meeting', 'owner-a'), []);
    assert.deepEqual(await store.get('draft', 'draft-2', 'owner-b'), { target: '개발자' });
    assert.equal(await store.delete('draft', 'draft-2', 'owner-b'), 1);
  } finally { database.close(); }
});

test('D1 owner lease is shared across store instances and only its token can release it', async () => {
  const database = new SqliteD1(), first = new D1Store(database), second = new D1Store(database);
  try {
    const expires = Date.now() + 120000;
    const [a, b] = await Promise.all([first.acquireLock('owner-a', 'token-a', expires), second.acquireLock('owner-a', 'token-b', expires)]);
    assert.equal(Number(a) + Number(b), 1);
    const winner = a ? 'token-a' : 'token-b', loser = a ? 'token-b' : 'token-a';
    await second.releaseLock('owner-a', loser);
    assert.equal(await second.acquireLock('owner-a', 'token-c', expires), false);
    assert.equal(await second.acquireLock('owner-b', 'other-owner', expires), true);
    await first.releaseLock('owner-a', winner);
    assert.equal(await second.acquireLock('owner-a', 'token-c', expires), true);
    await first.releaseLock('owner-a', winner);
    assert.equal(await first.acquireLock('owner-a', 'token-d', expires), false);
  } finally { database.close(); }
});

test('D1 expired lease can be replaced without letting the old owner release its successor', async () => {
  const database = new SqliteD1(), first = new D1Store(database), second = new D1Store(database);
  try {
    database.db.prepare('INSERT INTO owner_locks(owner,token,expires) VALUES(?,?,?)').run('owner-a', 'old-token', Date.now() - 1);
    assert.equal(await second.acquireLock('owner-a', 'new-token', Date.now() + 120000), true);
    await first.releaseLock('owner-a', 'old-token');
    assert.equal(await first.acquireLock('owner-a', 'third-token', Date.now() + 120000), false);
    await assert.rejects(first.acquireLock('owner-a', 'bad-expiration', Date.now() - 1), /잠금/);
  } finally { database.close(); }
});

test('D1 rejected writes fail closed instead of claiming persistence or acquiring a lease', async () => {
  const rejected: D1Result = { success: false, meta: { changes: 0 } };
  const statement: D1Statement = { bind: () => statement, first: async () => null, all: async <T>() => ({ ...rejected, results: [] as T[] }), run: async () => rejected };
  const store = new D1Store({ prepare: () => statement });
  await assert.rejects(store.put('draft', 'one', 'owner-a', {}), /저장소/);
  await assert.rejects(store.insertIfAbsent('meeting', 'one', 'owner-a', {}), /저장소/);
  await assert.rejects(store.acquireLock('owner-a', 'token-a', Date.now() + 120000), /저장소/);
  await assert.rejects(store.list('meeting', 'owner-a'), /저장소/);
});

test('archive search and tied page cursors keep shared records separate across owners in D1', async () => {
  const database = new SqliteD1(), store = new D1Store(database);
  try {
    const body = { archiveConsent: 'interview-archive-v1', createdAt: 100, state: 'ended', setup: { participantName: 'Kim', target: { role: 'Design' }, interviewType: 'job' } };
    for (let i = 0; i < 28; i++) {
      const id = String(i).padStart(3,'0');
      await store.put('meeting', id, 'owner-' + id, body);
    }
    await store.put('meeting', 'hidden', 'other', { ...body, archiveConsent: undefined });
    const first = await store.archivedInterviews({ search: 'design', before: 101, cursor: '' });
    assert.equal(first.length, 26);
    const after = first[24];
    assert.deepEqual((await store.archivedInterviews({ search: 'kim', before: after.createdAt, cursor: after.id })).map(r => r.id), ['002','001','000']);
    assert.equal(await store.archivedOwner('hidden'), undefined);
    assert.equal(await store.archivedOwner('027'), 'owner-027');
    await store.put('audio_chunk', 'a', 'owner-027', { meetingId: '027', text: 'synthetic' });
    assert.equal((await store.meetingRecords('audio_chunk','owner-027','027')).length, 1);
    assert.deepEqual(await store.meetingRecords('audio_chunk','other','027'), []);
  } finally { database.close(); }
});
