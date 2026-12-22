import { mediaClockId } from '../time';
import { METRICS, QUALITY, RUBRIC_VERSION } from '../config/rubric.config';
import type { Baseline } from '../engine/baseline';
import { isScreenGaze, type RuleSignals } from '../engine/conditions';
import type { NonverbalEvent } from '../engine/ruleEngine';
import type { FeatureVector } from '../features';

export type NonverbalStatus = 'running' | 'succeeded' | 'failed' | 'unavailable';

/**
 * A session record can be stored and exported as JSON without images.
 * All timestamps use epoch milliseconds. Convert transcript seconds before alignment.
 */
export interface NonverbalSession {
  schemaVersion: 1;
  sessionId: string;
  /** Meeting ID or the harness placeholder. */
  meetingId: string;
  rubricVersion: string;
  modelVersions: Record<string, string>;
  status: NonverbalStatus;
  error?: string;
  clock: { unit: 'epoch-ms'; id?: string; startedAt: number; endedAt?: number };
  gazeSpans?: { startMs: number; endMs: number }[];
  baseline: { source: Baseline['source']; savedAt?: number; values: Record<string, number | null> };
  quality: {
    frames: number;
    meanFps: number;
    lowFps: boolean;
    faceDetectedRatio: number;
    poseDetectedRatio: number;
    /** Intervals longer than a second with no incoming frames. */
    missingSpans: { startMs: number; endMs: number; reason: 'no_frames' }[];
    droppedEvents: number;
  };
  /** Informational metrics are null when unavailable. */
  metrics: { screenGazeRatio: number | null; smileRatio: number | null; blinkPerMin: number | null };
  events: NonverbalEvent[];
}

const MISSING_GAP_MS = 1_000;
const ratio = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 1000 : null);

/** Accumulate per-frame quality and descriptive measurements. */
export class SessionAccumulator {
  // Keep continuous observations separate from the rubric's longer, merged warning events.
  private gazeSpans: { startMs: number; endMs: number }[] = [];
  private gazeStart?: number;
  private lastFaceAt?: number;

  private observeGaze(at: number | undefined, away: boolean) {
    if (!away || at === undefined) { this.gazeStart = undefined; return; }
    if (at === this.lastFaceAt) return;
    if (this.lastFaceAt === undefined || at - this.lastFaceAt > 350) this.gazeStart = undefined;
    this.lastFaceAt = at;
    this.gazeStart ??= at;
    if (at - this.gazeStart < 600) return;
    const startMs = Math.round(this.gazeStart), endMs = Math.round(at);
    const last = this.gazeSpans.at(-1);
    if (last?.startMs === startMs) last.endMs = endMs;
    else if (this.gazeSpans.length < 1200) this.gazeSpans.push({ startMs, endMs });
  }
  private frames = 0;
  private faceKnown = 0;
  private faceOn = 0;
  private poseKnown = 0;
  private poseOn = 0;
  private gazeKnown = 0;
  private gazeOnScreen = 0;
  private smileFrames = 0;
  private blinks = 0;
  private blinkClosed = false;
  private firstMs?: number;
  private lastMs?: number;
  readonly missingSpans: NonverbalSession['quality']['missingSpans'] = [];

  push(fv: FeatureVector, signals?: RuleSignals) {
    if (this.lastMs !== undefined && fv.tMs - this.lastMs > MISSING_GAP_MS) {
      this.missingSpans.push({ startMs: Math.round(this.lastMs), endMs: Math.round(fv.tMs), reason: 'no_frames' });
    }
    this.firstMs ??= fv.tMs;
    this.lastMs = fv.tMs;
    this.frames++;
    this.observeGaze(fv.faceTMs, (signals?.gaze_away.level ?? 0) >= 1);
    if (fv.faceDetected !== undefined) { this.faceKnown++; if (fv.faceDetected) this.faceOn++; }
    if (fv.poseDetected !== undefined) { this.poseKnown++; if (fv.poseDetected) this.poseOn++; }
    const onScreen = signals ? isScreenGaze(signals.gaze_away) : undefined;
    if (onScreen !== undefined) { this.gazeKnown++; if (onScreen) this.gazeOnScreen++; }
    if (fv.faceDetected && fv.face) {
      if (fv.face.smile >= METRICS.smileThreshold) this.smileFrames++;
      const closed = fv.face.blink >= METRICS.blinkThreshold;
      if (closed && !this.blinkClosed) this.blinks++;
      this.blinkClosed = closed;
    }
  }

  build(args: {
    sessionId: string;
    meetingId: string;
    modelVersions: Record<string, string>;
    startedAt: number;
    endedAt?: number;
    baseline: Baseline;
    baselineSavedAt?: number;
    events: NonverbalEvent[];
    droppedEvents: number;
    running: boolean;
    error?: string;
  }): NonverbalSession {
    const durationSec = this.firstMs !== undefined && this.lastMs !== undefined ? (this.lastMs - this.firstMs) / 1000 : 0;
    const meanFps = durationSec > 0 ? Math.round((this.frames / durationSec) * 10) / 10 : 0;
    const faceRatio = ratio(this.faceOn, this.faceKnown) ?? 0;
    const faceMinutes = durationSec / 60;
    let status: NonverbalStatus = args.running ? 'running' : 'succeeded';
    let error = args.error;
    if (args.error) status = 'failed';
    else if (!args.running && faceRatio < QUALITY.sessionMinFaceRatio) {
      status = 'unavailable';
      error = `얼굴 검출률 ${Math.round(faceRatio * 100)}%로 분석 기준(${QUALITY.sessionMinFaceRatio * 100}%)에 못 미칩니다.`;
    }
    const metricsOk = status === 'succeeded' || status === 'running';
    return {
      schemaVersion: 1,
      sessionId: args.sessionId,
      meetingId: args.meetingId,
      rubricVersion: RUBRIC_VERSION,
      modelVersions: args.modelVersions,
      status,
      ...(error ? { error } : {}),
      gazeSpans: this.gazeSpans.map(span => ({ ...span })),
      clock: { unit: 'epoch-ms', id: mediaClockId(), startedAt: Math.round(args.startedAt), ...(args.endedAt ? { endedAt: Math.round(args.endedAt) } : {}) },
      baseline: {
        source: args.baseline.source,
        ...(args.baselineSavedAt ? { savedAt: args.baselineSavedAt } : {}),
        values: Object.fromEntries(Object.entries(args.baseline.values).map(([k, v]) => [k, Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : null])),
      },
      quality: {
        frames: this.frames,
        meanFps,
        lowFps: meanFps < QUALITY.lowFpsThreshold,
        faceDetectedRatio: faceRatio,
        poseDetectedRatio: ratio(this.poseOn, this.poseKnown) ?? 0,
        missingSpans: [...this.missingSpans],
        droppedEvents: args.droppedEvents,
      },
      metrics: {
        screenGazeRatio: metricsOk ? ratio(this.gazeOnScreen, this.gazeKnown) : null,
        smileRatio: metricsOk ? ratio(this.smileFrames, this.faceOn) : null,
        blinkPerMin: metricsOk && faceMinutes > 0.5 ? Math.round((this.blinks / faceMinutes) * 10) / 10 : null,
      },
      events: args.events.map((e) => ({ ...e, measures: { ...e.measures }, captureIds: [...e.captureIds] })),
    };
  }
}
