import { FaceLandmarker, FilesetResolver, HandLandmarker, PoseLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import { MODEL_INTERVAL_MS } from '../config/rubric.config';
import type { FaceObservation, FrameObservation, HandsObservation, ModelKey, PoseObservation, Pt } from '../types';
import { nowEpochMs } from '../time';
import type { ModelAssets } from './assets';

export { CDN_ASSETS, localAssets, MODEL_FILES, type ModelAssets } from './assets';

export const MODEL_VERSIONS = {
  tasksVision: '1.1.1',
  face: 'face_landmarker/float16/1',
  pose: 'pose_landmarker_lite/float16/1',
  hand: 'hand_landmarker/float16/1',
} as const;

/** Treat older observations as unavailable. */
export const STALE_MS = 400;

export interface LandmarkerOptions {
  assets: ModelAssets;
  delegate?: 'GPU' | 'CPU';
  intervals?: Partial<Record<ModelKey, number>>;
}

export interface ModelStats {
  delegate: 'GPU' | 'CPU';
  /** Inference counts over the last second. */
  hz: Record<ModelKey, number>;
  /** Latest inference duration per model in milliseconds. */
  lastInferMs: Record<ModelKey, number>;
}

export interface Landmarkers {
  /** Process one frame by running the most overdue model. */
  process(video: HTMLVideoElement): FrameObservation;
  stats(): ModelStats;
  close(): void;
}

const toPts = (lms: NormalizedLandmark[]): Pt[] => lms.map((p) => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility }));

async function createAll(opt: LandmarkerOptions, delegate: 'GPU' | 'CPU') {
  const fileset = await FilesetResolver.forVisionTasks(opt.assets.wasmBase);
  const base = (key: ModelKey) => ({ modelAssetPath: opt.assets.models[key], delegate });
  const [face, pose, hand] = await Promise.all([
    FaceLandmarker.createFromOptions(fileset, {
      baseOptions: base('face'),
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    }),
    PoseLandmarker.createFromOptions(fileset, { baseOptions: base('pose'), runningMode: 'VIDEO', numPoses: 1 }),
    HandLandmarker.createFromOptions(fileset, { baseOptions: base('hand'), runningMode: 'VIDEO', numHands: 2 }),
  ]);
  return { face, pose, hand };
}

export async function createLandmarkers(opt: LandmarkerOptions): Promise<Landmarkers> {
  let delegate: 'GPU' | 'CPU' = opt.delegate ?? 'GPU';
  let tasks: Awaited<ReturnType<typeof createAll>>;
  try {
    tasks = await createAll(opt, delegate);
  } catch (error) {
    if (delegate === 'CPU') throw error;
    console.warn('[nonverbal] GPU delegate 실패, CPU로 전환', error);
    delegate = 'CPU';
    tasks = await createAll(opt, delegate);
  }

  const intervals: Record<ModelKey, number> = { ...MODEL_INTERVAL_MS, ...opt.intervals };
  const lastRun: Record<ModelKey, number> = { face: -Infinity, pose: -Infinity, hand: -Infinity };
  const runs: Record<ModelKey, number[]> = { face: [], pose: [], hand: [] };
  const lastInferMs: Record<ModelKey, number> = { face: 0, pose: 0, hand: 0 };
  let face: FaceObservation | null | undefined;
  let pose: PoseObservation | null | undefined;
  let hands: HandsObservation | null | undefined;
  let lastTs = 0;

  const fresh = <T extends { tMs: number }>(v: T | null | undefined, now: number, seenAt: number) =>
    now - seenAt > STALE_MS ? undefined : v;

  function run(key: ModelKey, video: HTMLVideoElement, tMs: number) {
    // Each task needs strictly increasing timestamps.
    const ts = Math.max(performance.now(), lastTs + 1);
    lastTs = ts;
    const t0 = performance.now();
    if (key === 'face') {
      const r = tasks.face.detectForVideo(video, ts);
      const lm = r.faceLandmarks[0];
      face = lm
        ? {
            tMs,
            landmarks: toPts(lm),
            blendshapes: Object.fromEntries((r.faceBlendshapes[0]?.categories ?? []).map((c) => [c.categoryName, c.score])),
            matrix: r.facialTransformationMatrixes[0]?.data,
          }
        : null;
    } else if (key === 'pose') {
      const r = tasks.pose.detectForVideo(video, ts);
      pose = r.landmarks[0] ? { tMs, landmarks: toPts(r.landmarks[0]) } : null;
    } else {
      const r = tasks.hand.detectForVideo(video, ts);
      hands = r.landmarks.length
        ? { tMs, hands: r.landmarks.map(toPts), handedness: r.handedness.map((h) => h[0]?.categoryName ?? '') }
        : null;
    }
    lastInferMs[key] = performance.now() - t0;
    lastRun[key] = tMs;
    runs[key].push(tMs);
  }

  return {
    process(video) {
      const tMs = nowEpochMs();
      // Prioritize the largest elapsed time relative to the target interval.
      let pick: ModelKey | null = null;
      let worst = 1;
      for (const key of ['face', 'pose', 'hand'] as const) {
        const lateness = (tMs - lastRun[key]) / intervals[key];
        if (lateness >= worst) { worst = lateness; pick = key; }
      }
      if (pick && video.readyState >= 2 && video.videoWidth > 0) run(pick, video, tMs);
      return {
        tMs,
        width: video.videoWidth,
        height: video.videoHeight,
        face: fresh(face, tMs, lastRun.face),
        pose: fresh(pose, tMs, lastRun.pose),
        hands: fresh(hands, tMs, lastRun.hand),
      };
    },
    stats() {
      const now = nowEpochMs();
      const hz = {} as Record<ModelKey, number>;
      for (const key of ['face', 'pose', 'hand'] as const) {
        runs[key] = runs[key].filter((t) => now - t <= 1000);
        hz[key] = runs[key].length;
      }
      return { delegate, hz, lastInferMs: { ...lastInferMs } };
    },
    close() {
      tasks.face.close();
      tasks.pose.close();
      tasks.hand.close();
    },
  };
}
