import { QUALITY, RULES, severityFor, type RuleId, type Severity } from '../config/rubric.config';
import type { FeatureVector } from '../features';
import type { Baseline } from './baseline';
import { evaluateRules, type RuleSignal, type RuleSignals } from './conditions';

/** Confirmed camera event with epoch timestamps in milliseconds. */
export interface NonverbalEvent {
  id: string;
  ruleId: RuleId;
  subtype?: string;
  direction?: string;
  startMs: number;
  endMs: number;
  /** Moment the duration threshold was reached and capture began. */
  confirmedMs: number;
  peakMs: number;
  severity: Severity;
  /** True until the event ends. */
  open: boolean;
  /** Peak deviation measurements and duration. */
  measures: Record<string, number>;
  /** Fraction of frames with sufficient evidence. */
  knownRatio: number;
  /** Local IndexedDB key excluded from server and model requests. */
  captureIds: string[];
}

export type EngineEmit =
  | { type: 'confirmed'; event: NonverbalEvent }
  | { type: 'merged'; event: NonverbalEvent }
  | { type: 'closed'; event: NonverbalEvent };

interface RuleState {
  phase: 'idle' | 'candidate' | 'active';
  startMs: number;
  lastOnMs: number;
  frames: number;
  knownFrames: number;
  peakLevel: number;
  peakMs: number;
  peakMeasures: Record<string, number>;
  subtypes: Map<string, number>;
  /** Maximum observed value across the interval, such as the number of hands touching the face. */
  maxMeasures: Record<string, number>;
  directions: Map<string, number>;
  event?: NonverbalEvent;
}

export const MAX_EVENTS = 200;
const HAND_SPEED_ALPHA = 0.4;
const MAX_KEYS = ['handsInContact'] as const;

