import { CALIBRATION, CAPTURE, type RuleId } from '../config/rubric.config';
import { drawOverlay } from '../capture/overlay';
import { captureSnapshot, contactHandIndices, highlightsFor } from '../capture/snapshot';
import { computeBaseline, defaultBaseline, type Baseline } from '../engine/baseline';
import { RuleEngine, type EngineEmit, type NonverbalEvent } from '../engine/ruleEngine';
import { computeFeatures, type FeatureVector } from '../features';
import { createLandmarkers, MODEL_VERSIONS, type Landmarkers, type ModelAssets } from '../models/landmarkers';
import { saveBaseline, type StoredBaseline } from '../storage/baselineStore';
import { purgeExpired, saveCapture, saveSession } from '../storage/idb';
import { nowEpochMs } from '../time';
import type { FrameObservation } from '../types';
import { SessionAccumulator, type NonverbalSession } from './summary';

/**
 * The analyzer coordinates landmarks, features, event detection, and snapshots.
 * Preview mode only supports calibration and monitoring.
 * Recording mode detects events, captures frames, and writes to IndexedDB.
 * React mounts the same stage element that moves into the picture-in-picture window.
 */

export interface AnalyzerOptions {
  assets: ModelAssets;
  delegate?: 'GPU' | 'CPU';
  meetingId: string;
  record: boolean;
  baseline?: StoredBaseline | null;
  /** Notify consumers of changes up to four times per second. */
  onChange?: () => void;
}

export interface AnalyzerSnapshot {
  phase: 'idle' | 'loading' | 'running' | 'stopped' | 'error';
  error?: string;
  calibrating: boolean;
  calibrationEndsAt?: number;
  baselineSource: Baseline['source'];
  baselineSavedAt?: number;
  delegate?: 'GPU' | 'CPU';
  loopHz: number;
  faceDetected?: boolean;
  pip: boolean;
  pipSupported: boolean;
  sessionId?: string;
  startedAt?: number;
  events: NonverbalEvent[];
  activeRules: RuleId[];
  captures: number;
  saveError?: string;
}

interface DocumentPiP { requestWindow(opts: { width: number; height: number }): Promise<Window> }
type RVFCVideo = HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };

