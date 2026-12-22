import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { NOTE_THRESHOLDS, PromptSettingsInputSchema, type JudgeContext, type PromptSettings, type PromptSettingsInput } from '../shared/analysis';
import type { Setup } from '../shared/contracts';
import type { InterviewDocument } from '../shared/types';
import { aiConfig, JUDGE_INSTRUCTIONS, OMNI_NOTES_PROMPT, OMNI_TRANSCRIBE_PROMPT, REFINE_INSTRUCTIONS } from './interview-ai';
import type { RecordStore } from './persistence';

/**
 * Judge harness settings (system prompts, refine pass, note thresholds, model) are global for the deployment, not per owner:
 * the team iterates on them from the admin page while meetings keep their own versioned reports.
 */
export const SETTINGS_OWNER = 'global-settings';
const KIND = 'settings', ID = 'prompts';

export function defaultPromptSettings(): PromptSettingsInput {
  return {
    judgeInstructions: JUDGE_INSTRUCTIONS, refineEnabled: false, refineInstructions: REFINE_INSTRUCTIONS, judgeModel: '', includeVideoNotes: true, noteThresholds: { ...NOTE_THRESHOLDS },
    sttProvider: 'worker', sttCloudModel: '', sttPrompt: OMNI_TRANSCRIBE_PROMPT,
    audioNotesSource: 'rules', omniModel: '', omniNotesPrompt: OMNI_NOTES_PROMPT, omniMaxAnswerSeconds: 90, keepAnswerAudio: false,
    judgeContextBasics: true, judgeContextPosting: true, judgeContextItems: true, judgeContextDocuments: true, judgeContextMaxChars: 12_000,
  };
}
/** Short content hash recorded in every judge report, so two reports can be compared by the prompt that produced them. The STT backend is not part of it (it changes future transcripts, not existing ones). */
export function promptVersion(input: PromptSettingsInput): string {
  const omni = input.audioNotesSource === 'rules' ? null : [input.omniModel, input.omniNotesPrompt, input.omniMaxAnswerSeconds];
  const context = [input.judgeContextBasics, input.judgeContextPosting, input.judgeContextItems, input.judgeContextDocuments, input.judgeContextDocuments ? input.judgeContextMaxChars : 0];
  return createHash('sha256').update(JSON.stringify([input.judgeInstructions, input.refineEnabled ? input.refineInstructions : '', input.noteThresholds, input.includeVideoNotes, input.audioNotesSource, omni, context])).digest('hex').slice(0, 12);
}
/** Answer audio is kept whenever omni notes are on, even if the explicit switch is off. */
export const keepsAudio = (settings: PromptSettingsInput) => settings.keepAnswerAudio || settings.audioNotesSource !== 'rules';
/** Whether the configured transcription backend has its key, and the model name that will be recorded on chunks. */
export function sttStatus(settings: PromptSettingsInput): { configured: boolean; model: string; provider: PromptSettingsInput['sttProvider'] } {
  if (settings.sttProvider === 'worker') return { configured: !!aiConfig('stt').key, model: aiConfig('stt').model, provider: 'worker' };
  return { configured: !!aiConfig('omni').key, model: settings.sttCloudModel || (settings.sttProvider === 'qwen_asr' ? 'qwen-audio-3.0-asr-flash' : aiConfig('omni').model), provider: settings.sttProvider };
}
export async function loadPromptSettings(store: RecordStore): Promise<PromptSettings> {
  const stored = await store.get<Partial<PromptSettings>>(KIND, ID, SETTINGS_OWNER);
  const defaults = defaultPromptSettings();
  const parsed = PromptSettingsInputSchema.safeParse({ ...defaults, ...stored, noteThresholds: { ...defaults.noteThresholds, ...(stored?.noteThresholds || {}) } });
  const input = parsed.success ? parsed.data : defaults;  // an unreadable record falls back to the code defaults instead of blocking judgements
  return { ...input, updatedAt: stored?.updatedAt || 0, version: promptVersion(input) };
}
export async function savePromptSettings(store: RecordStore, input: PromptSettingsInput): Promise<PromptSettings> {
  const settings: PromptSettings = { ...input, updatedAt: Date.now(), version: promptVersion(input) };
  await store.put(KIND, ID, SETTINGS_OWNER, settings);
  return settings;
}
export async function resetPromptSettings(store: RecordStore): Promise<PromptSettings> {
  await store.delete(KIND, ID, SETTINGS_OWNER);
  return loadPromptSettings(store);
}
/** Password of the admin page: ADMIN_KEY, or 1234 outside production so the team can open it on a dev server. Production needs an explicit key. */
export const DEV_ADMIN_KEY = '1234';
export function adminKey(): string {
  return (process.env.ADMIN_KEY || '').trim() || (process.env.NODE_ENV !== 'production' ? DEV_ADMIN_KEY : '');
}
/** The x-admin-key header (the password typed on the page) must match adminKey(); without a configured key nothing is allowed. */
export function adminState(req: Request): { required: true; allowed: boolean } {
  const expected = adminKey();
  if (!expected) return { required: true, allowed: false };
  const given = String(req.get('x-admin-key') || '').slice(0, 512);
  return { required: true, allowed: timingSafeEqual(createHash('sha256').update(given).digest(), createHash('sha256').update(expected).digest()) };
}

/**
 * The candidate's preparation as the judge sees it: basic info, posting, listed experiences (excluded ones dropped) and uploaded
 * document text filled in order until `judgeContextMaxChars` is spent. Documents are the only unbounded input, so they are cut, never the rest.
 */
export function buildJudgeContext(setup: Setup, documents: InterviewDocument[], settings: PromptSettingsInput): JudgeContext {
  const context: JudgeContext = {};
  const practiceGoal = setup.panel.find(persona => persona.interviewerId === setup.selectedInterviewerId)?.attributes.practiceGoal;
  if (settings.judgeContextBasics) context.participant = { name: setup.participantName, interviewType: setup.interviewType, org: setup.target.org, role: setup.target.role, durationMin: setup.target.durationMin, language: setup.language, ...(practiceGoal ? { practiceGoal } : {}) };
  if (settings.judgeContextPosting && setup.posting.trim()) context.posting = setup.posting.trim();
  if (settings.judgeContextItems) {
    const byId = new Map(documents.map(d => [d.id, d.name]));
    context.items = setup.items.filter(item => item.priority !== 'exclude').map(item => ({ title: item.title, summary: item.summary, quote: item.quote, probePoints: item.probePoints, priority: item.priority, ...(item.sourceDoc ? { source: byId.get(item.sourceDoc) || '첨부 문서' } : {}) }));
  }
  if (settings.judgeContextDocuments) {
    let budget = settings.judgeContextMaxChars;
    context.documents = documents.filter(d => setup.documentIds.includes(d.id)).map(d => {
      const text = d.text.replace(/\s+/g, ' ').trim(), kept = text.slice(0, Math.max(0, budget));
      budget -= kept.length;
      return { name: d.name, type: d.type, chars: text.length, text: kept, truncated: kept.length < text.length };
    });
  }
  return context;
}
