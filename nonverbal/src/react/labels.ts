import { RULES, type RuleId } from '../config/rubric.config';

export const DETAIL_LABELS: Record<string, string> = {
  mouth_cover: '입 가림',
  chin_rest: '턱 괴기',
  face_touch: '얼굴 만지기',
  not_detected: '얼굴 미검출',
  partially_out: '화면 밖으로 나감',
  slouch: '구부정함',
  too_close: '화면에 가까워짐',
  left: '왼쪽',
  right: '오른쪽',
  up: '위',
  down: '아래',
};

export const ruleLabel = (id: string) => RULES[id as RuleId]?.label ?? id;
export const detailLabel = (e: { subtype?: string; direction?: string; measures?: Record<string, number> }) =>
  [(e.measures?.handsInContact ?? 0) >= 2 ? '양손' : undefined, ...[e.direction, e.subtype].map((v) => (v ? DETAIL_LABELS[v] ?? v : undefined))]
    .filter((v): v is string => !!v).join(' · ');

export const clock = (ms: number) => new Intl.DateTimeFormat('ko', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(ms);
export const elapsed = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
export const ago = (ms: number) => {
  const min = Math.round((Date.now() - ms) / 60000);
  return min < 1 ? '방금' : min < 60 ? `${min}분 전` : `${Math.round(min / 60)}시간 전`;
};