const idle = (): RuleState => ({ phase: 'idle', startMs: 0, lastOnMs: 0, frames: 0, knownFrames: 0, peakLevel: 0, peakMs: 0, peakMeasures: {}, subtypes: new Map(), directions: new Map(), maxMeasures: {} });
const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`);

/**
 * Each rule runs its own state machine.
 * A candidate becomes active after passing duration and quality checks.
 * The exit threshold uses hysteresisRatio.
 * Bridge gaps shorter than gapToleranceMs. Missing evidence counts as a failed condition.
 * Merge a repeated event with its predecessor within mergeWindowMs.
 */
export class RuleEngine {
  readonly events: NonverbalEvent[] = [];
  droppedEvents = 0;
  private states = new Map<RuleId, RuleState>();
  /** Track position and smoothed speed by nearest hand because model ordering can change. */
  private prevHands: { tMs: number; x: number; y: number; speed?: number }[] = [];
  private handSpeeds: (number | undefined)[] = [];
  private lastHandsTMs?: number;
  lastSignals?: RuleSignals;

  constructor(private baseline: Baseline) {
    for (const id of Object.keys(RULES) as RuleId[]) this.states.set(id, idle());
  }

  setBaseline(baseline: Baseline) {
    this.baseline = baseline;
  }

  /** Rules currently matched, including candidates. */
  activeRules(): RuleId[] {
    return [...this.states].filter(([, s]) => s.phase !== 'idle').map(([id]) => id);
  }

  push(fv: FeatureVector): EngineEmit[] {
    this.updateHandSpeed(fv);
    const signals = evaluateRules(fv, { baseline: this.baseline, handSpeeds: this.handSpeeds });
    this.lastSignals = signals;
    const emits: EngineEmit[] = [];
    for (const id of Object.keys(RULES) as RuleId[]) this.step(id, signals[id], fv.tMs, emits);
    return emits;
  }

  /** Close active rules when the session ends. */
  flush(tMs: number): EngineEmit[] {
    const emits: EngineEmit[] = [];
    for (const [id, s] of this.states) if (s.phase !== 'idle') this.end(id, s, Math.min(s.lastOnMs, tMs), emits);
    return emits;
  }

  private updateHandSpeed(fv: FeatureVector) {
    const hands = fv.handFace?.hands ?? [], fw = fv.face?.faceWidth;
    if (!hands.length || !fw || fw <= 0) { this.prevHands = []; this.handSpeeds = []; this.lastHandsTMs = undefined; return; }
    // Reuse speed for repeated inference results to avoid artificial zero samples.
    if (fv.handsTMs !== undefined && fv.handsTMs === this.lastHandsTMs) return;
    this.lastHandsTMs = fv.handsTMs;
    const tMs = fv.handsTMs ?? fv.tMs;
    const prev = this.prevHands;
    const used = new Set<number>();
    const next = hands.map((h) => {
      // Match each previous hand at most once by distance.
      let best = -1, bestDist = Infinity;
      prev.forEach((p, i) => {
        const d = Math.hypot(h.center.x - p.x, h.center.y - p.y);
        if (!used.has(i) && d < bestDist) { best = i; bestDist = d; }
      });
      const p = best >= 0 ? prev[best] : undefined;
      if (best >= 0) used.add(best);
      const dt = p ? (tMs - p.tMs) / 1000 : 0;
      let speed: number | undefined;
      if (p && dt > 0 && dt <= 0.5) {
        const v = bestDist / fw / dt;
        speed = p.speed === undefined ? v : p.speed + HAND_SPEED_ALPHA * (v - p.speed);
      }
      return { tMs, x: h.center.x, y: h.center.y, speed };
    });
    this.prevHands = next;
    this.handSpeeds = next.map((h) => h.speed);
  }

  private step(id: RuleId, sig: RuleSignal, tMs: number, emits: EngineEmit[]) {
    const rule = RULES[id];
    const s = this.states.get(id)!;
    const known = sig.level !== undefined;
    const level = sig.level ?? 0;
    const on = known && (s.phase === 'idle' ? level >= 1 : level >= rule.hysteresisRatio);

    if (s.phase === 'idle') {
      if (!on) return;
      Object.assign(s, idle(), { phase: 'candidate', startMs: tMs, lastOnMs: tMs });
    } else if (!on && tMs - s.lastOnMs > rule.gapToleranceMs) {
      this.end(id, s, s.lastOnMs, emits);
      return;
    }

    s.frames++;
    if (known) s.knownFrames++;
    if (on) {
      s.lastOnMs = tMs;
      if (sig.subtype) bump(s.subtypes, sig.subtype);
      if (sig.direction) bump(s.directions, sig.direction);
      if (level >= s.peakLevel) { s.peakLevel = level; s.peakMs = tMs; s.peakMeasures = { ...sig.measures }; }
      for (const key of MAX_KEYS) {
        const v = sig.measures?.[key];
        if (v !== undefined && v > (s.maxMeasures[key] ?? -Infinity)) s.maxMeasures[key] = v;
      }
    }

    if (s.event) {
      this.fill(s.event, id, s);
    } else if (s.phase === 'candidate' && s.lastOnMs - s.startMs >= rule.minDurationMs && s.knownFrames / s.frames >= QUALITY.ruleMinDetectionRatio) {
      s.phase = 'active';
      const prev = [...this.events].reverse().find((e) => e.ruleId === id);
      if (prev && !prev.open && s.startMs - prev.endMs <= rule.mergeWindowMs) {
        prev.open = true;
        s.event = prev;
        s.startMs = prev.startMs;
        this.fill(prev, id, s);
        emits.push({ type: 'merged', event: prev });
      } else if (this.events.length >= MAX_EVENTS) {
        this.droppedEvents++;
      } else {
        const event: NonverbalEvent = {
          id: newId(), ruleId: id, startMs: s.startMs, endMs: s.lastOnMs, confirmedMs: tMs, peakMs: s.peakMs,
          severity: 'caution', open: true, measures: {}, knownRatio: 1, captureIds: [],
        };
        this.fill(event, id, s);
        this.events.push(event);
        s.event = event;
        emits.push({ type: 'confirmed', event });
      }
    }
  }

  private fill(e: NonverbalEvent, id: RuleId, s: RuleState) {
    e.endMs = s.lastOnMs;
    const durationMs = e.endMs - e.startMs;
    // Keep the largest peak across merged intervals.
    if (e.measures.peakLevel === undefined || s.peakLevel >= e.measures.peakLevel) {
      e.peakMs = s.peakMs;
      e.measures = { ...s.peakMeasures, peakLevel: round(s.peakLevel) };
    }
    for (const [key, v] of Object.entries(s.maxMeasures)) e.measures[key] = Math.max(v, e.measures[key] ?? -Infinity);
    e.measures.durationMs = durationMs;
    e.knownRatio = round(s.frames ? s.knownFrames / s.frames : 1);
    const subtype = mostFrequent(s.subtypes), direction = mostFrequent(s.directions);
    if (subtype) e.subtype = subtype;
    if (direction) e.direction = direction;
    let severity = severityFor(RULES[id], durationMs) ?? 'caution';
    if (id === 'hand_face_contact' && e.subtype === 'mouth_cover') severity = 'improve';
    e.severity = severity;
  }

  private end(id: RuleId, s: RuleState, endMs: number, emits: EngineEmit[]) {
    if (s.event) {
      s.lastOnMs = endMs;
      this.fill(s.event, id, s);
      s.event.open = false;
      emits.push({ type: 'closed', event: s.event });
    }
    this.states.set(id, idle());
  }
}

const round = (v: number, k = 1000) => Math.round(v * k) / k;
const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
const mostFrequent = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1])[0]?.[0];
