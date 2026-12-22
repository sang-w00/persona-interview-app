import { FaceLandmarker, HandLandmarker, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { FeatureVector } from '../features';
import { FACE, POSE } from '../features/landmarkIndex';
import type { FrameObservation, Pt } from '../types';

/**
 * Draw in unmirrored source coordinates for both the live preview and event snapshots.
 * Use CSS to mirror the canvas for a self-view.
 */

type Connection = { start: number; end: number };

const UPPER_BODY = PoseLandmarker.POSE_CONNECTIONS.filter((c) => c.start <= 16 && c.end <= 16);
const FACE_SETS: Connection[][] = [
  FaceLandmarker.FACE_LANDMARKS_FACE_OVAL,
  FaceLandmarker.FACE_LANDMARKS_LEFT_EYE,
  FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE,
  FaceLandmarker.FACE_LANDMARKS_LEFT_IRIS,
  FaceLandmarker.FACE_LANDMARKS_RIGHT_IRIS,
  FaceLandmarker.FACE_LANDMARKS_LIPS,
];

export interface OverlayStyle {
  face: string;
  pose: string;
  hand: string;
  highlight: string;
  lineWidth: number;
}

export const DEFAULT_STYLE: OverlayStyle = { face: '#4fd1c5', pose: '#f6ad55', hand: '#b794f4', highlight: '#f56565', lineWidth: 2 };

export interface OverlayHighlights {
  /** Highlight gaze direction (R1). */
  gaze?: boolean;
  /** Highlight the shoulder line (R5 and R6). */
  shoulders?: boolean;
  /** Hand indices to highlight (R3 supports both hands). */
  handIndices?: number[];
}

function lines(ctx: CanvasRenderingContext2D, pts: readonly Pt[], conns: readonly Connection[], w: number, h: number) {
  ctx.beginPath();
  for (const { start, end } of conns) {
    const a = pts[start], b = pts[end];
    if (!a || !b) continue;
    ctx.moveTo(a.x * w, a.y * h);
    ctx.lineTo(b.x * w, b.y * h);
  }
  ctx.stroke();
}

function dots(ctx: CanvasRenderingContext2D, pts: readonly Pt[], w: number, h: number, r: number) {
  for (const p of pts) {
    ctx.beginPath();
    ctx.arc(p.x * w, p.y * h, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  obs: FrameObservation,
  fv?: FeatureVector,
  hl: OverlayHighlights = {},
  style: OverlayStyle = DEFAULT_STYLE,
) {
  const w = ctx.canvas.width, h = ctx.canvas.height;
  ctx.save();
  ctx.lineWidth = style.lineWidth;
  ctx.lineCap = 'round';

  if (obs.face) {
    const lm = obs.face.landmarks;
    ctx.strokeStyle = style.face;
    for (const set of FACE_SETS) lines(ctx, lm, set, w, h);
    // Draw the raw gaze direction from the midpoint between the irises.
    if (fv?.face) {
      const a = lm[FACE.leftIris], b = lm[FACE.rightIris];
      if (a && b) {
        const cx = ((a.x + b.x) / 2) * w, cy = ((a.y + b.y) / 2) * h;
        const len = Math.abs(a.x - b.x) * w * 2;
        const yaw = (fv.face.gaze.yawDeg * Math.PI) / 180, pitch = (fv.face.gaze.pitchDeg * Math.PI) / 180;
        ctx.strokeStyle = hl.gaze ? style.highlight : style.face;
        ctx.lineWidth = style.lineWidth * (hl.gaze ? 2 : 1);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.sin(yaw) * len, cy + Math.sin(pitch) * len);
        ctx.stroke();
        ctx.lineWidth = style.lineWidth;
      }
    }
  }

  if (obs.pose) {
    const lm = obs.pose.landmarks;
    ctx.strokeStyle = style.pose;
    ctx.fillStyle = style.pose;
    lines(ctx, lm, UPPER_BODY, w, h);
    if (hl.shoulders) {
      ctx.strokeStyle = style.highlight;
      ctx.lineWidth = style.lineWidth * 2;
      lines(ctx, lm, [{ start: POSE.leftShoulder, end: POSE.rightShoulder }], w, h);
      ctx.lineWidth = style.lineWidth;
    }
  }

  if (obs.hands) {
    obs.hands.hands.forEach((hand, i) => {
      const color = hl.handIndices?.includes(i) ? style.highlight : style.hand;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      lines(ctx, hand, HandLandmarker.HAND_CONNECTIONS, w, h);
      dots(ctx, hand, w, h, style.lineWidth * 1.2);
    });
  }
  ctx.restore();
}
