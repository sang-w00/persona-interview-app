import { z } from 'zod';
import { PersonaSchema, type Persona, type Setup, presetPanel } from './contracts';

const assetId = z.string().regex(/^[\w-]{1,128}$/);
const label = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/[가-힣]/, '한글 이름을 입력해 주세요.');
const entries = z
  .array(z.object({ id: assetId, name: label, rosterKey: assetId.optional() }))
  .min(1)
  .max(12)
  .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length, '중복된 항목이 있습니다.');
export const StudioSchema = z.object({
  faces: entries,
  voices: entries,
  styles: z
    .array(
      z.object({
        name: label,
        description: z.string().trim().min(1).max(100),
        attributes: PersonaSchema.shape.attributes,
      }),
    )
    .length(3),
});
export type Studio = z.infer<typeof StudioSchema>;
export type StudioStyle = Studio['styles'][number];
export interface MediaChoice {
  id: string;
  name: string;
  thumbnail?: string;
  defaultVoiceId?: string;
  rosterKey?: string;
}
export interface StudioVoicePair {
  palId: string;
  faceId: string;
  name: string;
  voiceId: string;
  external: boolean;
}
export const starterStudio: Studio = {
  faces: [
    { id: 'r4067604db72', name: '박 과장' },
    { id: 'r7473bbefa5d', name: '김 교수' },
    { id: 'r8495a788aa1', name: '이 대표' },
  ],
  voices: [
    { id: 'va083f674c39d', name: '아만다 · 밝고 편안한 목소리' },
    { id: 'vb58f6a1385ae', name: '앤드루 · 또렷하고 차분한 목소리' },
    { id: 'v7cd502be70ac', name: '앨리스 · 따뜻하고 힘 있는 목소리' },
  ],
  styles: [
    {
      name: '공감형 코치',
      description: '생각할 시간을 주고, 경험을 편하게 풀어내도록 도와요.',
      attributes: {
        role: '인사담당자',
        expertise: '',
        focus: ['협업', '의사소통'],
        strictness: 1,
        depth: 1,
        temperament: 'friendly',
        memo: '',
      },
    },
    {
      name: '실무 탐구자',
      description: '내가 내린 결정과 그 이유를 꼬리 질문으로 짚어요.',
      attributes: {
        role: '실무 팀장',
        expertise: '',
        focus: ['문제 해결', '기술 깊이'],
        strictness: 2,
        depth: 3,
        temperament: 'calm',
        memo: '',
      },
    },
    {
      name: '근거 검증자',
      description: '주장의 근거와 놓친 대안을 짧고 직접적으로 물어요.',
      attributes: {
        role: '심사위원장',
        expertise: '',
        focus: ['근거와 한계'],
        strictness: 3,
        depth: 3,
        temperament: 'direct',
        memo: '',
      },
    },
  ],
};

export function exampleQuestion(persona: Persona) {
  const { focus, strictness, temperament, expertise } = persona.attributes;
  if (persona.attributes.role === 'Early-stage VC Partner') return '“What evidence would convince a university to pay for this?”';
  const topic = expertise.trim() || focus[0] || '문제 해결';
  if (strictness === 3) return `“${topic}에서 본인이 기여한 부분을 어떤 근거로 확인할 수 있나요?”`;
  if (temperament === 'friendly') return `“${topic}에 관해 기억에 남는 경험을 편하게 들려주시겠어요?”`;
  return `“${topic}에서 가장 고민했던 선택과 그 이유는 무엇인가요?”`;
}

// Default panels use different interviewer roles for each type of practice.
// Keep interviewer IDs and user-edited names and attributes when reopening a draft.
const rosterSlots = { job: [0, 2], grad: [1, 0], defense: [1, 2], general: [0] };
const defaultRoles: Record<string, string> = { '박 과장': '인사담당자', '김 교수': '학과 교수', '이 대표': '임원' };
export function selectStudioFace(persona: Persona, faces: MediaChoice[], id: string): Partial<Persona> {
  const previous = faces.find(face => face.id === persona.faceId);
  const next = faces.find(face => face.id === id);
  if (!next) return { faceId: '', studioIdentity: undefined };
  const previousName = previous?.name ?? faces.find(face => face.name === persona.displayName)?.name;
  const useName = previousName === persona.displayName || /^새 면접관 \d+$/.test(persona.displayName);
  const role = defaultRoles[next.name];
  const useRole = role && previousName && persona.attributes.role === defaultRoles[previousName];
  return { faceId: next.id, studioIdentity: next.rosterKey ? { key: next.rosterKey, name: next.name } : undefined,
    ...(useName ? { displayName: next.name } : {}), ...(useRole ? { attributes: { ...persona.attributes, role } } : {}) };
}
export function newStudioInterviewer(panel: Persona[], faces: MediaChoice[]) {
  const persona = presetPanel('general')[0];
  const unused = faces.find(face => face.rosterKey && !panel.some(member => member.faceId === face.id));
  persona.displayName = `면접관 ${panel.length + 1}`;
  if (!unused) return persona;
  return { ...persona, ...selectStudioFace(persona, faces, unused.id), attributes: { ...persona.attributes, role: defaultRoles[unused.name] || persona.attributes.role } };
}
const retiredFaces = ['r9d30b0e55ac', 'rf4703150052', 'r1a4e22fa0d9'];
export function alignStudioPanel(type: Setup['interviewType'], panel: Persona[], faces: MediaChoice[], numberDefaults = false) {
  const legacy = presetPanel(type);
  return panel.map((persona, index) => {
    const numbered = /^면접관 ([1-3])$/.exec(persona.displayName);
    const slot = numbered ? Number(numbered[1]) - 1 : legacy.findIndex(p => p.displayName === persona.displayName);
    const prior = retiredFaces.indexOf(persona.faceId);
    const existing = faces.find(face => face.id === persona.faceId);
    const knownIdentity = persona.studioIdentity;
    const tracked = knownIdentity && faces.find(face => face.rosterKey === knownIdentity.key);
    const sameName = faces.find(face => face.name === persona.displayName);
    const face = tracked || existing || sameName || (faces.length >= 3 && (!persona.faceId || prior >= 0)
      ? faces[prior >= 0 ? prior : rosterSlots[type][slot]] : undefined);
    const freshName = numberDefaults && !numbered && slot >= 0 ? `면접관 ${index + 1}` : undefined;
    if (!face) return freshName ? { ...persona, displayName: freshName } : persona;
    const useName = !numbered && (knownIdentity ? knownIdentity.name === persona.displayName : slot >= 0 && (!existing || !!existing.rosterKey));
    const useRole = (useName || !!numbered) && persona.attributes.role === legacy[slot]?.attributes.role;
    const role = (useRole && defaultRoles[face.name]) || persona.attributes.role;
    return { ...persona, faceId: face.id, displayName: freshName ?? (useName ? face.name : persona.displayName), attributes: { ...persona.attributes, role },
      studioIdentity: face.rosterKey ? { key: face.rosterKey, name: face.name } : undefined };
  });
}
export function numberedPanel(panel: Persona[]) {
  return panel.map((persona, index) => /^면접관 [1-3]$/.test(persona.displayName) ? { ...persona, displayName: `면접관 ${index + 1}` } : persona);
}
export function studioPreset(type: Setup['interviewType'], faces: MediaChoice[]) {
  return alignStudioPanel(type, presetPanel(type), faces, true);
}
