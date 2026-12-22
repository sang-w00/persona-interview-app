import type { Pt } from '../types';

export const RAD2DEG = 180 / Math.PI;

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function boxOf(points: readonly Pt[]): Box {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/** Expand each edge by the given fraction of box size. */
export function expandBox(box: Box, ratio: number): Box {
  const dx = (box.maxX - box.minX) * ratio;
  const dy = (box.maxY - box.minY) * ratio;
  return { minX: box.minX - dx, minY: box.minY - dy, maxX: box.maxX + dx, maxY: box.maxY + dy };
}

export function inBox(p: Pt, box: Box): boolean {
  return p.x >= box.minX && p.x <= box.maxX && p.y >= box.minY && p.y <= box.maxY;
}

export function boxArea(box: Box): number {
  return Math.max(0, box.maxX - box.minX) * Math.max(0, box.maxY - box.minY);
}

/** Fraction of box area outside the normalized frame. */
export function outsideFrameRatio(box: Box): number {
  const area = boxArea(box);
  if (area <= 0) return 0;
  const inside = boxArea({ minX: Math.max(0, box.minX), minY: Math.max(0, box.minY), maxX: Math.min(1, box.maxX), maxY: Math.min(1, box.maxY) });
  return 1 - inside / area;
}

export function centroid(points: readonly Pt[]): Pt {
  let x = 0, y = 0;
  for (const p of points) { x += p.x; y += p.y; }
  return { x: x / points.length, y: y / points.length };
}

/** Pixel distance between normalized points. */
export function pxDist(a: Pt, b: Pt, width: number, height: number): number {
  return Math.hypot((a.x - b.x) * width, (a.y - b.y) * height);
}

/** Angle from a to b in degrees. Horizontal is zero and downward is positive. */
export function pxAngleDeg(a: Pt, b: Pt, width: number, height: number): number {
  return Math.atan2((b.y - a.y) * height, (b.x - a.x) * width) * RAD2DEG;
}

export function median(values: readonly number[]): number {
  if (!values.length) return NaN;
  const sorted = [...values].sort((x, y) => x - y);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
