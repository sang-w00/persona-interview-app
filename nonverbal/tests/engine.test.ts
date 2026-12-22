import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultBaseline, type Baseline } from '../src/engine/baseline';
import { RuleEngine, type EngineEmit } from '../src/engine/ruleEngine';
import type { FaceFeatures, FeatureVector } from '../src/features';
import { summarizeHands } from '../src/features/handFace';
import { SessionAccumulator } from '../src/session/summary';

// Exercise state transitions with synthetic observations at 20 frames per second.
const T0 = 1_700_000_000_000;
const DT = 50;

interface Hand { points: number; subtype?: 'mouth_cover' | 'chin_rest' | 'face_touch'; x?: number }

interface Frame {
  gazeYaw?: number;
  gazePitch?: number;
  /** False means undetected. Undefined means unavailable. */
  face?: boolean | 'unknown';
  hand?: Hand;
  /** Hands in model output order. */
  hands?: Hand[];
}

const baseline: Baseline = (() => {
  const b = defaultBaseline();
  return { ...b, source: 'calibrated' };
})();

function fv(i: number, f: Frame = {}): FeatureVector {
  const tMs = T0 + i * DT;
  if (f.face === 'unknown') return { tMs };
  if (f.face === false) return { tMs, faceDetected: false, poseDetected: true, handsVisible: 0 };
  const face = {
    head: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
    eyeLineRollDeg: 0, noseOffsetX: 0, eye: null,
    gaze: { yawDeg: f.gazeYaw ?? 0, pitchDeg: f.gazePitch ?? 0 },
    outsideFrameRatio: 0, faceWidth: 0.3, interPupilRatio: 0.1, smile: 0, blink: 0, blendshapes: {},
  } satisfies FaceFeatures;
  const hands = f.hands ?? (f.hand ? [f.hand] : []);
  const out: FeatureVector = { tMs, faceDetected: true, poseDetected: true, handsVisible: hands.length, face };
  if (hands.length) {
    out.handFace = summarizeHands(hands.map((h, handIndex) => ({
      handIndex, contact: h.points >= 2, pointsInside: h.points, center: { x: h.x ?? 0.5, y: 0.6 }, ...(h.points >= 2 ? { subtype: h.subtype } : {}),
    })));
  }
  return out;
}

/** Expand duration and frame pairs into an input sequence. */
function run(segments: [number, Frame | ((i: number) => Frame)][], engine = new RuleEngine(baseline)) {
  const emits: EngineEmit[] = [];
  let i = 0;
  for (const [ms, frame] of segments) {
    for (let k = 0; k < ms / DT; k++, i++) emits.push(...engine.push(fv(i, typeof frame === 'function' ? frame(i) : frame)));
  }
  emits.push(...engine.flush(T0 + i * DT));
  return { engine, emits, events: engine.events };
}

test('R1: 기준선 대비 30° 4초 → 주의 1건, 방향 기록, 3초 시점에 확정', () => {
  const { events, emits } = run([[1000, {}], [4000, { gazeYaw: 30 }], [1000, {}]]);
  assert.equal(events.length, 1);
  const e = events[0];
  assert.equal(e.ruleId, 'gaze_away');
  assert.equal(e.severity, 'caution');
  assert.equal(e.direction, 'left'); // Image right is the participant's left.
  assert.equal(e.open, false);
  assert.ok(Math.abs(e.endMs - e.startMs - 3950) <= DT, `duration ${e.endMs - e.startMs}`);
  assert.ok(Math.abs(e.confirmedMs - e.startMs - 3000) <= DT);
  assert.deepEqual(emits.filter((x) => x.event.ruleId === 'gaze_away').map((x) => x.type), ['confirmed', 'closed']);
});

test('R1: 6초 이상이면 개선 필요, 2초면 이벤트 없음', () => {
  assert.equal(run([[7000, { gazePitch: 25 }]]).events[0].severity, 'improve');
  assert.equal(run([[7000, { gazePitch: 25 }]]).events[0].direction, 'down');
  assert.equal(run([[2000, { gazeYaw: 30 }], [2000, {}]]).events.length, 0);
});

test('R1: 300ms 미만 끊김은 이어 보고, 더 긴 끊김은 끊는다', () => {
  assert.equal(run([[2000, { gazeYaw: 30 }], [200, {}], [2000, { gazeYaw: 30 }]]).events.length, 1);
  assert.equal(run([[2000, { gazeYaw: 30 }], [600, {}], [2000, { gazeYaw: 30 }]]).events.length, 0);
});

test('히스테리시스: 시작 후 임계의 80%(16°) 이상이면 유지된다', () => {
  const { events } = run([[500, { gazeYaw: 25 }], [4000, { gazeYaw: 18 }], [1000, {}]]);
  assert.equal(events.length, 1);
  assert.ok(events[0].endMs - events[0].startMs >= 4400);
  // An 18-degree deviation cannot start the event.
  assert.equal(run([[5000, { gazeYaw: 18 }]]).events.length, 0);
});

test('병합: 같은 규칙이 10초 안에 다시 확정되면 한 이벤트로 합친다', () => {
  const { events, emits } = run([[4000, { gazeYaw: 30 }], [5000, {}], [4000, { gazeYaw: -30 }], [500, {}]]);
  assert.equal(events.length, 1);
  assert.ok(events[0].endMs - events[0].startMs > 12000);
  assert.ok(emits.some((x) => x.type === 'merged'));
  // Keep events more than ten seconds apart separate.
  assert.equal(run([[4000, { gazeYaw: 30 }], [11000, {}], [4000, { gazeYaw: 30 }]]).events.length, 2);
});

