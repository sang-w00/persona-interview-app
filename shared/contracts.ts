import { ARCHIVE_CONSENT } from './interview-archive';
import { z } from 'zod';
export const interviewTypes = { job: '취업 면접', grad: '대학원 면접', defense: '학위논문 심사', general: '일반 면접' } as const;
export const temperaments = { calm: '차분함', direct: '직설적', friendly: '친근함', cold: '냉담함' } as const;
export const focusOptions = ['기술 깊이', '문제 해결', '협업', '의사소통', '조직 적합성', '연구 기여', '실험 설계', '근거와 한계'] as const;
export const roles = ['실무 팀장', '인사담당자', '임원', '지도교수', '학과 교수', '심사위원장', '공통 면접관'] as const;
export const PersonaSchema = z.object({
  interviewerId: z.string().uuid(), displayName: z.string().trim().min(1).max(80),
  attributes: z.object({ practiceGoal: z.string().trim().max(300).optional(), role: z.string().trim().min(1).max(100), expertise: z.string().max(200), focus: z.array(z.string().min(1).max(40)).min(1).max(8), strictness: z.union([z.literal(1), z.literal(2), z.literal(3)]), depth: z.union([z.literal(1), z.literal(2), z.literal(3)]), temperament: z.enum(['calm', 'direct', 'friendly', 'cold']), memo: z.string().max(1500) }),
  studioIdentity: z.object({ key: z.string().max(128), name: z.string().max(80) }).optional(),
  faceId: z.string().regex(/^[a-zA-Z0-9_-]*$/).max(128),
});
export type Persona = z.infer<typeof PersonaSchema>;
export const ItemSchema = z.object({ id: z.string().uuid(), title: z.string().trim().min(1).max(120), summary: z.string().max(500), sourceDoc: z.string().uuid().optional(), sourceSegment: z.string().uuid().optional(), quote: z.string().trim().min(1).max(2000), probePoints: z.array(z.string().max(100)).max(5), priority: z.enum(['must', 'normal', 'exclude']) });
export type ApplicantItem = z.infer<typeof ItemSchema>;
export const SetupSchema = z.object({
  pitchQuestions: z.array(z.string().trim().min(5).max(220).regex(/^[^\r\n?]+[?]$/)).length(3).optional(),
  participantName: z.string().max(80), interviewType: z.enum(['job', 'grad', 'defense', 'general']),
  target: z.object({ org: z.string().max(150), role: z.string().max(200), durationMin: z.number().int().min(5).max(60) }),
  posting: z.string().max(6000), language: z.enum(['ko', 'en']), documentIds: z.array(z.string().uuid()).max(5), items: z.array(ItemSchema).max(20),
  panel: z.array(PersonaSchema).min(1).max(3).refine(items => new Set(items.map(p => p.interviewerId)).size === items.length),
  selectedInterviewerId: z.string().uuid(),
}).refine(value => value.panel.some(persona => persona.interviewerId === value.selectedInterviewerId), '초대할 면접관을 선택해 주세요.');
export type Setup = z.infer<typeof SetupSchema>;
export function meetingPlatform(value: string): 'zoom' | 'meet' | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
    if (url.hostname === 'meet.google.com' && /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/.test(url.pathname)) return 'meet';
    if ((url.hostname === 'zoom.us' || url.hostname.endsWith('.zoom.us')) && /^\/(j\/\d+|my\/[a-zA-Z0-9._-]+)\/?$/.test(url.pathname)) return 'zoom';
  } catch { /* Invalid user input. */ }
  return null;
}
export const StartSchema = z.object({ requestId: z.string().uuid(), setup: SetupSchema, meetingUrl: z.string().trim().max(2048).refine(value => !!meetingPlatform(value), 'Zoom 또는 Google Meet의 HTTPS 초대 링크를 입력해 주세요.'), consent: z.literal(true), captureConsent: z.literal('camera-mic-v1').optional(), archiveConsent: z.literal(ARCHIVE_CONSENT).optional() }).refine(value => value.setup.participantName.trim() && value.setup.target.role.trim(), '참가자 이름과 직무 또는 연구 분야를 입력해 주세요.');
export type MeetingState = 'preparing' | 'requested' | 'joined' | 'ended' | 'failed' | 'uncertain';
export const stateLabels: Record<MeetingState, string> = { preparing: '면접관 준비 중', requested: '참가 요청 전달', joined: '면접관 연결 확인', ended: '면접 종료', failed: '참가 실패', uncertain: '요청 결과 확인 필요' };
export const activeMeeting = (state: MeetingState) => !['ended', 'failed'].includes(state);
export interface Turn { role: 'user' | 'assistant'; text: string; participantName?: string; timestamp?: number; duration?: number }
export interface MeetingRun { archiveConsent?: typeof ARCHIVE_CONSENT; archiveCheckedAt?: number; flowTuning?: 'queued' | 'unconfirmed'; flowAttempts?: number; captureConsent?: 'camera-mic-v1'; id: string; setup: Setup; meetingUrl: string; platform: 'zoom' | 'meet'; state: MeetingState; conversationName: string; palId?: string; conversationId?: string; createdAt: number; updatedAt: number; joinedAt?: number; endedAt?: number; error?: string; transcript: Turn[] }
export interface Capabilities { configured: boolean; defaultFaceId: string; faces: import('./studio').MediaChoice[]; styles?: import('./studio').StudioStyle[]; error?: string; accessRequired: boolean; participantId: string }
export interface SavedPanel { id: string; name: string; panel: Persona[]; selectedInterviewerId: string; createdAt: number }
export function policyFor(persona: Persona) {
  const a = persona.attributes;
  return { maxFollowUps: a.depth - 1, rebuttal: (['low', 'mid', 'high'] as const)[a.strictness - 1],
    speechStyle: ({ calm: '생각할 시간을 주고 차분하게 질문', direct: '하십시오체, 짧은 문장으로 핵심 확인', friendly: '따뜻하게 경청하고 짧게 반응', cold: '과장된 칭찬 없이 정중하고 담백하게 질문' })[a.temperament],
    backchannel: a.temperament === 'friendly' ? 'normal' : 'rare' };
}
export function presetPanel(type: Setup['interviewType']): Persona[] {
  const make = (displayName: string, role: string, strictness: 1 | 2 | 3, depth: 1 | 2 | 3, temperament: Persona['attributes']['temperament'], focus: string[]): Persona => ({ interviewerId: crypto.randomUUID(), displayName, attributes: { role, expertise: '', focus, strictness, depth, temperament, memo: '' }, faceId: '' });
  if (type === 'grad') return [make('김 교수', '지도교수', 2, 3, 'calm', ['연구 기여', '실험 설계']), make('이 교수', '학과 교수', 3, 3, 'direct', ['근거와 한계'])];
  if (type === 'defense') return [make('김 위원장', '심사위원장', 3, 3, 'direct', ['연구 기여', '근거와 한계']), make('이 교수', '학과 교수', 2, 3, 'calm', ['실험 설계'])];
  if (type === 'general') return [make('면접관', '공통 면접관', 2, 2, 'calm', ['의사소통', '문제 해결'])];
  return [make('이 과장', '인사담당자', 1, 2, 'calm', ['협업', '의사소통']), make('김 팀장', '실무 팀장', 3, 3, 'direct', ['기술 깊이', '문제 해결'])];
}
export function defaultSetup(): Setup {
  const panel = presetPanel('job');
  return { participantName: '', interviewType: 'job', target: { org: '', role: '', durationMin: 20 }, posting: '', language: 'ko', documentIds: [], items: [], panel, selectedInterviewerId: panel[1].interviewerId };
}