const SAVE_INTERVAL_MS = 10_000;
const WATCHDOG_MS = 250;
const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`);

export function pipSupported() {
  return typeof window !== 'undefined' && 'documentPictureInPicture' in window;
}

export class NonverbalAnalyzer {
  readonly stage: HTMLDivElement;
  private readonly video: RVFCVideo;
  private readonly canvas: HTMLCanvasElement;
  private readonly badge: HTMLDivElement;
  private landmarkers: Landmarkers | null = null;
  private stream: MediaStream | null = null;
  private activation = 0;
  private running = false;
  private phase: AnalyzerSnapshot['phase'] = 'idle';
  private error?: string;
  private saveError?: string;
  private baseline: Baseline;
  private baselineSavedAt?: number;
  private engine: RuleEngine;
  private acc = new SessionAccumulator();
  private sessionId?: string;
  private startedAt?: number;
  private loopTicks: number[] = [];
  private lastFrameAt = 0;
  private lastFv?: FeatureVector;
  private calib?: { until: number; samples: FeatureVector[]; resolve: (b: Baseline | null) => void };
  private captureCount = 0;
  private capturesPerRule = new Map<RuleId, number>();
  private pending = new Set<Promise<unknown>>();
  private timers: number[] = [];
  private pipWindow: Window | null = null;
  private home: HTMLElement | null = null;
  private notifyAt = 0;

  constructor(private readonly opt: AnalyzerOptions) {
    const stored = opt.baseline;
    this.baseline = stored?.baseline ?? defaultBaseline();
    this.baselineSavedAt = stored?.savedAt;
    this.engine = new RuleEngine(this.baseline);

    this.stage = document.createElement('div');
    this.stage.style.cssText = 'position:relative;width:100%;aspect-ratio:4/3;background:#111;border-radius:10px;overflow:hidden';
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.canvas = document.createElement('canvas');
    // Mirror the preview only. Storage and measurements use source coordinates.
    const layer = 'position:absolute;inset:0;width:100%;height:100%;transform:scaleX(-1)';
    this.video.style.cssText = `${layer};object-fit:fill`;
    this.canvas.style.cssText = layer;
    this.badge = document.createElement('div');
    this.badge.style.cssText = 'position:absolute;left:8px;bottom:8px;font:12px/1.4 system-ui,sans-serif;color:#fff;background:rgba(0,0,0,.6);padding:3px 9px;border-radius:999px';
    this.badge.textContent = '카메라 꺼짐';
    this.stage.append(this.video, this.canvas, this.badge);
  }

  snapshot(): AnalyzerSnapshot {
    const now = nowEpochMs();
    this.loopTicks = this.loopTicks.filter((t) => now - t <= 1000);
    return {
      phase: this.phase,
      error: this.error,
      calibrating: !!this.calib,
      calibrationEndsAt: this.calib?.until,
      baselineSource: this.baseline.source,
      baselineSavedAt: this.baselineSavedAt,
      delegate: this.landmarkers?.stats().delegate,
      loopHz: this.loopTicks.length,
      faceDetected: this.lastFv?.faceDetected,
      pip: !!this.pipWindow,
      pipSupported: pipSupported(),
      sessionId: this.sessionId,
      startedAt: this.startedAt,
      events: this.engine.events.map((e) => ({ ...e })),
      activeRules: this.engine.activeRules(),
      captures: this.captureCount,
      saveError: this.saveError,
    };
  }

  async start(preparedCamera?: MediaStream, preparedModels?: Landmarkers) {
    if (this.phase === 'loading' || this.phase === 'running') return;
    if (preparedCamera) this.stream = preparedCamera;
    const activation = ++this.activation;
    this.phase = 'loading';
    this.error = undefined;
    this.badge.textContent = '모델 준비 중…';
    this.notify(true);
    try {
      const models = preparedModels ?? this.landmarkers ?? await createLandmarkers({ assets: this.opt.assets, delegate: this.opt.delegate });
      if (activation !== this.activation) { models.close(); return; }
      this.landmarkers = models;
      const stream = preparedCamera ?? await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: 'user' }, audio: false });
      if (activation !== this.activation) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream;
      this.video.srcObject = stream;
      await this.video.play();
      if (activation !== this.activation) return;
      if (this.video.videoWidth) this.stage.style.aspectRatio = `${this.video.videoWidth} / ${this.video.videoHeight}`;
    } catch (problem) {
      if (activation !== this.activation) return;
      this.cleanupMedia();
      this.phase = 'error';
      this.error = problem instanceof DOMException && problem.name === 'NotAllowedError'
        ? '카메라 권한이 거부되었습니다. 브라우저 주소창의 사이트 설정에서 카메라를 허용해 주세요.'
        : problem instanceof DOMException && problem.name === 'NotReadableError'
          ? '카메라를 열 수 없습니다. 다른 앱이 카메라를 독점하고 있는지 확인해 주세요.'
          : `분석을 시작하지 못했습니다: ${(problem as Error).message}`;
      this.badge.textContent = '오류';
      this.notify(true);
      return;
    }
    this.running = true;
    this.phase = 'running';
    if (this.opt.record) {
      this.sessionId = newId();
      this.startedAt = nowEpochMs();
      this.acc = new SessionAccumulator();
      this.engine = new RuleEngine(this.baseline);
      void purgeExpired().catch(() => undefined);
      this.timers.push(window.setInterval(() => void this.persist(true), SAVE_INTERVAL_MS));
    }
    // Fallback for hidden tabs where frame callbacks stall. Browsers may throttle timers.
    this.timers.push(window.setInterval(() => { if (this.running && nowEpochMs() - this.lastFrameAt > WATCHDOG_MS * 2) this.tick(false); }, WATCHDOG_MS));
    this.timers.push(window.setInterval(() => this.updateBadge(), 1000));
    this.schedule();
    this.notify(true);
  }

  /** Apply and store a five-second calibration locally on success. */
  calibrate(): Promise<Baseline | null> {
    if (!this.running) return Promise.resolve(null);
    this.calib?.resolve(null);
    return new Promise((resolve) => {
      this.calib = { until: nowEpochMs() + CALIBRATION.durationMs, samples: [], resolve };
      this.badge.textContent = '기준 자세 측정 중…';
      this.notify(true);
    });
  }

  async openPip() {
    const dpip = (window as Window & { documentPictureInPicture?: DocumentPiP }).documentPictureInPicture;
    if (!dpip || this.pipWindow) return;
    this.home = this.stage.parentElement;
    const activation = this.activation;
    const win = await dpip.requestWindow({ width: 320, height: 260 });
    if (activation !== this.activation) { win.close(); return; }
    win.document.title = '비언어 분석';
    win.document.body.style.cssText = 'margin:0;background:#111;display:flex;align-items:center;justify-content:center';
    win.document.body.append(this.stage);
    this.pipWindow = win;
    win.addEventListener('pagehide', () => {
      if (this.home) this.home.append(this.stage);
      this.pipWindow = null;
      this.notify(true);
    });
    this.notify(true);
  }

  /** Stop the session and persist results. Preview mode returns null. */
  async stop(): Promise<NonverbalSession | null> {
    ++this.activation;
    const wasRunning = this.running;
    this.running = false;
    this.calib?.resolve(null);
    this.calib = undefined;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.pipWindow?.close();
    this.cleanupMedia();
    this.landmarkers?.close();
    this.landmarkers = null;
    this.badge.textContent = '카메라 꺼짐';
    this.phase = this.phase === 'error' ? 'error' : 'stopped';
    let session: NonverbalSession | null = null;
    if (this.opt.record && wasRunning) {
      this.handleEmits(this.engine.flush(nowEpochMs()));
      await Promise.allSettled([...this.pending]);
      session = await this.persist(false);
    }
    this.notify(true);
    return session;
  }

  buildSession(running: boolean): NonverbalSession | null {
    if (!this.sessionId || !this.startedAt) return null;
    return this.acc.build({
      sessionId: this.sessionId,
      meetingId: this.opt.meetingId,
      modelVersions: { ...MODEL_VERSIONS },
      startedAt: this.startedAt,
      endedAt: running ? undefined : nowEpochMs(),
      baseline: this.baseline,
      baselineSavedAt: this.baselineSavedAt,
      events: this.engine.events,
      droppedEvents: this.engine.droppedEvents,
      running,
      error: this.error,
    });
  }

  private async persist(running: boolean) {
    const session = this.buildSession(running);
    if (!session) return null;
    try {
      await saveSession(session);
      this.saveError = undefined;
    } catch (problem) {
      this.saveError = `기기에 저장하지 못했습니다: ${(problem as Error).message}`;
    }
    return session;
  }

  private cleanupMedia() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.pause();
    this.video.srcObject = null;
    this.canvas.getContext('2d')?.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  private schedule() {
    if (!this.running) return;
    if (this.video.requestVideoFrameCallback) this.video.requestVideoFrameCallback(() => this.tick(true));
    else requestAnimationFrame(() => this.tick(true));
  }

  private tick(fromFrameCallback: boolean) {
    if (!this.running || !this.landmarkers) return;
    try {
      const obs = this.landmarkers.process(this.video);
      const fv = computeFeatures(obs);
      this.lastFv = fv;
      this.lastFrameAt = fv.tMs;
      this.loopTicks.push(fv.tMs);
      this.draw(obs, fv);
      if (this.calib) this.stepCalibration(fv);
      if (this.opt.record) {
        const emits = this.engine.push(fv);
        this.acc.push(fv, this.engine.lastSignals);
        this.handleEmits(emits, obs, fv);
      }
    } catch (problem) {
      console.warn('[nonverbal] 프레임 처리 실패', problem);
    }
    this.notify(false);
    if (fromFrameCallback) this.schedule();
  }

  private draw(obs: FrameObservation, fv: FeatureVector) {
    if (!obs.width) return;
    if (this.canvas.width !== obs.width) { this.canvas.width = obs.width; this.canvas.height = obs.height; }
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const active = new Set(this.engine.activeRules());
    drawOverlay(ctx, obs, fv, {
      gaze: active.has('gaze_away'),
      shoulders: active.has('body_lean_lateral') || active.has('slouch_or_too_close'),
      handIndices: active.has('hand_face_contact') ? contactHandIndices(fv) : undefined,
    });
  }

  private stepCalibration(fv: FeatureVector) {
    const c = this.calib!;
    c.samples.push(fv);
    if (fv.tMs < c.until) return;
    this.calib = undefined;
    const result = computeBaseline(c.samples);
    if (result) {
      this.baseline = result;
      this.baselineSavedAt = Date.now();
      this.engine.setBaseline(result);
      saveBaseline(result, this.baselineSavedAt);
    }
    this.updateBadge();
    c.resolve(result);
    this.notify(true);
  }

  private handleEmits(emits: EngineEmit[], obs?: FrameObservation, fv?: FeatureVector) {
    if (!emits.length) return;
    for (const emit of emits) if (emit.type === 'confirmed' && obs) this.capture(emit.event, obs, fv);
    void this.persist(this.running);
    this.notify(true);
  }

  private capture(event: NonverbalEvent, obs: FrameObservation, fv?: FeatureVector) {
    const perRule = this.capturesPerRule.get(event.ruleId) ?? 0;
    if (!this.sessionId || this.captureCount >= CAPTURE.maxPerSession || perRule >= CAPTURE.maxPerRule) return;
    this.captureCount++;
    this.capturesPerRule.set(event.ruleId, perRule + 1);
    const id = newId(), sessionId = this.sessionId, tMs = obs.tMs;
    const job = captureSnapshot(this.video, obs, fv, highlightsFor(event.ruleId, fv))
      .then((snap) => saveCapture({ id, sessionId, meetingId: this.opt.meetingId, eventId: event.id, ruleId: event.ruleId, tMs, ...snap }))
      .then(() => { event.captureIds.push(id); })
      .catch((problem) => { this.saveError = `캡처를 저장하지 못했습니다: ${(problem as Error).message}`; });
    this.pending.add(job);
    void job.finally(() => this.pending.delete(job));
  }

  private updateBadge() {
    if (!this.running) return;
    const hz = this.snapshot().loopHz;
    if (this.calib) this.badge.textContent = `기준 자세 측정 중… ${Math.max(0, Math.ceil((this.calib.until - nowEpochMs()) / 1000))}초`;
    else if (this.lastFv?.faceDetected === false) this.badge.textContent = '얼굴이 보이지 않아요';
    else this.badge.textContent = `${this.opt.record ? '분석 중' : '미리보기'} · ${hz}fps${hz < 5 ? ' (느림)' : ''}`;
  }

  private notify(force: boolean) {
    if (!this.opt.onChange) return;
    const now = Date.now();
    if (force || now - this.notifyAt >= 250) {
      this.notifyAt = now;
      this.opt.onChange();
    }
  }
}
