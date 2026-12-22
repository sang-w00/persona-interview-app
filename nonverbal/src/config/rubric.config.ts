/**
 * Source of truth for the camera thresholds documented in nonverbal/docs/RUBRIC.md.
 * These initial thresholds need calibration. Bump the rubric version when changing them.
 */

export const RUBRIC_VERSION = '0.1.0';

export type RuleId =
  | 'gaze_away'
  | 'face_out_of_frame'
  | 'hand_face_contact'
  | 'head_tilt'
  | 'body_lean_lateral'
  | 'slouch_or_too_close';

export type Severity = 'caution' | 'improve';
export type ModelName = 'face' | 'pose' | 'hand';

export interface SeverityStep {
  /** Minimum duration in milliseconds. Keep severity steps in ascending order. */
  minDurationMs: number;
  severity: Severity;
}

export interface RuleConfig {
  id: RuleId;
  label: string;
  /** Duration required to confirm an event. */
  minDurationMs: number;
  /** Treat shorter gaps as continuous. */
  gapToleranceMs: number;
  /** Exit threshold equals the entry threshold times hysteresisRatio. */
  hysteresisRatio: number;
  /** Merge consecutive events for this rule inside the window. */
  mergeWindowMs: number;
  severity: SeverityStep[];
  /** Treat results below qualityMinRatio for the required models as missing. */
  requiredModels: ModelName[];
  /** Key suffixes encode units such as degrees, ratios, or rates per second. */
  thresholds: Record<string, number>;
}

const common = { gapToleranceMs: 300, hysteresisRatio: 0.8, mergeWindowMs: 10_000 } as const;

export const RULES: Record<RuleId, RuleConfig> = {
  gaze_away: {
    ...common,
    id: 'gaze_away',
    label: '시선 이탈 지속',
    minDurationMs: 3_000,
    severity: [{ minDurationMs: 3_000, severity: 'caution' }, { minDurationMs: 6_000, severity: 'improve' }],
    requiredModels: ['face'],
    thresholds: { yawDeg: 20, pitchDownDeg: 15, pitchUpDeg: 15 },
  },
  face_out_of_frame: {
    ...common,
    id: 'face_out_of_frame',
    label: '얼굴 화면 이탈·가림',
    minDurationMs: 2_000,
    severity: [{ minDurationMs: 2_000, severity: 'improve' }],
    requiredModels: [], // Missing detections trigger this rule.
    thresholds: { outsideAreaRatio: 0.15 },
  },
  hand_face_contact: {
    ...common,
    id: 'hand_face_contact',
    label: '손-얼굴 접촉',
    minDurationMs: 1_500,
    severity: [{ minDurationMs: 1_500, severity: 'caution' }, { minDurationMs: 4_000, severity: 'improve' }],
    requiredModels: ['face', 'hand'],
    thresholds: {
      faceBoxExpandRatio: 0.1,
      mouthBoxExpandRatio: 0.5,
      minPointsInside: 2,
      /** Maximum hand speed in face widths per second. Ignore quicker passes. */
      maxHandSpeedFaceWidthPerSec: 0.5,
    },
  },
  head_tilt: {
    ...common,
    id: 'head_tilt',
    label: '머리 기울임 지속',
    minDurationMs: 5_000,
    severity: [{ minDurationMs: 5_000, severity: 'caution' }],
    requiredModels: ['face'],
    thresholds: { rollDeg: 15 },
  },
  body_lean_lateral: {
    ...common,
    id: 'body_lean_lateral',
    label: '몸 좌우 기울어짐',
    minDurationMs: 5_000,
    severity: [{ minDurationMs: 5_000, severity: 'caution' }],
    requiredModels: ['pose'],
    thresholds: { shoulderAngleDeg: 10, midpointShiftShoulderWidthRatio: 0.15, minShoulderVisibility: 0.5 },
  },
  slouch_or_too_close: {
    ...common,
    id: 'slouch_or_too_close',
    label: '구부정함·과도한 전방 접근',
    minDurationMs: 8_000,
    severity: [{ minDurationMs: 8_000, severity: 'caution' }],
    requiredModels: ['face', 'pose'],
    thresholds: { noseShoulderDropRatio: 0.25, interPupilGrowRatio: 0.25 },
  },
};

export const CALIBRATION = {
  durationMs: 5_000,
  minDetectionRatio: 0.8,
  maxAttempts: 3,
} as const;

export const QUALITY = {
  bucketMs: 1_000,
  /** Minimum model detection rate over the event interval. */
  ruleMinDetectionRatio: 0.7,
  /** Mark the session unavailable below this face detection rate. */
  sessionMinFaceRatio: 0.5,
  lowFpsThreshold: 5,
} as const;

export const METRICS = {
  gestureSpeedShoulderWidthPerSec: 0.2,
  swayWindowMs: 10_000,
  smileThreshold: 0.4,
  blinkThreshold: 0.5,
} as const;

export const CAPTURE = {
  maxLongEdgePx: 640,
  jpegQuality: 0.8,
  maxPerRule: 8,
  maxPerSession: 40,
  /** Expire local feedback snapshots on startup after this retention period. */
  retentionDays: 2,
} as const;

/**
 * Positive highlights summarize the session separately from rule events.
 * Show up to maxShown results ranked by margin.
 */
export const POSITIVE = {
  maxShown: 2,
  /** P1 requires sustained screen gaze without a high-severity gaze event. */
  stableGaze: { minScreenGazeRatio: 0.85 },
  /** P2 requires gestures in range while answering and no hand contact event. */
  naturalGesture: { minGestureRatio: 0.15, maxGestureRatio: 0.5 },
  /** P3 excludes sessions with tilt, lean, or slouch events. */
  steadyPosture: {},
} as const;

/** Target inference intervals in milliseconds. Stagger models across frames. */
export const MODEL_INTERVAL_MS: Record<ModelName, number> = {
  face: 66, // ~15fps
  pose: 125, // ~8fps
  hand: 100, // ~10fps
};

/** Return null until the minimum duration is reached. */
export function severityFor(rule: RuleConfig, durationMs: number): Severity | null {
  let result: Severity | null = null;
  for (const step of rule.severity) if (durationMs >= step.minDurationMs) result = step.severity;
  return result;
}
