import type { Pt } from '../types';
import { FACE, HAND } from './landmarkIndex';
import { boxOf, centroid, expandBox, inBox, type Box } from './geometry';

export type HandFaceSubtype = 'mouth_cover' | 'chin_rest' | 'face_touch';

/** When both hands overlap, use the more severe subtype. */
export const SUBTYPE_RANK: Record<HandFaceSubtype, number> = { mouth_cover: 3, chin_rest: 2, face_touch: 1 };

/** Evaluate one hand against the face. */
export interface HandOnFace {
  /** Frame-local result index. Order can change between frames. */
  handIndex: number;
  contact: boolean;
  /** Number of fingertips and palm centers inside the face region. */
  pointsInside: number;
  subtype?: HandFaceSubtype;
  /** Normalized palm center. The rule engine estimates velocity. */
  center: Pt;
}

export interface HandFaceContact {
  /** True when any hand overlaps. */
  contact: boolean;
  /** Number of overlapping hands, from zero to two. */
  handsInContact: number;
  /** One result per visible hand. */
  hands: HandOnFace[];
  /** Largest overlap point count across all hands. */
  pointsInside: number;
  /** Highest severity among overlapping hands. */
  subtype?: HandFaceSubtype;
}

export interface HandFaceOptions {
  faceBoxExpandRatio: number;
  mouthBoxExpandRatio: number;
  minPointsInside: number;
}

export function handProbePoints(hand: readonly Pt[]): Pt[] {
  return [...HAND.tips.map((i) => hand[i]), centroid(HAND.palm.map((i) => hand[i]))];
}

export function handFaceContact(faceLandmarks: readonly Pt[], hands: readonly (readonly Pt[])[], opt: HandFaceOptions): HandFaceContact {
  const faceBox = boxOf(faceLandmarks);
  const zone = expandBox(faceBox, opt.faceBoxExpandRatio);
  const mouth = expandBox(boxOf(FACE.lips.map((i) => faceLandmarks[i])), opt.mouthBoxExpandRatio);
  const perHand: HandOnFace[] = hands.map((hand, handIndex) => {
    const probes = handProbePoints(hand);
    const inside = probes.filter((p) => inBox(p, zone));
    const center = probes[probes.length - 1];
    const contact = inside.length >= opt.minPointsInside;
    return { handIndex, contact, pointsInside: inside.length, center, ...(contact ? { subtype: classify(inside, center, faceBox, mouth) } : {}) };
  });
  return summarizeHands(perHand);
}

/** Recompute the aggregate after filtering hands by speed. */
export function summarizeHands(hands: HandOnFace[]): HandFaceContact {
  const touching = hands.filter((h) => h.contact);
  const subtype = touching.map((h) => h.subtype).filter((s): s is HandFaceSubtype => !!s).sort((a, b) => SUBTYPE_RANK[b] - SUBTYPE_RANK[a])[0];
  return {
    contact: touching.length > 0,
    handsInContact: touching.length,
    hands,
    pointsInside: Math.max(0, ...hands.map((h) => h.pointsInside)),
    ...(subtype ? { subtype } : {}),
  };
}

function classify(inside: Pt[], center: Pt, faceBox: Box, mouth: Box): HandFaceSubtype {
  if (inside.some((p) => inBox(p, mouth))) return 'mouth_cover';
  const chinTop = faceBox.minY + ((faceBox.maxY - faceBox.minY) * 2) / 3;
  if (center.y >= chinTop) return 'chin_rest';
  return 'face_touch';
}
