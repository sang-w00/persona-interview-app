import type { StudioStyle } from './studio';
import { defaultSetup, type Setup } from './contracts';
import type { InterviewDocument } from './types';

export const pitchFace = 'r8495a788aa1';
export const pitchAttributes: StudioStyle['attributes'] = {
  role: 'Early-stage VC Partner', expertise: 'AI, EdTech, SaaS',
  focus: ['시장성', '차별성', '고객 수요'], strictness: 3, depth: 3, temperament: 'direct',
  practiceGoal: 'Explain our business model, differentiation, and evidence of customer demand.',
  memo: '',
};
export const pitchQuestions = [
  'What’s your business model, and who would pay for Persona Interview?',
  'Why would a university choose you over other AI interview tools?',
  'What evidence do you have that students actually want that level of control?',
];
export function savedPitch(participantId?: string) {
  try {
    const saved = JSON.parse(localStorage.getItem('pitch-v1-' + participantId) || '{}') ?? {};
    if (Array.isArray(saved.questions) && saved.questions[0] === 'Who is your first customer, and what problem are you solving for them?' &&
        saved.questions[1] === 'Why would they choose Persona Interview over a general-purpose AI chatbot?' &&
        ['How would you test that advantage in your first pilot?', 'What would you measure in your first pilot to show that your product works?'].includes(saved.questions[2])) {
      delete saved.questions;
    }
    return saved;
  } catch { return {}; }
}
export const pitchIntro = "Hi, I'm Alex Lee. I'll be your AI interviewer today. Nice to meet you.";
export const pitchClose = "That concludes our interview. Thank you for your time.";

export function pitchSetup(name: string, questions: string[], deck?: InterviewDocument): Setup {
  const setup = defaultSetup();
  const investor = setup.panel[0];
  investor.displayName = 'Alex Lee';
  investor.faceId = pitchFace;
  investor.attributes = structuredClone(pitchAttributes);
  return { ...setup, interviewType: 'general', participantName: name.trim(), language: 'en',
    target: { role: 'Founder', org: 'Persona Interview', durationMin: 5 },
    panel: [investor], selectedInterviewerId: investor.interviewerId, pitchQuestions: questions.map(q => q.trim()),
    documentIds: deck ? [deck.id] : [] };
}

// Keep short slide headings and distribute the context budget across the entire deck.
export function pitchText(deck: InterviewDocument) {
  const pages = new Map<string, string[]>();
  for (const segment of deck.segments) {
    const page = segment.location.split(' · ')[0];
    const lines = pages.get(page) ?? [];
    lines.push(segment.text);
    pages.set(page, lines);
  }
  const budget = Math.floor(11000 / Math.max(1, pages.size));
  return [...pages.values()].map(lines => lines.join(' ').slice(0, budget)).join('\n').slice(0, 12000);
}
