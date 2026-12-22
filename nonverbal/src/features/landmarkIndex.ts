/** Landmark indices use the subject's anatomical left and right. */

export const FACE = {
  // Participant's right eye at image left.
  rightEyeOuter: 33,
  rightEyeInner: 133,
  rightEyeUpper: 159,
  rightEyeLower: 145,
  rightIris: 468,
  // Participant's left eye.
  leftEyeInner: 362,
  leftEyeOuter: 263,
  leftEyeUpper: 386,
  leftEyeLower: 374,
  leftIris: 473,
  noseTip: 1,
  chin: 152,
  forehead: 10,
  lips: [61, 291, 0, 17, 13, 14, 78, 308] as const,
} as const;

export const POSE = {
  nose: 0,
  leftShoulder: 11,
  rightShoulder: 12,
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
} as const;

export const HAND = {
  wrist: 0,
  tips: [4, 8, 12, 16, 20] as const,
  palm: [0, 5, 9, 13, 17] as const,
} as const;
