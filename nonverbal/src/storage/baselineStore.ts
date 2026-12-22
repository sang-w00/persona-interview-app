import { DEFAULT_BASELINE_VALUES, type Baseline, type BaselineKey } from '../engine/baseline';

/**
 * Carry the baseline from preparation into the meeting.
 * Store measurements only in this browser and tolerate blocked storage.
 */
const BASELINE_KEY = 'persona-nonverbal-baseline';
const CONSENT_KEY = 'persona-nonverbal-consent';
/** Recommend recalibration after this interval. */
export const BASELINE_FRESH_MS = 10 * 60 * 1000;

export interface StoredBaseline {
  savedAt: number;
  baseline: Baseline;
}

export function saveBaseline(baseline: Baseline, savedAt = Date.now()) {
  try {
    // Restore NaN values serialized as null.
    localStorage.setItem(BASELINE_KEY, JSON.stringify({ savedAt, baseline }));
  } catch { /* Recalibrate during the call when storage is blocked. */ }
}

export function loadBaseline(): StoredBaseline | null {
  try {
    const raw = localStorage.getItem(BASELINE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: unknown; baseline?: Partial<Baseline> & { values?: Record<string, number | null> } };
    if (typeof parsed.savedAt !== 'number' || !parsed.baseline?.values) return null;
    const values = { ...DEFAULT_BASELINE_VALUES };
    for (const key of Object.keys(values) as BaselineKey[]) {
      const v = parsed.baseline.values[key];
      values[key] = typeof v === 'number' ? v : NaN;
    }
    const b = parsed.baseline;
    return {
      savedAt: parsed.savedAt,
      baseline: { source: b.source === 'calibrated' ? 'calibrated' : 'default', values, faceRatio: b.faceRatio ?? 0, poseRatio: b.poseRatio ?? 0, sampleCount: b.sampleCount ?? 0 },
    };
  } catch {
    return null;
  }
}

export function clearBaseline() {
  try { localStorage.removeItem(BASELINE_KEY); } catch { /* Storage is optional. */ }
}

export function loadConsent(): boolean {
  try { return localStorage.getItem(CONSENT_KEY) === 'yes'; } catch { return false; }
}

export function saveConsent(value: boolean) {
  try {
    if (value) localStorage.setItem(CONSENT_KEY, 'yes');
    else localStorage.removeItem(CONSENT_KEY);
  } catch { /* Storage is optional. */ }
}