test('R2: 얼굴 미검출 3초 → 개선 필요, 판단 불가 프레임으로는 만들지 않음', () => {
  const r = run([[1000, {}], [3000, { face: false }], [1000, {}]]);
  const e = r.events.find((x) => x.ruleId === 'face_out_of_frame');
  assert.ok(e);
  assert.equal(e.subtype, 'not_detected');
  assert.equal(e.severity, 'improve');
  // Missing face data makes R1 unavailable.
  assert.equal(r.events.filter((x) => x.ruleId === 'gaze_away').length, 0);
  assert.equal(run([[5000, { face: 'unknown' }]]).events.length, 0);
});

test('품질 게이트: 판단 가능한 프레임이 70% 미만이면 확정하지 않는다', () => {
  // Alternating 50 ms gaps pass the gap check but provide only 50 percent coverage.
  const { events } = run([[6000, (i) => (i % 2 ? { gazeYaw: 30 } : { face: 'unknown' })]]);
  assert.equal(events.filter((x) => x.ruleId === 'gaze_away').length, 0);
});

test('R3: 입 가림 2초 → 개선 필요, 빠르게 지나가는 손은 제외', () => {
  const mouth = run([[2000, { hand: { points: 3, subtype: 'mouth_cover' } }], [500, {}]]).events;
  assert.equal(mouth.length, 1);
  assert.equal(mouth[0].subtype, 'mouth_cover');
  assert.equal(mouth[0].severity, 'improve');
  const chin = run([[2000, { hand: { points: 2, subtype: 'chin_rest' } }], [500, {}]]).events;
  assert.equal(chin[0].severity, 'caution');
  // Moving 20 percent of the face width per frame yields four face widths per second.
  const passing = run([[3000, (i) => ({ hand: { points: 3, subtype: 'face_touch', x: 0.3 + (i % 2) * 0.06 } })]]).events;
  assert.equal(passing.length, 0);
});

test('R3: 양손 접촉 → 이벤트 1건, handsInContact 2, 더 심한 유형', () => {
  const both = (i: number): Frame => {
    // Hand order can swap across frames.
    const left: Hand = { points: 3, subtype: 'chin_rest', x: 0.4 }, right: Hand = { points: 3, subtype: 'mouth_cover', x: 0.6 };
    return { hands: i % 2 ? [left, right] : [right, left] };
  };
  const { events } = run([[3000, both], [500, {}]]);
  assert.equal(events.length, 1);
  assert.equal(events[0].measures.handsInContact, 2);
  assert.equal(events[0].subtype, 'mouth_cover');
  assert.equal(events[0].severity, 'improve');
});

test('R3: 한 손은 얼굴에, 다른 손은 빠르게 움직이면 얼굴에 있는 손만 센다', () => {
  const frame = (i: number): Frame => ({ hands: [{ points: 3, subtype: 'chin_rest', x: 0.4 }, { points: 3, subtype: 'face_touch', x: 0.7 + (i % 2) * 0.08 }] });
  const { events } = run([[3000, frame], [500, {}]]);
  assert.equal(events.length, 1);
  assert.equal(events[0].subtype, 'chin_rest');
  assert.equal(events[0].measures.handsInContact, 1);
});

test('flush: 종료 시 진행 중 이벤트를 닫는다', () => {
  const engine = new RuleEngine(baseline);
  for (let i = 0; i < 80; i++) engine.push(fv(i, { gazeYaw: 30 }));
  assert.equal(engine.events[0]?.open, true);
  engine.flush(T0 + 80 * DT);
  assert.equal(engine.events[0].open, false);
  assert.deepEqual(engine.activeRules(), []);
});

test('세션 요약: 처리 멈춤 구간, 얼굴 검출률이 낮으면 분석 불가', () => {
  const acc = new SessionAccumulator();
  const engine = new RuleEngine(baseline);
  for (let i = 0; i < 40; i++) { const f = fv(i, { face: false }); engine.push(f); acc.push(f, engine.lastSignals); }
  // Simulate a hidden tab with no frames for two seconds.
  for (let i = 80; i < 100; i++) { const f = fv(i, {}); engine.push(f); acc.push(f, engine.lastSignals); }
  const s = acc.build({ sessionId: 's', meetingId: 'm', modelVersions: {}, startedAt: T0, endedAt: T0 + 5000, baseline, events: engine.events, droppedEvents: 0, running: false });
  assert.equal(s.quality.missingSpans.length, 1);
  assert.equal(s.quality.missingSpans[0].endMs - s.quality.missingSpans[0].startMs, 2050);
  assert.equal(s.status, 'unavailable');
  assert.equal(s.metrics.screenGazeRatio, null);
  assert.equal(s.clock.unit, 'epoch-ms');
  assert.ok(s.baseline.values.shoulderWidthRatio === null, 'NaN 기준값은 null로 저장');
});

test('세션 요약: 정상 세션의 화면 응시 비율', () => {
  const acc = new SessionAccumulator();
  const engine = new RuleEngine(baseline);
  for (let i = 0; i < 100; i++) { const f = fv(i, { gazeYaw: i < 75 ? 0 : 30 }); engine.push(f); acc.push(f, engine.lastSignals); }
  const s = acc.build({ sessionId: 's', meetingId: 'm', modelVersions: {}, startedAt: T0, endedAt: T0 + 5000, baseline, events: engine.events, droppedEvents: 0, running: false });
  assert.equal(s.status, 'succeeded');
  assert.equal(s.metrics.screenGazeRatio, 0.75);
  assert.equal(s.quality.meanFps, 20.2);
});
