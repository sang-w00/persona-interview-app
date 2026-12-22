import type { Pt } from '../types';
import { POSE } from './landmarkIndex';
import { pxAngleDeg, pxDist } from './geometry';

export interface Posture {
  /** Shoulder angle is positive when the participant's left shoulder is lower. */
  shoulderAngleDeg: number;
  /** Normalized shoulder midpoint along the x-axis. */
  midX: number;
  /** Shoulder width divided by frame width. */
  shoulderWidthRatio: number;
  /** Shoulder-to-nose vertical distance divided by shoulder width. Slouching decreases it. */
  noseShoulderRatio: number;
  /** Lower of the two shoulder visibility scores. */
  minVisibility: number;
}

export function posture(landmarks: readonly Pt[], width: number, height: number): Posture | null {
  const l = landmarks[POSE.leftShoulder];
  const r = landmarks[POSE.rightShoulder];
  const nose = landmarks[POSE.nose];
  if (!l || !r || !nose) return null;
  const shoulderPx = pxDist(l, r, width, height);
  if (shoulderPx < 1) return null;
  const midYpx = ((l.y + r.y) / 2) * height;
  return {
    shoulderAngleDeg: pxAngleDeg(r, l, width, height),
    midX: (l.x + r.x) / 2,
    shoulderWidthRatio: shoulderPx / width,
    noseShoulderRatio: (midYpx - nose.y * height) / shoulderPx,
    minVisibility: Math.min(l.visibility ?? 1, r.visibility ?? 1),
  };
}
