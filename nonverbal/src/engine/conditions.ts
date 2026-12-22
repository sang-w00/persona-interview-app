import { RULES, type RuleId } from '../config/rubric.config';
import type { FeatureVector } from '../features';
import { gazeDirection, type GazeDirection } from '../features/gaze';
import { summarizeHands } from '../features/handFace';
import { deltas, type Baseline } from './baseline';

/**
 * Evaluate each rule for one frame.
 * The maximum measurement-to-threshold ratio triggers at 1 and persists down to hysteresisRatio.
 * An undefined level indicates a missing model result and counts against detection quality.
 */
export interface RuleSignal {
  level?: number;
  subtype?: string;
  direction?: GazeDirection;
  measures?: Record<string, number>;
}

export type RuleSignals = Record<RuleId, RuleSignal>;

export interface ConditionContext {
  baseline: Baseline;
  /** Per-hand speed in face widths per second, ordered like fv.handFace.hands. */
  handSpeeds?: (number | undefined)[];
}

const finite = (v: number | undefined): v is number => typeof v === 'number' && Number.isFinite(v);
const maxOf = (...xs: (number | undefined)[]) => {
  const ok = xs.filter(finite);
  return ok.length ? Math.max(...ok) : undefined;
};

export function evaluateRules(fv: FeatureVector, ctx: ConditionContext): RuleSignals {
  const d = deltas(fv, ctx.baseline);
  const b = ctx.baseline.values;
  const face = fv.faceDetected === true ? fv.face : undefined;
  const out = {} as RuleSignals;

  // R1 needs a visible face. R2 covers missing detections.
  {
    const t = RULES.gaze_away.thresholds;
    const dy = d.gazeYawDeg, dp = d.gazePitchDeg;
    if (!face || !finite(dy) || !finite(dp)) out.gaze_away = {};
    else out.gaze_away = {
      level: Math.max(Math.abs(dy) / t.yawDeg, dp >= 0 ? dp / t.pitchDownDeg : -dp / t.pitchUpDeg),
      direction: gazeDirection(dy, dp),
      measures: { gazeYawDeltaDeg: dy, gazePitchDeltaDeg: dp },
    };
  }

  // R2 includes occluded faces and missing detections.
  {
    const t = RULES.face_out_of_frame.thresholds;
    if (fv.faceDetected === undefined) out.face_out_of_frame = {};
    else if (fv.faceDetected === false) out.face_out_of_frame = { level: 2, subtype: 'not_detected', measures: { outsideAreaRatio: 1 } };
    else {
      const r = fv.face?.outsideFrameRatio ?? 0;
      out.face_out_of_frame = { level: r / t.outsideAreaRatio, subtype: 'partially_out', measures: { outsideAreaRatio: r } };
    }
  }

  // R3 needs both face and hand landmarks.
  {
    const t = RULES.hand_face_contact.thresholds;
    if (!face || fv.handsVisible === undefined) out.hand_face_contact = {};
    else if (!fv.handFace || fv.handsVisible === 0) out.hand_face_contact = { level: 0 };
    else {
      // Ignore passing hands and newly detected hands with unknown speed.
      // Use the largest remaining overlap.
      const resting = fv.handFace.hands.filter((_h, i) => {
        const v = ctx.handSpeeds?.[i];
        return finite(v) && v <= t.maxHandSpeedFaceWidthPerSec;
      });
      const r = summarizeHands(resting);
      const speeds = resting.map((h) => ctx.handSpeeds?.[fv.handFace!.hands.indexOf(h)]).filter(finite);
      out.hand_face_contact = {
        level: r.pointsInside / t.minPointsInside,
        subtype: r.subtype,
        measures: {
          pointsInside: r.pointsInside,
          handsInContact: r.handsInContact,
          ...(speeds.length ? { handSpeedFaceWidthPerSec: Math.max(...speeds) } : {}),
        },
      };
    }
  }

  // R4 measures head tilt.
  {
    const t = RULES.head_tilt.thresholds;
    const dr = d.headRollDeg;
    out.head_tilt = !face || !finite(dr) ? {} : { level: Math.abs(dr) / t.rollDeg, measures: { rollDeltaDeg: dr } };
  }

  // R5 requires visible shoulders to measure lateral lean.
  {
    const t = RULES.body_lean_lateral.thresholds;
    const p = fv.poseDetected === true ? fv.posture : undefined;
    if (!p || p.minVisibility < t.minShoulderVisibility || !finite(d.shoulderAngleDeg)) out.body_lean_lateral = {};
    else {
      const midShift = finite(d.shoulderMidX) && finite(b.shoulderWidthRatio) && b.shoulderWidthRatio > 0 ? Math.abs(d.shoulderMidX) / b.shoulderWidthRatio : undefined;
      out.body_lean_lateral = {
        level: maxOf(Math.abs(d.shoulderAngleDeg) / t.shoulderAngleDeg, finite(midShift) ? midShift / t.midpointShiftShoulderWidthRatio : undefined),
        measures: { shoulderAngleDeltaDeg: d.shoulderAngleDeg, ...(finite(midShift) ? { midpointShiftShoulderWidthRatio: midShift } : {}) },
      };
    }
  }

  // R6 needs calibrated size measurements to detect slouching or close framing.
  {
    const t = RULES.slouch_or_too_close.thresholds;
    const p = fv.poseDetected === true ? fv.posture : undefined;
    const noseDrop = p && finite(d.noseShoulderRatio) && b.noseShoulderRatio > 0 ? -d.noseShoulderRatio / b.noseShoulderRatio : undefined;
    const pupilGrow = face && finite(d.interPupilRatio) && b.interPupilRatio > 0 ? d.interPupilRatio / b.interPupilRatio : undefined;
    const slouch = finite(noseDrop) ? noseDrop / t.noseShoulderDropRatio : undefined;
    const close = finite(pupilGrow) ? pupilGrow / t.interPupilGrowRatio : undefined;
    const level = maxOf(slouch, close);
    out.slouch_or_too_close = level === undefined ? {} : {
      level,
      subtype: (slouch ?? -Infinity) >= (close ?? -Infinity) ? 'slouch' : 'too_close',
      measures: { ...(finite(noseDrop) ? { noseShoulderDropRatio: noseDrop } : {}), ...(finite(pupilGrow) ? { interPupilGrowRatio: pupilGrow } : {}) },
    };
  }
  return out;
}

/** Return undefined when screen gaze relative to baseline cannot be determined. */
export function isScreenGaze(signal: RuleSignal): boolean | undefined {
  return signal.level === undefined ? undefined : signal.level < 1;
}
