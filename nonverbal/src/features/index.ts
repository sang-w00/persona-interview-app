import { RULES } from '../config/rubric.config';
import type { FrameObservation } from '../types';
import { boxOf, outsideFrameRatio, pxDist } from './geometry';
import { combineGaze, eyeOffset, type EyeOffset, type Gaze } from './gaze';
import { handFaceContact, type HandFaceContact } from './handFace';
import { eyeLineRollDeg, headPoseFromMatrix, noseOffsetX, type HeadPose } from './headPose';
import { FACE } from './landmarkIndex';
import { posture, type Posture } from './posture';

/**
 * Adjust Euler signs so positive yaw points right and positive pitch points down in the image.
 * Verify these provisional signs against noseOffsetX in the harness.
 */
export const HEAD_YAW_SIGN = 1;
export const HEAD_PITCH_SIGN = 1;

export interface FaceFeatures {
  head?: HeadPose;
  eyeLineRollDeg: number;
  noseOffsetX: number;
  eye: EyeOffset | null;
  gaze: Gaze;
  outsideFrameRatio: number;
  /** Normalized face width used to scale hand speed. */
  faceWidth: number;
  /** Interpupillary distance divided by frame width. */
  interPupilRatio: number;
  smile: number;
  blink: number;
  blendshapes: Record<string, number>;
}

export interface FeatureVector {
  tMs: number;
  /** Undefined indicates unavailable data. False indicates no detection. */
  faceDetected?: boolean;
  poseDetected?: boolean;
  handsVisible?: number;
  /** Hand inference time disambiguates observations reused across multiple frames. */
  handsTMs?: number;
  faceTMs?: number;
  face?: FaceFeatures;
  posture?: Posture;
  handFace?: HandFaceContact;
}

const avg = (a?: number, b?: number) => ((a ?? 0) + (b ?? 0)) / 2;

export function computeFeatures(obs: FrameObservation): FeatureVector {
  const { width, height } = obs;
  const out: FeatureVector = { tMs: obs.tMs };

  if (obs.face !== undefined) out.faceDetected = obs.face !== null;
  if (obs.pose !== undefined) out.poseDetected = obs.pose !== null;
  if (obs.hands !== undefined) out.handsVisible = obs.hands?.hands.length ?? 0;
  if (obs.hands) out.handsTMs = obs.hands.tMs;

  if (obs.face) {
    out.faceTMs = obs.face.tMs;
    const lm = obs.face.landmarks;
    const bs = obs.face.blendshapes;
    const head = obs.face.matrix ? headPoseFromMatrix(obs.face.matrix) : undefined;
    const eye = eyeOffset(lm);
    const headYawImg = head ? HEAD_YAW_SIGN * head.yawDeg : 0;
    const headPitchDown = head ? HEAD_PITCH_SIGN * head.pitchDeg : 0;
    const irisL = lm[FACE.leftIris], irisR = lm[FACE.rightIris];
    const box = boxOf(lm);
    out.face = {
      head,
      eyeLineRollDeg: eyeLineRollDeg(lm, width, height),
      noseOffsetX: noseOffsetX(lm),
      eye,
      gaze: combineGaze(headYawImg, headPitchDown, eye),
      outsideFrameRatio: outsideFrameRatio(box),
      faceWidth: box.maxX - box.minX,
      interPupilRatio: irisL && irisR ? pxDist(irisL, irisR, width, height) / width : NaN,
      smile: avg(bs.mouthSmileLeft, bs.mouthSmileRight),
      blink: avg(bs.eyeBlinkLeft, bs.eyeBlinkRight),
      blendshapes: bs,
    };
  }

  if (obs.pose) {
    const p = posture(obs.pose.landmarks, width, height);
    if (p) out.posture = p;
  }

  if (obs.face && obs.hands && obs.hands.hands.length) {
    const t = RULES.hand_face_contact.thresholds;
    out.handFace = handFaceContact(obs.face.landmarks, obs.hands.hands, {
      faceBoxExpandRatio: t.faceBoxExpandRatio,
      mouthBoxExpandRatio: t.mouthBoxExpandRatio,
      minPointsInside: t.minPointsInside,
    });
  }
  return out;
}
