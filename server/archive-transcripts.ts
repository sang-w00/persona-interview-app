import { randomUUID } from 'node:crypto';
import type { MeetingRun } from '../shared/contracts';
import { ARCHIVE_CONSENT } from '../shared/interview-archive';
import type { Store } from './store';
import type { TavusClient } from './tavus';

/** Recover delayed Tavus transcripts on Linux even after the participant has closed the page. */
export async function collectArchiveTranscripts(store: Store, client: Pick<TavusClient, 'sync'>) {
  for (const { id, owner } of store.pendingArchiveTranscripts(Date.now())) {
    const before = store.get<MeetingRun>('meeting', id, owner);
    if (before?.archiveConsent !== ARCHIVE_CONSENT || !before.conversationId) continue;
    let next = before;
    try { next = await client.sync(before, 5000); } catch { /* Leave the saved conversation intact and try on a later sweep. */ }
    const token = randomUUID();
    if (!await store.acquireLock(owner, token, Date.now() + 15_000)) continue;
    try {
      const latest = store.get<MeetingRun>('meeting', id, owner);
      if (latest?.archiveConsent !== ARCHIVE_CONSENT || latest.updatedAt !== before.updatedAt || latest.archiveCheckedAt !== before.archiveCheckedAt) continue;
      store.put('meeting', id, owner, { ...next, archiveCheckedAt: Date.now() });
    } finally { await store.releaseLock(owner, token); }
  }
}
