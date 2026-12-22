import type { Pt } from '../types';
import { FACE } from './landmarkIndex';
import { pxAngleDeg, RAD2DEG } from './geometry';

export interface HeadPose {
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
}

/**
 * Decompose the column-major 4x4 rotation as Rz(roll) × Ry(yaw) × Rx(pitch).
 * Check the axis signs in the harness.
 * Rules use absolute deviations from baseline, so signs only affect direction labels.
 */
export function headPoseFromMatrix(m: readonly number[]): HeadPose {
  const r = (i: number, j: number) => m[j * 4 + i];
  const sinYaw = Math.max(-1, Math.min(1, -r(2, 0)));
  return {
    yawDeg: Math.asin(sinYaw) * RAD2DEG,
    pitchDeg: Math.atan2(r(2, 1), r(2, 2)) * RAD2DEG,
    rollDeg: Math.atan2(r(1, 0), r(0, 0)) * RAD2DEG,
  };
}

/** Estimate roll independently from the line between the outer eye corners. */
export function eyeLineRollDeg(landmarks: readonly Pt[], width: number, height: number): number {
  return pxAngleDeg(landmarks[FACE.rightEyeOuter], landmarks[FACE.leftEyeOuter], width, height);
}

/**
 * Horizontal nose displacement from the eye midpoint in units of eye separation.
 * Use this signed proxy to check the yaw convention.
 */
export function noseOffsetX(landmarks: readonly Pt[]): number {
  const a = landmarks[FACE.rightEyeOuter];
  const b = landmarks[FACE.leftEyeOuter];
  const span = b.x - a.x;
  if (Math.abs(span) < 1e-6) return 0;
  return (landmarks[FACE.noseTip].x - (a.x + b.x) / 2) / Math.abs(span);
}
