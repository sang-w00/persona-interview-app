/**
 * Features and rules depend on these provider-independent observation types.
 * Use normalized coordinates in unmirrored frames and epoch milliseconds.
 */

export interface Pt {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
}

export interface FaceObservation {
  tMs: number;
  /** 478 points including iris indices 468 through 477. */
  landmarks: Pt[];
  /** Blendshape scores between zero and one. */
  blendshapes: Record<string, number>;
  /** Column-major 4x4 face transform from MediaPipe Matrix.data. */
  matrix?: number[];
}

export interface PoseObservation {
  tMs: number;
  /** 33 landmarks. */
  landmarks: Pt[];
}

export interface HandsObservation {
  tMs: number;
  /** 21 landmarks per hand. */
  hands: Pt[][];
  /** Handedness from MediaPipe. */
  handedness: string[];
}

/**
 * Most recent observations at a single instant.
 * Undefined means the model has no current result.
 * Null means the model ran without a detection.
 */
export interface FrameObservation {
  tMs: number;
  width: number;
  height: number;
  face: FaceObservation | null | undefined;
  pose: PoseObservation | null | undefined;
  hands: HandsObservation | null | undefined;
}

export type ModelKey = 'face' | 'pose' | 'hand';
