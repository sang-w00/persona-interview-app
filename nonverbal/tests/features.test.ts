import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RULES, severityFor } from '../src/config/rubric.config';
import { computeBaseline, deltas } from '../src/engine/baseline';
import { computeFeatures, type FeatureVector } from '../src/features';
import { gazeDirection, eyeOffset } from '../src/features/gaze';
import { outsideFrameRatio } from '../src/features/geometry';
import { handFaceContact } from '../src/features/handFace';
import { headPoseFromMatrix } from '../src/features/headPose';
import { FACE, HAND, POSE } from '../src/features/landmarkIndex';
import { posture } from '../src/features/posture';
import type { FrameObservation, Pt } from '../src/types';

const D = Math.PI / 180;
const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

/** Column-major 4x4 rotation for Rz(roll) × Ry(yaw) × Rx(pitch). */
function matrixFromEuler(yawDeg: number, pitchDeg: number, rollDeg: number): number[] {
  const [y, p, r] = [yawDeg * D, pitchDeg * D, rollDeg * D];
  const Rx = [[1, 0, 0], [0, Math.cos(p), -Math.sin(p)], [0, Math.sin(p), Math.cos(p)]];
  const Ry = [[Math.cos(y), 0, Math.sin(y)], [0, 1, 0], [-Math.sin(y), 0, Math.cos(y)]];
  const Rz = [[Math.cos(r), -Math.sin(r), 0], [Math.sin(r), Math.cos(r), 0], [0, 0, 1]];
  const mul = (A: number[][], B: number[][]) => A.map((row, i) => B[0].map((_, j) => row.reduce((s, _v, k) => s + A[i][k] * B[k][j], 0)));
  const R = mul(mul(Rz, Ry), Rx);
  const m = new Array(16).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) m[j * 4 + i] = R[i][j];
  m[15] = 1;
  return m;
}

/** Generate 478 normalized landmarks for a frontal face. */
function syntheticFace(irisShiftX = 0): Pt[] {
  const lm: Pt[] = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.45 }));
  const set = (i: number, x: number, y: number) => { lm[i] = { x, y }; };
  // Face contour bounds.
  set(FACE.forehead, 0.5, 0.25); set(FACE.chin, 0.5, 0.65); set(234, 0.38, 0.45); set(454, 0.62, 0.45);
  // Participant's right eye at image left.
  set(FACE.rightEyeOuter, 0.42, 0.4); set(FACE.rightEyeInner, 0.47, 0.4); set(FACE.rightEyeUpper, 0.445, 0.39); set(FACE.rightEyeLower, 0.445, 0.41);
  set(FACE.rightIris, 0.445 + irisShiftX, 0.4);
  // Participant's left eye.
  set(FACE.leftEyeInner, 0.53, 0.4); set(FACE.leftEyeOuter, 0.58, 0.4); set(FACE.leftEyeUpper, 0.555, 0.39); set(FACE.leftEyeLower, 0.555, 0.41);
  set(FACE.leftIris, 0.555 + irisShiftX, 0.4);
  set(FACE.noseTip, 0.5, 0.47);
  // Lips.
  for (const [i, x, y] of [[61, 0.47, 0.55], [291, 0.53, 0.55], [0, 0.5, 0.53], [17, 0.5, 0.57], [13, 0.5, 0.545], [14, 0.5, 0.555], [78, 0.475, 0.55], [308, 0.525, 0.55]] as const) set(i, x, y);
  return lm;
}

function syntheticPose(leftShoulderY = 0.8): Pt[] {
  const lm: Pt[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.9 }));
  lm[POSE.nose] = { x: 0.5, y: 0.47, visibility: 0.99 };
  lm[POSE.leftShoulder] = { x: 0.7, y: leftShoulderY, visibility: 0.95 };
  lm[POSE.rightShoulder] = { x: 0.3, y: 0.8, visibility: 0.95 };
  return lm;
}

/** Cluster 21 hand landmarks around the supplied center. */
function syntheticHand(cx: number, cy: number): Pt[] {
  return Array.from({ length: 21 }, (_, i) => ({ x: cx + ((i % 5) - 2) * 0.005, y: cy + (Math.floor(i / 5) - 2) * 0.005 }));
}

test('headPoseFromMatrix: Euler 분해가 합성 행렬을 복원한다', () => {
  for (const [y, p, r] of [[0, 0, 0], [25, 0, 0], [-30, 10, 5], [10, -20, -15]]) {
    const pose = headPoseFromMatrix(matrixFromEuler(y, p, r));
    close(pose.yawDeg, y, 1e-6);
    close(pose.pitchDeg, p, 1e-6);
    close(pose.rollDeg, r, 1e-6);
  }
});

test('eyeOffset: 홍채 이동 방향과 크기', () => {
  close(eyeOffset(syntheticFace(0))!.offX, 0);
  const shifted = eyeOffset(syntheticFace(0.01))!; // An eye width of 0.05 gives a positive offset of 0.2.
  close(shifted.offX, 0.2, 1e-9);
});

