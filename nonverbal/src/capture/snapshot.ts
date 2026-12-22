import { CAPTURE, type RuleId } from '../config/rubric.config';
import type { FeatureVector } from '../features';
import type { FrameObservation } from '../types';
import { drawOverlay, type OverlayHighlights } from './overlay';

export interface Snapshot {
  raw: Blob;
  overlay: Blob;
  width: number;
  height: number;
}

/** Indices of hands overlapping the face. */
export const contactHandIndices = (fv?: FeatureVector) => fv?.handFace?.hands.filter((h) => h.contact).map((h) => h.handIndex) ?? [];

/** Select overlay highlights for each rule. */
export function highlightsFor(ruleId: RuleId, fv?: FeatureVector): OverlayHighlights {
  if (ruleId === 'gaze_away') return { gaze: true };
  if (ruleId === 'hand_face_contact') return { handIndices: contactHandIndices(fv) };
  if (ruleId === 'body_lean_lateral' || ruleId === 'slouch_or_too_close') return { shoulders: true };
  return {};
}

const toBlob = (canvas: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) =>
  canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('이미지를 만들지 못했습니다.'))), 'image/jpeg', CAPTURE.jpegQuality));

/**
 * Capture both an unmirrored frame and a copy with landmark overlays.
 * Limit the longer edge to CAPTURE.maxLongEdgePx.
 */
export async function captureSnapshot(video: HTMLVideoElement, obs: FrameObservation, fv: FeatureVector | undefined, highlights: OverlayHighlights): Promise<Snapshot> {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) throw new Error('비디오 프레임이 없습니다.');
  const scale = Math.min(1, CAPTURE.maxLongEdgePx / Math.max(vw, vh));
  const width = Math.round(vw * scale), height = Math.round(vh * scale);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('캔버스를 쓸 수 없습니다.');
  ctx.drawImage(video, 0, 0, width, height);
  const raw = await toBlob(canvas);
  drawOverlay(ctx, obs, fv, highlights, { face: '#4fd1c5', pose: '#f6ad55', hand: '#b794f4', highlight: '#f56565', lineWidth: Math.max(2, width / 320) });
  const overlay = await toBlob(canvas);
  return { raw, overlay, width, height };
}
