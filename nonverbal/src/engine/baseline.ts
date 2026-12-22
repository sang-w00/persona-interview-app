import { CALIBRATION } from '../config/rubric.config';
import { median } from '../features/geometry';
import type { FeatureVector } from '../features';

export type BaselineKey =
  | 'headYawDeg' | 'headPitchDeg' | 'headRollDeg'
  | 'gazeYawDeg' | 'gazePitchDeg'
  | 'shoulderAngleDeg' | 'shoulderMidX' | 'shoulderWidthRatio' | 'noseShoulderRatio'
  | 'interPupilRatio';

export interface Baseline {
  source: 'calibrated' | 'default';
  values: Record<BaselineKey, number>;
  faceRatio: number;
  poseRatio: number;
  sampleCount: number;
}

/** Assume a level, frontal pose after failed calibration. Size comparisons are unavailable. */
export const DEFAULT_BASELINE_VALUES: Record<BaselineKey, number> = {
  headYawDeg: 0, headPitchDeg: 0, headRollDeg: 0,
  gazeYawDeg: 0, gazePitchDeg: 0,
  shoulderAngleDeg: 0, shoulderMidX: 0.5, shoulderWidthRatio: NaN, noseShoulderRatio: NaN,
  interPupilRatio: NaN,
};

export function pick(fv: FeatureVector): Partial<Record<BaselineKey, number>> {
  const f = fv.face, p = fv.posture;
  return {
    headYawDeg: f?.head?.yawDeg,
    headPitchDeg: f?.head?.pitchDeg,
    headRollDeg: f?.head?.rollDeg,
    gazeYawDeg: f?.gaze.yawDeg,
    gazePitchDeg: f?.gaze.pitchDeg,
    shoulderAngleDeg: p?.shoulderAngleDeg,
    shoulderMidX: p?.midX,
    shoulderWidthRatio: p?.shoulderWidthRatio,
    noseShoulderRatio: p?.noseShoulderRatio,
    interPupilRatio: f?.interPupilRatio,
  };
}

/**
 * Build the baseline from the median of calibration samples.
 * Retry if face or pose detection falls below CALIBRATION.minDetectionRatio.
 */
export function computeBaseline(samples: readonly FeatureVector[]): Baseline | null {
  if (!samples.length) return null;
  const faceRatio = samples.filter((s) => s.faceDetected).length / samples.length;
  const poseRatio = samples.filter((s) => s.poseDetected).length / samples.length;
  if (faceRatio < CALIBRATION.minDetectionRatio || poseRatio < CALIBRATION.minDetectionRatio) return null;
  const values = { ...DEFAULT_BASELINE_VALUES };
  for (const key of Object.keys(values) as BaselineKey[]) {
    const xs = samples.map((s) => pick(s)[key]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (xs.length) values[key] = median(xs);
  }
  return { source: 'calibrated', values, faceRatio, poseRatio, sampleCount: samples.length };
}

export function defaultBaseline(): Baseline {
  return { source: 'default', values: { ...DEFAULT_BASELINE_VALUES }, faceRatio: 0, poseRatio: 0, sampleCount: 0 };
}

/** Subtract the baseline and omit unavailable features. */
export function deltas(fv: FeatureVector, baseline: Baseline): Partial<Record<BaselineKey, number>> {
  const cur = pick(fv);
  const out: Partial<Record<BaselineKey, number>> = {};
  for (const key of Object.keys(baseline.values) as BaselineKey[]) {
    const v = cur[key], b = baseline.values[key];
    if (typeof v === 'number' && Number.isFinite(v) && Number.isFinite(b)) out[key] = v - b;
  }
  return out;
}
