import { createHash } from 'node:crypto';
import { starterStudio, StudioSchema, type MediaChoice, type Studio } from '../shared/studio';
import { SETTINGS_OWNER } from './prompt-settings';
import type { TavusClient } from './tavus';
import type { RecordStore } from './persistence';

export async function loadStudio(store: RecordStore, client?: TavusClient) {
  const saved = await store.get<Studio>('settings', 'studio', SETTINGS_OWNER);
  if (saved || !client) return saved ?? starterStudio;
  const pals = await client.studioPals();
  return pals.length ? { ...starterStudio, faces: pals.map(({ id, name, palId }) => ({ id, name, rosterKey: createHash('sha256').update(palId).digest('hex').slice(0, 20) })) } : starterStudio;
}
export async function saveStudio(store: RecordStore, body: unknown) {
  const studio = StudioSchema.parse(body);
  await store.put('settings', 'studio', SETTINGS_OWNER, studio);
  return studio;
}
export function curate(choices: MediaChoice[], entries: MediaChoice[]) {
  return choices.flatMap((choice) => {
    const match = entries.find((entry) => entry.id === choice.id);
    return match ? [{ ...match, ...choice }] : [];
  });
}