test('gazeDirection: 이미지 +x는 사용자 왼쪽', () => {
  assert.equal(gazeDirection(25, 3), 'left');
  assert.equal(gazeDirection(-25, 3), 'right');
  assert.equal(gazeDirection(2, 18), 'down');
  assert.equal(gazeDirection(2, -18), 'up');
});

test('outsideFrameRatio', () => {
  close(outsideFrameRatio({ minX: 0.2, minY: 0.2, maxX: 0.6, maxY: 0.6 }), 0);
  close(outsideFrameRatio({ minX: -0.2, minY: 0.2, maxX: 0.2, maxY: 0.6 }), 0.5);
});

test('posture: 어깨 기울기·너비·코 높이', () => {
  const level = posture(syntheticPose(0.8), 640, 480)!;
  close(level.shoulderAngleDeg, 0);
  close(level.midX, 0.5);
  close(level.shoulderWidthRatio, 0.4);
  close(level.noseShoulderRatio, ((0.8 - 0.47) * 480) / (0.4 * 640));
  const tilted = posture(syntheticPose(0.9), 640, 480)!; // A lower left shoulder yields a positive angle.
  assert.ok(tilted.shoulderAngleDeg > 10);
});

const opt = { faceBoxExpandRatio: 0.1, mouthBoxExpandRatio: 0.5, minPointsInside: 2 };

test('handFaceContact: 입 가림 / 턱 괴기 / 얼굴 밖', () => {
  const face = syntheticFace();
  const mouth = handFaceContact(face, [syntheticHand(0.5, 0.55)], opt);
  assert.equal(mouth.contact, true);
  assert.equal(mouth.subtype, 'mouth_cover');

  const chin = handFaceContact(face, [syntheticHand(0.42, 0.62)], opt);
  assert.equal(chin.contact, true);
  assert.equal(chin.subtype, 'chin_rest');

  const away = handFaceContact(face, [syntheticHand(0.85, 0.85)], opt);
  assert.equal(away.contact, false);
  assert.equal(away.subtype, undefined);
  assert.equal(HAND.tips.length, 5);
});

test('handFaceContact: 양손을 손마다 판정하고 더 심한 하위 유형을 대표로 쓴다', () => {
  const face = syntheticFace();
  const both = handFaceContact(face, [syntheticHand(0.42, 0.62), syntheticHand(0.5, 0.55)], opt);
  assert.equal(both.contact, true);
  assert.equal(both.handsInContact, 2);
  assert.equal(both.subtype, 'mouth_cover');
  assert.deepEqual(both.hands.map((h) => h.subtype), ['chin_rest', 'mouth_cover']);

  const one = handFaceContact(face, [syntheticHand(0.85, 0.85), syntheticHand(0.42, 0.62)], opt);
  assert.equal(one.handsInContact, 1);
  assert.equal(one.subtype, 'chin_rest');
  assert.deepEqual(one.hands.map((h) => h.contact), [false, true]);
});

function obs(partial: Partial<FrameObservation>): FrameObservation {
  return { tMs: 0, width: 640, height: 480, face: undefined, pose: undefined, hands: undefined, ...partial };
}

test('computeFeatures: undefined(판단 불가)와 null(미검출)을 구분한다', () => {
  const unknown = computeFeatures(obs({}));
  assert.equal(unknown.faceDetected, undefined);
  const missing = computeFeatures(obs({ face: null, pose: null, hands: null }));
  assert.equal(missing.faceDetected, false);
  assert.equal(missing.poseDetected, false);
  assert.equal(missing.handsVisible, 0);
});

test('baseline + deltas: 고개 25° 회전이 R1 임계를 넘는다', () => {
  const frame = (yaw: number, t: number): FeatureVector => computeFeatures(obs({
    tMs: t,
    face: { tMs: t, landmarks: syntheticFace(), blendshapes: {}, matrix: matrixFromEuler(yaw, 0, 0) },
    pose: { tMs: t, landmarks: syntheticPose() },
  }));
  const calib = Array.from({ length: 50 }, (_, i) => frame(i % 2 ? 2 : -2, i * 100));
  const baseline = computeBaseline(calib)!;
  assert.equal(baseline.source, 'calibrated');
  close(baseline.values.headYawDeg, 0, 1e-6);
  const d = deltas(frame(25, 6000), baseline);
  assert.ok(Math.abs(d.gazeYawDeg!) > RULES.gaze_away.thresholds.yawDeg);
});

test('computeBaseline: 검출률이 부족하면 null', () => {
  const none = Array.from({ length: 50 }, (_, i) => computeFeatures(obs({ tMs: i, face: null, pose: null })));
  assert.equal(computeBaseline(none), null);
});

test('severityFor: 지속 시간 단계', () => {
  assert.equal(severityFor(RULES.gaze_away, 2_000), null);
  assert.equal(severityFor(RULES.gaze_away, 3_500), 'caution');
  assert.equal(severityFor(RULES.gaze_away, 7_000), 'improve');
});
