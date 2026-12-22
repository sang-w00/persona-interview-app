import type { Pt } from '../types';
import { FACE } from './landmarkIndex';

/**
 * Estimate eye rotation from iris displacement in eye widths, scaled by a gain.
 * Subtract the personal baseline and tune the gain using the validation protocol.
 */
export const EYE_GAIN_DEG = 60;

export interface EyeOffset {
  /** Positive x points to image right, the participant's left. */
  offX: number;
  /** Positive y points down. */
  offY: number;
}

function oneEye(landmarks: readonly Pt[], outer: number, inner: number, upper: number, lower: number, iris: number): EyeOffset | null {
  const o = landmarks[outer], i = landmarks[inner], u = landmarks[upper], l = landmarks[lower], c = landmarks[iris];
  if (!o || !i || !u || !l || !c) return null;
  const width = Math.abs(i.x - o.x);
  if (width < 1e-6) return null;
  return { offX: (c.x - (o.x + i.x) / 2) / width, offY: (c.y - (u.y + l.y) / 2) / width };
}

/** Average both eyes. Return null without the 478-point iris landmarks. */
export function eyeOffset(landmarks: readonly Pt[]): EyeOffset | null {
  const r = oneEye(landmarks, FACE.rightEyeOuter, FACE.rightEyeInner, FACE.rightEyeUpper, FACE.rightEyeLower, FACE.rightIris);
  const l = oneEye(landmarks, FACE.leftEyeOuter, FACE.leftEyeInner, FACE.leftEyeUpper, FACE.leftEyeLower, FACE.leftIris);
  if (!r || !l) return r ?? l;
  return { offX: (r.offX + l.offX) / 2, offY: (r.offY + l.offY) / 2 };
}

export interface Gaze {
  /** Horizontal angle increases toward the participant's left. */
  yawDeg: number;
  /** Positive angles point down. */
  pitchDeg: number;
}

/** Combine head pose and eye rotation in image coordinates. */
export function combineGaze(headYawImgDeg: number, headPitchDownDeg: number, eye: EyeOffset | null): Gaze {
  return {
    yawDeg: headYawImgDeg + (eye ? eye.offX * EYE_GAIN_DEG : 0),
    pitchDeg: headPitchDownDeg + (eye ? eye.offY * EYE_GAIN_DEG : 0),
  };
}

export type GazeDirection = 'left' | 'right' | 'up' | 'down';

/**
 * Label gaze relative to the baseline from the participant's perspective.
 * Image right corresponds to the participant's left in unmirrored video.
 */
export function gazeDirection(dYawImgDeg: number, dPitchDownDeg: number): GazeDirection {
  if (Math.abs(dYawImgDeg) >= Math.abs(dPitchDownDeg)) return dYawImgDeg > 0 ? 'left' : 'right';
  return dPitchDownDeg > 0 ? 'down' : 'up';
}
