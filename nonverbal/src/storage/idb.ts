import { CAPTURE } from '../config/rubric.config';
import type { NonverbalSession } from '../session/summary';

/**
 * Local IndexedDB operations have no network side effects.
 * Sessions store events, metrics, and quality without images.
 * Captures store the original JPEG and a separate JPEG with overlays.
 * Purge expired feedback images according to CAPTURE.retentionDays.
 */

export interface CaptureRecord {
  id: string;
  sessionId: string;
  meetingId: string;
  eventId: string;
  ruleId: string;
  /** Capture time in epoch milliseconds. */
  tMs: number;
  width: number;
  height: number;
  raw: Blob;
  overlay: Blob;
}

const DB_NAME = 'persona-nonverbal';
const DB_VERSION = 1;
let dbPromise: Promise<IDBDatabase> | null = null;

export function idbAvailable() {
  return typeof indexedDB !== 'undefined';
}

function open(): Promise<IDBDatabase> {
  if (!idbAvailable()) return Promise.reject(new Error('이 브라우저에서는 기기 저장소(IndexedDB)를 쓸 수 없습니다.'));
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const sessions = db.createObjectStore('sessions', { keyPath: 'sessionId' });
      sessions.createIndex('meetingId', 'meetingId');
      const captures = db.createObjectStore('captures', { keyPath: 'id' });
      captures.createIndex('sessionId', 'sessionId');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

const done = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error);
});
const result = <T>(req: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

export async function saveSession(session: NonverbalSession) {
  const db = await open();
  const tx = db.transaction('sessions', 'readwrite');
  tx.objectStore('sessions').put(session);
  await done(tx);
}

export async function saveCapture(capture: CaptureRecord) {
  const db = await open();
  const tx = db.transaction('captures', 'readwrite');
  tx.objectStore('captures').put(capture);
  await done(tx);
}

/** List the newest sessions first, optionally filtering by meeting. */
export async function listSessions(meetingId?: string): Promise<NonverbalSession[]> {
  const db = await open();
  const store = db.transaction('sessions').objectStore('sessions');
  const all = await result<NonverbalSession[]>(meetingId ? store.index('meetingId').getAll(meetingId) : store.getAll());
  return all.sort((a, b) => b.clock.startedAt - a.clock.startedAt);
}

export async function listCaptures(sessionId: string): Promise<CaptureRecord[]> {
  const db = await open();
  const store = db.transaction('captures').objectStore('captures');
  const all = await result<CaptureRecord[]>(store.index('sessionId').getAll(sessionId));
  return all.sort((a, b) => a.tMs - b.tMs);
}

/** Remove images while keeping event records. */
export async function deleteCaptures(sessionId: string) {
  const db = await open();
  const tx = db.transaction('captures', 'readwrite');
  const index = tx.objectStore('captures').index('sessionId');
  const keys = await result(index.getAllKeys(sessionId));
  for (const key of keys) tx.objectStore('captures').delete(key);
  await done(tx);
}

/** Delete the session and its images. */
export async function deleteSession(sessionId: string) {
  await deleteCaptures(sessionId);
  const db = await open();
  const tx = db.transaction('sessions', 'readwrite');
  tx.objectStore('sessions').delete(sessionId);
  await done(tx);
}

/** Remove expired images and return the affected session count. Preserve numeric events. */
export async function purgeExpired(now = Date.now()): Promise<number> {
  const limit = now - CAPTURE.retentionDays * 24 * 60 * 60 * 1000;
  const sessions = await listSessions();
  let count = 0;
  for (const s of sessions) {
    const ended = s.clock.endedAt ?? s.clock.startedAt;
    if (ended < limit) { await deleteCaptures(s.sessionId); count++; }
  }
  return count;
}
