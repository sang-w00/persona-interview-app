import { pitchFace, pitchSetup, pitchQuestions, pitchAttributes, savedPitch } from '../shared/pitch';
import { PitchDemo } from './PitchDemo';
import { ARCHIVE_CONSENT } from '../shared/interview-archive';
import { InviteDevices } from './invite-devices';
import type { NonverbalSession } from '../nonverbal/src/session/summary';
import { PrepWorkspace, prepSections, personaSteps, detailLabel, type PrepSection } from './PrepWorkspace';
import { AutoTextarea } from './AutoTextarea';
import { PersonaAvatar, PersonaChoice, StudioHero, StudioPreview, StylePicker, MediaPicker } from './PersonaStudio';
import { alignStudioPanel, newStudioInterviewer, numberedPanel, studioPreset, starterStudio, type MediaChoice } from '../shared/studio';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Check, ExternalLink, FileText, History, Link2, LoaderCircle, Mic, Moon, Plus, RotateCcw, Save, ShieldCheck, SlidersHorizontal, Square, Sun, Trash2, Upload, Video, X } from 'lucide-react';
import { SetupSchema, activeMeeting, defaultSetup, focusOptions, interviewTypes, meetingPlatform, policyFor, roles, stateLabels, temperaments, type ApplicantItem, type Capabilities, type MeetingRun, type Persona, type SavedPanel, type Setup } from '../shared/contracts';
import type { InterviewDocument } from '../shared/types';
import { useMicTest } from './useMicTest';
import { InterviewAnalysis } from './InterviewAnalysis';
import { AnalysisWorkspace } from './AnalysisWorkspace';
import type { AnalysisApi } from './interview-capture';
import { NonverbalCalibrationBox, NonverbalMeetingPanel } from '../nonverbal/src/react';
import { apiCredentials, apiHeaders, apiUrl, createGuestSession, savedSession, saveSession, splitApi } from './api';

const AdminSettings = lazy(() => import('./AdminSettings').then(({ AdminSettings }) => ({ default: AdminSettings })));
const steps = ['기본 정보', '자료', '면접관', '회의 초대'];
const descriptions = { job: '인사, 실무, 인성 면접', grad: '전공 및 연구계획 질문', defense: '심사위원 질의와 반박', general: '공통 질문으로 연습' };
const materials = { job: '자기소개서, 이력서, 포트폴리오', grad: '연구계획서, 학업계획서, 연구 경험', defense: '학위논문, 발표 자료, 실험 결과', general: '소개하고 싶은 경험과 참고 자료' };
const stamp = (value: number) => new Intl.DateTimeFormat('ko', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(value);
const json = (method: string, value?: unknown): RequestInit => ({ method, body: value === undefined ? undefined : JSON.stringify(value) });
const friendlyError = (message: string) => /TAVUS_|\.env|API 키/.test(message) ? '면접관에 연결할 수 없어요. 연결 상태를 다시 확인해 주세요.' : message;
class ApiError extends Error { constructor(message: string, public status: number) { super(message); } }
function FeedbackReview({ run, faces, busy, api, onRefresh, onHistory, onRepeat }: { run: MeetingRun; faces?: MediaChoice[]; busy: boolean; api: AnalysisApi; onRefresh: () => void; onHistory: () => void; onRepeat: () => void }) {
  const interviewer = run.setup.panel.find(persona => persona.interviewerId === run.setup.selectedInterviewerId)!;
  return <><div className="a-body feedback-body">
    <div className="review-heading"><div><div className="section-code">MY INTERVIEW · 피드백</div><h1 className="a-h1">면접 리포트</h1><p className="a-sub">질문별 피드백과 다음 연습 목표를 확인하세요.</p></div><span className="review-status connection-state ended"><Check size={14} />면접 종료</span></div>
    <div className="review-summary"><div><PersonaAvatar persona={interviewer} faces={faces} /><span><b>{interviewer.displayName}</b><small>{interviewer.attributes.role} · {temperaments[interviewer.attributes.temperament]}</small></span></div><span>{run.setup.target.role}<small>{stamp(run.createdAt)} · {run.platform === 'zoom' ? 'Zoom' : 'Google Meet'}</small></span><button className="btn ghost sm" disabled={busy} onClick={onRefresh} aria-label="대화 기록 새로고침"><RotateCcw size={13} /><span>대화 기록 새로고침</span></button></div>
    <InterviewAnalysis run={run} api={api} priorConsent={run.captureConsent === 'camera-mic-v1'} />
  </div><footer className="a-foot review-foot"><button className="btn ghost" onClick={onHistory}><History size={14} />연습 기록 보기</button><div className="ready"><b>면접 종료 확인</b><span>Tavus 대화 기록 {run.transcript.length}개</span></div><button className="btn" onClick={onRepeat}>면접관 바꿔 다시 연습<ArrowRight size={14} /></button></footer></>;
}
function sourceItems(doc: InterviewDocument, available: number): ApplicantItem[] {
  return doc.segments.filter(s => s.text.trim().length > 15).slice(0, Math.min(3, available)).map(segment => ({ id: crypto.randomUUID(), title: `${doc.name} · ${segment.location}`.slice(0, 120), summary: '', quote: segment.text.slice(0, 700), sourceDoc: doc.id, sourceSegment: segment.id, probePoints: ['본인의 기여', '주장과 근거'], priority: 'normal' }));
}
function Field({ label, children }: { label: string; children: ReactNode }) { return <label className="fld">{label}{children}</label>; }
function MicCheck() {
  const mic = useMicTest();
  return <div className="box"><h3><Mic size={16} />마이크 확인 <span className="tag">선택</span></h3><p className="muted">이어폰을 쓰면 에코를 줄일 수 있어요. 테스트 음성은 이 기기에서만 재생합니다.</p><div className="meter" aria-label="마이크 입력 레벨">{Array.from({ length: 16 }, (_, i) => <i key={i} className={mic.level * 16 > i ? '' : 'off'} style={{ height: `${20 + i * 5}%` }} />)}</div><button className="btn ghost sm" disabled={mic.state === 'recording'} onClick={() => void mic.start()}>{mic.state === 'recording' ? '5초간 녹음 중…' : mic.state === 'ready' ? '다시 테스트' : '5초 테스트 녹음'}</button>{mic.audioUrl && <audio controls src={mic.audioUrl} aria-label="테스트 녹음 재생" />}{mic.error && <p className="inline-error" role="alert">{mic.error}</p>}</div>;
}

const demoRoute = new URLSearchParams(location.search).get('demo');
const pitchMode = demoRoute === 'vc';
const draftPath = pitchMode ? '/pitch-draft' : '/draft';

function pitchPreferences(participantId: string) {
  try {
    const saved = savedPitch(participantId);
    const questions = SetupSchema.shape.pitchQuestions.safeParse(saved.questions);
    return { name: typeof saved.name === 'string' ? saved.name : '', id: saved.id, questions: questions.success && questions.data || pitchQuestions };
  } catch { return { name: '', id: '', questions: pitchQuestions }; }
}
export default function App() {
  const [setup, setSetup] = useState<Setup>(defaultSetup), [step, updateStep] = useState(0), [view, setView] = useState<'prepare' | 'meeting' | 'history' | 'analysis' | 'admin'>(() => location.hash === '#analysis' ? 'analysis' : location.hash === '#admin' ? 'admin' : 'prepare');
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null), [documents, setDocuments] = useState<InterviewDocument[]>([]), [panels, setPanels] = useState<SavedPanel[]>([]), [runs, setRuns] = useState<MeetingRun[]>([]);
  const [section, setSection] = useState<PrepSection>('지원 정보');
  function setStep(value: number) { updateStep(value); setSection(prepSections[value][0]); }
  const [studioFirst,setStudioFirst] = useState(false);
  const [mediaConsent, setMediaConsent] = useState(false);
  const pendingInvite = useRef<AbortController | null>(null);
  const [sessionMedia, setSessionMedia] = useState<{ id: string; devices: InviteDevices } | null>(null);
  const [autoRun, setAutoRun] = useState<string | null>(null), [selected, setSelected] = useState<string | null>(null), [meetingUrl, setMeetingUrl] = useState(''), [consent, setConsent] = useState(false), [connectionOpen, setConnectionOpen] = useState(false), [pasteOpen, setPasteOpen] = useState(false);
  const [pasteTitle, setPasteTitle] = useState('나의 경험'), [pasteText, setPasteText] = useState('');
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [ending, setEnding] = useState(false), [syncNotice, setSyncNotice] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState(''), [progress, setProgress] = useState<number | null>(null), [processingPdf, setProcessingPdf] = useState(false);
  const [token, setToken] = useState(() => splitApi ? savedSession()?.token || '' : ''), [theme, setTheme] = useState(() => localStorage.getItem('persona-interview-theme') || 'light');
  const [sessionError, setSessionError] = useState('');
  const tokenRef = useRef(token), busyRef = useRef(false), requestId = useRef<string | null>(null), uploadInput = useRef<HTMLInputElement>(null), mounted = useRef(true), workspaceLoaded = useRef(false);
  const pollingRef = useRef<Promise<void> | null>(null);
  const sessionInfo = useRef(savedSession()), sessionRefresh = useRef<Promise<void> | null>(null), sessionFailed = useRef(false);
  tokenRef.current = token;
  const persona = setup.panel.find(p => p.interviewerId === setup.selectedInterviewerId)!;
  const policy = policyFor(persona), platform = meetingPlatform(meetingUrl.trim()), current = runs.find(run => run.id === selected);
  const refreshSession = useCallback(async (force = false) => {
    if (!splitApi) return;
    if (sessionFailed.current) throw new Error('면접 공간에 다시 연결해 주세요.');
    if (sessionRefresh.current) return sessionRefresh.current;
    if (!force && sessionInfo.current?.token && sessionInfo.current.expiresAt > Date.now() && !sessionInfo.current.requiresVerification) return;
    const pending = (async () => {
      try {
        const session = await createGuestSession(sessionInfo.current?.token);
        sessionInfo.current = session; saveSession(session); tokenRef.current = session.token; setToken(session.token); setSessionError('');
      } catch (problem) {
        sessionFailed.current = true;
        setSessionError(problem instanceof Error && !/Failed to fetch|NetworkError/.test(problem.message) ? problem.message : '면접 공간에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.');
        throw problem;
      } finally { sessionRefresh.current = null; }
    })();
    sessionRefresh.current = pending;
    return pending;
  }, []);
  const api = useCallback(async <T,>(path: string, options: RequestInit = {}): Promise<T> => {
    if (splitApi && sessionFailed.current) throw new ApiError('면접 공간에 다시 연결해 주세요.', 401);
    const send = async (requestToken: string) => {
      const headers = apiHeaders(requestToken, options.headers);
      if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
      try { return await fetch(apiUrl(path), { ...options, headers, credentials: apiCredentials }); }
      catch { throw new ApiError('연결할 수 없어요. 잠시 후 다시 시도해 주세요.', 0); }
    };
    const requestToken = tokenRef.current;
    let response = await send(requestToken);
    if (splitApi && response.status === 401) {
      if (requestToken === tokenRef.current) await refreshSession(true);
      response = await send(tokenRef.current);
      if (response.status === 401) {
        sessionFailed.current = true; setSessionError('면접 공간의 연결을 확인하지 못했어요. 다시 연결해 주세요.');
        throw new ApiError('면접 공간에 다시 연결해 주세요.', 401);
      }
    }
    const body = await response.json().catch(() => ({ error: '응답을 읽지 못했어요. 잠시 후 다시 시도해 주세요.' }));
    if (!response.ok) throw new ApiError(friendlyError(body.error || '요청을 처리하지 못했습니다.'), response.status); return body;
  }, [refreshSession]);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      await refreshSession();
      const caps = await api<Capabilities>('/config'); if (!mounted.current) return; setCapabilities(caps);
      const [draft, docs, saved, meetings] = await Promise.all([api<Setup | null>(draftPath), api<InterviewDocument[]>('/documents'), api<SavedPanel[]>('/panels'), api<MeetingRun[]>('/meetings')]);
      if (!mounted.current) return false; setDocuments(docs); setPanels(saved); setRuns(meetings);
      if (pitchMode && !draft) {
        const savedPitch = pitchPreferences(caps.participantId);
        const initial = pitchSetup(savedPitch.name, savedPitch.questions, docs.find(doc => doc.id === savedPitch.id));
        setSetup({ ...initial, pitchQuestions: undefined });
      } else if (draft) {
        if (pitchMode) {
          for (const member of draft.panel) {
            if (member.faceId === pitchFace && member.attributes.role === 'Seed investor') member.attributes = structuredClone(pitchAttributes);
          }
        }
        setSetup({ ...draft, panel: alignStudioPanel(draft.interviewType, draft.panel, caps.faces), documentIds: draft.documentIds.filter(id => docs.some(doc => doc.id === id)), items: draft.items.filter(item => !item.sourceDoc || docs.some(doc => doc.id === item.sourceDoc)) });
      } else setSetup(previous => ({ ...previous, panel: alignStudioPanel(previous.interviewType, previous.panel, caps.faces, true) }));
      const ongoing = meetings.find(run => activeMeeting(run.state)); if (ongoing) { setSelected(ongoing.id); if (!['#analysis', '#admin'].includes(location.hash)) setView('meeting'); }
      workspaceLoaded.current = true;
      return true;
    } catch (problem) { if (mounted.current && !sessionFailed.current) { setError((problem as Error).message); setConnectionOpen(true); } return false; }
    finally { if (mounted.current) setLoading(false); }
  }, [api, refreshSession]);
  useEffect(() => { mounted.current = true; void load(); return () => { mounted.current = false; }; }, [load]);
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem('persona-interview-theme', theme); }, [theme]);
  useEffect(() => {
    const hash = view === 'analysis' ? '#analysis' : view === 'admin' ? '#admin' : ['#analysis', '#admin'].includes(location.hash) ? '' : location.hash;
    if (location.hash !== hash) history.replaceState(null, '', `${location.pathname}${location.search}${hash}`);
  }, [view]);
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(''), 4500); return () => clearTimeout(timer); }, [notice]);
  const updateRun = useCallback((run: MeetingRun) => setRuns(previous => [run, ...previous.filter(item => item.id !== run.id)].sort((a, b) => b.createdAt - a.createdAt)), []);
  useEffect(() => {
    if (sessionError || view !== 'meeting' || !current?.conversationId || !activeMeeting(current.state)) return;
    const timer = window.setInterval(() => { if (busyRef.current || pollingRef.current) return;
      const polling = api<MeetingRun>(`/meetings/${current.id}/sync`, json('POST')).then(run => { if (mounted.current) { updateRun(run); setSyncNotice(''); } }).catch(problem => { if (mounted.current && !busyRef.current && !(problem instanceof ApiError && problem.status === 409)) setSyncNotice('상태 확인이 지연되고 있어요. 잠시 후 다시 확인할게요.'); }).finally(() => { if (pollingRef.current === polling) pollingRef.current = null; });
      pollingRef.current = polling;
    }, 8000); return () => clearInterval(timer);
  }, [api, current?.id, current?.conversationId, current?.state, sessionError, updateRun, view]);
  async function perform(action: () => Promise<void>) {
    if (busyRef.current) return; busyRef.current = true; setBusy(true); setError('');
    // Keep the user's action queued while a background status request releases its server lock.
    try { await pollingRef.current; if (mounted.current) await action(); } catch (problem) { if (mounted.current) { setError((problem as Error).message); } }
    finally { busyRef.current = false; if (mounted.current) { setBusy(false); setProgress(null); } }
  }
  function setArchiveSharing(run: MeetingRun) {
    const sharing = run.archiveConsent === ARCHIVE_CONSENT;
    if (!sharing && !window.confirm('참가자 이름, 대화 전사, 피드백과 평가 점수를 관리자에게 공유할까요?')) return;
    void perform(async () => {
      updateRun(await api<MeetingRun>(`/meetings/${run.id}/archive-consent`, json('PUT', { consent: sharing ? null : ARCHIVE_CONSENT })));
      setNotice(sharing ? '이 면접 기록의 공유를 해제했어요.' : '면접 기록을 관리자에게 공유했어요.');
    });
  }
  async function endMeeting(run: MeetingRun) {
    if (busyRef.current || !window.confirm('회의에서 AI 면접관을 퇴장시킬까요?')) return;
    setEnding(true); setSyncNotice('');
    try { await perform(async () => updateRun(await api<MeetingRun>(`/meetings/${run.id}/end`, json('POST')))); }
    finally { if (mounted.current) setEnding(false); }
  }
  function updatePersona(patch: Partial<Persona>) { setSetup(previous => ({ ...previous, panel: previous.panel.map(p => p.interviewerId === previous.selectedInterviewerId ? { ...p, ...patch } : p) })); }
  function attributes(patch: Partial<Persona['attributes']>) { updatePersona({ attributes: { ...persona.attributes, ...patch } }); }
  const sequence: readonly PrepSection[] = step === 0 ? prepSections[0] : step === 2 ? personaSteps : [];
  const choiceIndex = sequence.indexOf(section);
  const previousChoice = sequence[choiceIndex - 1];
  const nextChoice = choiceIndex >= 0 ? sequence[choiceIndex + 1] : undefined;
  const pitchIssue = !pitchMode ? null
    : setup.language !== 'en' ? { step: 0, section: '면접 조건' as const, message: 'VC 피칭은 면접 언어를 English로 선택해 주세요.' }
    : setup.documentIds.length > 1 ? { step: 1, section: '자료 추가' as const, message: 'VC 피칭에 쓸 발표 자료 한 개만 선택해 주세요.' }
    : persona.faceId !== pitchFace ? { step: 2, section: '아바타' as const, message: 'VC 피칭에 사용할 이 대표 아바타를 선택해 주세요.' } : null;
  const styles = capabilities?.styles || starterStudio.styles;
  const shownStyles = pitchMode
    ? styles.map((style, index) => index === 2 ? { ...style, attributes: pitchAttributes } : style)
    : styles;
  const shownFocus = pitchMode ? [...pitchAttributes.focus, ...focusOptions.slice(0, 5)] : focusOptions;
  const nextStage = step === 2 && studioFirst ? 0 : step + 1;
  function advanceChoice() {
    if (nextChoice) setSection(nextChoice);
  }
  function nextPage() {
    if (step === 0 && section === '지원 정보' && (!setup.participantName.trim() || !setup.target.role.trim())) {
      void go(1);
      return;
    }
    if (nextChoice) advanceChoice();
    else void go(nextStage);
  }
  async function go(next: number, subsection: PrepSection = prepSections[next][0]) {
    const missingBasic = !setup.participantName.trim() ? 'participant-name' : !setup.target.role.trim() ? 'target-role' : null;
    if (missingBasic && (next === 3 || (next > step && step === 0))) {
      setStep(0);
      setError(next === 3 ? '면접 초대 전에 참가자 이름과 직무 또는 연구 분야를 입력해 주세요.' : '참가자 이름과 직무 또는 연구 분야를 입력해 주세요.');
      requestAnimationFrame(() => document.getElementById(missingBasic)?.focus());
      return;
    }
    if (next === 3 && pitchIssue) {
      updateStep(pitchIssue.step);
      setSection(pitchIssue.section);
      setError(pitchIssue.message);
      return;
    }
    if (step === 2 && next !== step) {
      const unnamed = setup.panel.find(p => !p.displayName.trim());
      if (unnamed) {
        setSetup(previous => ({ ...previous, selectedInterviewerId: unnamed.interviewerId }));
        setSection('세부 설정');
        setError('각 면접관의 호칭을 입력해 주세요.');
        requestAnimationFrame(() => document.getElementById('persona-name')?.focus());
        return;
      }
    }
    await perform(async () => { await api(draftPath, json('PUT', setup)); updateStep(next); if (next === 0) setStudioFirst(false); setSection(subsection); setView('prepare'); window.scrollTo({ top: 0, behavior: 'instant' }); });
  }
  const faces = capabilities?.faces ?? [];
  function setType(type: Setup['interviewType']) { if (type === setup.interviewType) return; const signature = (panel: Persona[]) => JSON.stringify(panel.map(p => [p.displayName,p.attributes,p.faceId]));
    if (studioFirst || signature(setup.panel) !== signature(studioPreset(setup.interviewType, faces))) { setSetup({ ...setup, interviewType: type }); return; } const panel = studioPreset(type, faces); setSetup({ ...setup, interviewType: type, panel, selectedInterviewerId: panel[Math.min(1, panel.length - 1)].interviewerId }); }
  function addDocument(doc: InterviewDocument) {
    setDocuments(previous => [doc, ...previous]);
    setSetup(previous => {
      const items = sourceItems(doc, 20 - previous.items.length);
      return { ...previous, documentIds: [...previous.documentIds, doc.id], items: [...previous.items, ...items] };
    });
  }
  async function upload(files: FileList | File[] | null) {
    if (!files?.length) return;
    await perform(async () => {
      if (setup.documentIds.length + files.length > 5) throw new Error('한 면접에 최대 5개 자료를 선택할 수 있습니다.');
      for (const file of Array.from(files)) {
        if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name}: 파일당 최대 20MB입니다.`);
        if (/\.pdf$/i.test(file.name)) {
          setProcessingPdf(true);
          try {
            const { extractPdfText } = await import('./pdf');
            const extracted = await extractPdfText(file);
            addDocument(await api<InterviewDocument>('/documents/extracted', json('POST', extracted)));
          } finally { setProcessingPdf(false); }
          continue;
        }
        const doc = await new Promise<InterviewDocument>((resolve, reject) => {
          const sendUpload = (retried = false) => {
            if (splitApi && sessionFailed.current) { reject(new Error('면접 공간에 다시 연결해 주세요.')); return; }
            const requestToken = tokenRef.current, xhr = new XMLHttpRequest(); xhr.open('POST', apiUrl(`/documents?name=${encodeURIComponent(file.name)}`)); xhr.setRequestHeader('Content-Type', 'application/octet-stream'); apiHeaders(requestToken).forEach((value, name) => xhr.setRequestHeader(name, value));
            xhr.withCredentials = false;
            xhr.upload.onprogress = event => { if (event.lengthComputable) setProgress(Math.round(event.loaded / event.total * 100)); };
            xhr.onload = () => { void (async () => {
              if (splitApi && xhr.status === 401) {
                if (!retried) { if (requestToken === tokenRef.current) await refreshSession(true); sendUpload(true); return; }
                sessionFailed.current = true; setSessionError('면접 공간의 연결을 확인하지 못했어요. 다시 연결해 주세요.'); throw new Error('면접 공간에 다시 연결해 주세요.');
              }
              let body;
              try { body = JSON.parse(xhr.responseText); } catch { throw new Error('응답을 읽지 못했어요. 잠시 후 다시 시도해 주세요.'); }
              if (xhr.status >= 200 && xhr.status < 300) resolve(body); else reject(new Error(body.error || '자료를 읽지 못했습니다.'));
            })().catch(reject); };
            xhr.onerror = () => reject(new Error('파일 전송이 끊겼습니다. 자료 목록을 확인해 주세요.')); xhr.send(file);
          };
          sendUpload();
        }); addDocument(doc);
      }
      setNotice('자료를 읽었습니다. 원문에서 선택한 항목을 확인해 주세요.');
    }); if (uploadInput.current) uploadInput.current.value = '';
  }
  function editItem(id: string, patch: Partial<ApplicantItem>) { setSetup(previous => ({ ...previous, items: previous.items.map(item => item.id === id ? { ...item, ...patch } : item) })); }
  useEffect(() => {
    const cancel = () => pendingInvite.current?.abort();
    window.addEventListener('pagehide', cancel);
    return () => { window.removeEventListener('pagehide', cancel); cancel(); };
  }, [view, step]);
  const media = sessionMedia?.id === current?.id && view === 'meeting' && current && ['requested', 'joined'].includes(current.state) ? sessionMedia?.devices : undefined;
  useEffect(() => {
    if (!sessionMedia) return;
    if (!media) { sessionMedia.devices.close(); setSessionMedia(null); }
    const close = () => sessionMedia.devices.close();
    window.addEventListener('pagehide', close);
    return () => { window.removeEventListener('pagehide', close); close(); };
  }, [sessionMedia, media]);
  const saveVideo = useCallback((session: NonverbalSession) => {
    void api(`/meetings/${session.meetingId}/analysis/nonverbal`, json('POST', session)).catch(() => {
      if (mounted.current) setError('카메라 기록 전송이 지연됐어요. 피드백에서 비언어 기록 반영을 눌러 다시 저장해 주세요.');
    });
  }, [api]);
  const logCamera = useCallback((id: string, status: string) => {
    void api(`/meetings/${id}/device-events`, json('POST', {status})).catch(() => {});
  }, [api]);
  async function invite(demo?: { setup: Setup; url: string }) {
    if (!demo && (!consent || !mediaConsent)) return;
    await perform(async () => {
      if (pitchIssue) throw new Error(pitchIssue.message);
      const invitation = pitchMode ? { ...setup, pitchQuestions: pitchPreferences(capabilities?.participantId ?? '').questions } : demo?.setup ?? setup;
      const attempt = new AbortController();
      pendingInvite.current = attempt;
      let devices: InviteDevices | undefined;
      try {
        try { devices = await InviteDevices.open(); }
        catch (error) { void api('/device-events', json('POST', { status: 'denied' })).catch(() => {}); throw error; }
        void api('/device-events', json('POST', { status: 'ready' })).catch(() => {});
        const close = () => devices?.close();
        attempt.signal.addEventListener('abort', close, { once: true });
        if (attempt.signal.aborted) return;
        const health = await api<{stt:{configured:boolean}}>('/analysis/config');
        if (attempt.signal.aborted) return;
        if (!health.stt.configured) throw new Error('마이크 전사 서비스가 준비되지 않아 초대를 보류했어요.');
        try { await Promise.all([devices.prepare(), demo ? undefined : api(draftPath, json('PUT', setup))]); }
        catch (error) { void api('/device-events', json('POST', { status:'prepare_failed' })).catch(() => {}); throw error; }
        if (attempt.signal.aborted) return;
        if (!devices.ready) throw new Error('카메라 또는 마이크 연결이 끊어졌어요. 다시 확인한 뒤 초대해 주세요.');
        requestId.current ||= crypto.randomUUID();
        const run = await api<MeetingRun>('/meetings', json('POST', { requestId: requestId.current, setup: invitation, meetingUrl: demo?.url ?? meetingUrl.trim(), consent: demo ? true : consent, captureConsent: 'camera-mic-v1', archiveConsent: ARCHIVE_CONSENT }));
        if (attempt.signal.aborted) return;
        if (['requested', 'joined'].includes(run.state)) {
          setSessionMedia({ id: run.id, devices });
          devices = undefined;
          setAutoRun(run.id);
        }
        updateRun(run); setSelected(run.id); setView('meeting'); requestId.current = null; setConsent(false); setMediaConsent(false);
      } finally { devices?.close(); pendingInvite.current = null; }
    });
  }
  async function recover() {
    await perform(async () => {
      const meetings = await api<MeetingRun[]>('/meetings'); setRuns(meetings);
      const run = meetings.find(r => r.id === requestId.current) || meetings.find(r => activeMeeting(r.state));
      if (!run) { setNotice('저장된 참가 요청이 없습니다. 같은 요청으로 다시 시도할 수 있습니다.'); return; }
      if (run.id === requestId.current && consent && mediaConsent && ['requested','joined'].includes(run.state)) {
        let devices: InviteDevices | undefined;
        const attempt = new AbortController(); pendingInvite.current = attempt;
        try {
          devices = await InviteDevices.open();
          if (attempt.signal.aborted) return;
          const acquired = devices;
          attempt.signal.addEventListener('abort', () => acquired.close(), { once: true });
          await devices.prepare();
          if (attempt.signal.aborted) return;
          setSessionMedia({id:run.id,devices}); setAutoRun(run.id); devices = undefined;
        } catch { setError('기존 초대는 복구했어요. 회의 화면에서 수집을 다시 시작해 주세요.'); }
        finally { devices?.close(); pendingInvite.current = null; }
      }
      setSelected(run.id); setView('meeting'); requestId.current = null; setConsent(false); setMediaConsent(false);
    });
  }
  function openAnalysis() { history.replaceState(null, '', `${location.pathname}${location.search}#analysis`); setView('analysis'); setError(''); }
  function openAdmin() { history.replaceState(null, '', `${location.pathname}${location.search}#admin`); setView('admin'); setError(''); }
  function prepareFromAnalysis() { history.replaceState(null, '', `${location.pathname}${location.search}`); setView('prepare'); }
  async function refreshConnection() {
    await perform(async () => {
      if (!workspaceLoaded.current) {
        if (!(await load())) return;
      } else {
        const caps = await api<Capabilities>('/config');
        // Validate an app password without replacing the current unsaved preparation.
        if (caps.accessRequired) await api('/draft');
        setCapabilities(caps);
      }
      setConnectionOpen(false); setNotice('연결 상태를 확인했습니다.');
    });
  }

  useEffect(() => {
    if (connectionOpen && view === 'prepare') document.querySelector('.connection-panel')?.scrollIntoView({ block: 'nearest' });
  }, [connectionOpen, view]);

  const messages = <>
      {connectionOpen && <section className="connection-panel" aria-label="면접관 연결 상태"><div><ShieldCheck size={18} /><div><h2>{capabilities?.configured && !capabilities.error ? '면접관을 초대할 준비가 되었어요' : '면접관 연결을 확인해 주세요'}</h2><p>{capabilities?.configured && !capabilities.error ? '아바타를 고르고 회의 링크를 입력하면 면접관을 초대할 수 있어요.' : '지금은 면접관에 연결할 수 없어요. 잠시 후 다시 확인해 주세요.'}</p></div></div>{!splitApi && capabilities?.accessRequired && <Field label="접근 암호"><input type="password" autoComplete="off" value={token} onChange={event => setToken(event.target.value)} /></Field>}<div className="connection-panel-actions"><button className="btn ghost sm" disabled={busy} onClick={() => void refreshConnection()}><RotateCcw size={14} />연결 다시 확인</button><button className="icon-btn" aria-label="연결 상태 닫기" onClick={() => setConnectionOpen(false)}><X size={16} /></button></div></section>}
      {error && <div className="message error" role="alert"><span>{friendlyError(error)}</span><button aria-label="오류 닫기" onClick={() => setError('')}><X size={16} /></button></div>}
      {notice && <div className="message success" role="status"><Check size={15} />{notice}</div>}
  </>;
  if (splitApi && sessionError) return <div className="product session-product"><header className="product-bar"><span className="logo"><i />Persona Interview</span></header><main className="session-space"><section className="session-card"><span className="session-icon"><ShieldCheck size={25} /></span><div className="section-code">PERSONA INTERVIEW</div><h1>면접 공간에 연결하지 못했어요</h1><p role="alert">{sessionError}</p><button className="btn" onClick={() => { sessionFailed.current = false; setSessionError(''); setError(''); void load(); }}><RotateCcw size={16} />다시 연결하기</button><small>연결이 돌아오면 준비한 내용을 이어서 볼 수 있어요.</small></section></main><footer className="product-footer"><span>Persona Interview</span></footer></div>;
  if (demoRoute === 'rehearse' && view === 'prepare' && !loading) return <div className="product">
    <header className="product-bar"><a className="logo" href={location.pathname}><i/>Persona Interview</a></header>
    <main>{messages}<PitchDemo api={api} docs={documents} caps={capabilities} busy={busy}
      add={doc => setDocuments(previous => [doc, ...previous])} invite={(setup, url) => void invite({ setup, url })}/></main>
  </div>;
  return <div className={view === 'prepare' ? 'product prep-layout' : view === 'meeting' && current?.state === 'ended' ? 'product report-layout' : 'product'}>
    <header className="product-bar"><a className="logo" href="#" onClick={event => { event.preventDefault(); prepareFromAnalysis(); }}><i />Persona Interview</a><div className="product-actions"><button className="analysis-nav" aria-label="전사·평가" aria-pressed={view === 'analysis'} onClick={openAnalysis}><Mic size={16} /><span>전사·평가</span></button><button aria-label="관리자 설정" aria-pressed={view === 'admin'} onClick={openAdmin}><SlidersHorizontal size={16} /><span>관리자</span></button><button aria-label="회의 기록" onClick={() => { setView('history'); setError(''); }}><History size={16} /><span>회의 기록</span></button><button onClick={() => setConnectionOpen(previous => !previous)} aria-label="연결 상태" aria-expanded={connectionOpen}><ShieldCheck size={17} /></button><button aria-label={theme === 'light' ? '어두운 테마' : '밝은 테마'} onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>{theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}</button></div></header>
    <main className="product-frame">
      {view === 'prepare' && <div className="app-top"><ol className="steps" aria-label="면접 준비 단계">{steps.map((label, index) => <li key={label} className={view === 'prepare' ? index === step ? 'on' : index < step ? 'done' : '' : 'done'}><button disabled={busy || index > step || view !== 'prepare'} onClick={() => void go(index)} aria-current={view === 'prepare' && step === index ? 'step' : undefined}>{index < step || view !== 'prepare' ? <Check size={12} /> : <span>{index + 1}</span>}{label}</button></li>)}</ol><span className="who-chip">{setup.participantName || '나의 면접 공간'}</span></div>}
      {(view !== 'prepare' || loading) && messages}
      {view === 'admin' ? <Suspense fallback={<p role="status">관리자 화면을 여는 중이에요.</p>}><AdminSettings api={api} onStudioSaved={() => { void api<Capabilities>('/config').then(setCapabilities).catch(() => setError('새 스튜디오 설정을 불러오지 못했어요.')); }} /></Suspense> : view === 'analysis' ? <AnalysisWorkspace api={api} runs={runs} onPrepare={prepareFromAnalysis} /> : loading ? <div className="loading"><LoaderCircle className="spin" size={20} />{splitApi ? '면접 공간을 여는 중입니다…' : '준비한 면접을 불러오는 중입니다…'}</div> : view === 'prepare' ? <>
        <PrepWorkspace step={step} section={section} onSection={setSection} messages={messages} busy={busy}
          back={<button className="btn ghost" disabled={busy || (step === 0 && !previousChoice)} onClick={() => previousChoice ? setSection(previousChoice) : void go(step-1)}><ArrowLeft size={15} />{previousChoice ? '이전 선택' : '이전'}</button>}
          next={step < 3 ? <button className="btn" disabled={busy} onClick={nextPage}>다음: {nextChoice ? detailLabel(nextChoice) : steps[nextStage]}<ArrowRight size={15} /></button> : <button className="btn invite" disabled={busy || !platform || !consent || !mediaConsent || !capabilities?.configured || (!persona.faceId && !capabilities.defaultFaceId)} onClick={() => void invite()}>{busy ? <LoaderCircle size={17} className="spin" /> : <Video size={17} />}{busy ? '장치 준비 및 초대 중…' : 'AI 면접관 초대하기'}<ArrowRight size={16} /></button>}>
          {step === 0 && section === '지원 정보' && <div className="prep-intro">
            <StudioHero faces={capabilities?.faces || []} onEdit={() => { setStudioFirst(true); setError(''); setStep(2); window.scrollTo(0,0); }}/>
            <section className="prep-basics"><h2 className="a-h1">어떤 면접을 준비하고 있나요?</h2>
              <div className="prep-fields"><Field label="참가자 이름"><input id="participant-name" maxLength={80} placeholder="이름을 입력해 주세요" value={setup.participantName} onChange={e => setSetup({ ...setup, participantName: e.target.value })} /></Field><Field label="지원 기관"><input value={setup.target.org} maxLength={150} placeholder="지원 기업·학교·기관" onChange={e => setSetup({ ...setup, target: { ...setup.target, org: e.target.value } })} /></Field><Field label="직무 또는 연구 분야"><input id="target-role" value={setup.target.role} maxLength={200} placeholder="예: 백엔드 개발자, 멀티모달 연구" onChange={e => setSetup({ ...setup, target: { ...setup.target, role: e.target.value } })} /></Field></div>
            </section></div>}
          {step === 0 && section === '면접 조건' && <><h2 className="a-h1">면접 조건</h2><div className="type-row">{Object.entries(interviewTypes).map(([key, text]) => <button key={key} className={`type-card ${setup.interviewType === key ? 'on' : ''}`} aria-pressed={setup.interviewType === key} onClick={() => setType(key as Setup['interviewType'])}><b>{text}</b><span>{descriptions[key as Setup['interviewType']]}</span></button>)}</div>
            <div className="prep-fields"><div className="full duration"><span className="lbl">면접 길이</span><div className="len-row"><div className="segx">{[10, 20].map(min => <button key={min} aria-pressed={setup.target.durationMin === min} className={setup.target.durationMin === min ? 'on' : ''} onClick={() => setSetup({ ...setup, target: { ...setup.target, durationMin: min } })}>{min}분</button>)}<span className="custom-length"><label htmlFor="duration">직접 입력</label><input id="duration" type="number" min={5} max={60} value={setup.target.durationMin} onChange={e => setSetup({ ...setup, target: { ...setup.target, durationMin: Number(e.target.value) } })} /><span>분</span></span></div><small>5–60분 · 목표 시간에 맞춰 면접을 진행합니다.</small></div></div>
              <Field label="면접 언어"><select value={setup.language} onChange={e => setSetup({ ...setup, language: e.target.value as Setup['language'] })}><option value="ko">한국어</option><option value="en">English</option></select></Field></div></>}
          {step === 0 && section === '모집요강' && <><Field label="채용공고나 모집요강 붙여넣기 (선택)"><AutoTextarea className="tall" maxLength={6000} value={setup.posting} placeholder="면접관이 참고할 평가 기준이나 지원 자격을 붙여넣어 주세요." onChange={e => setSetup({ ...setup, posting: e.target.value })} /></Field></>}
          {step === 1 && <><div className="section-code">자료 업로드</div><h1 className="a-h1">면접관이 참고할 자료를 올려주세요</h1><p className="a-sub">권장 자료: {materials[setup.interviewType]}. 질문할 경험을 직접 정할 수 있어요.</p>{section === '자료 추가' && <div><input className="sr" ref={uploadInput} aria-label="면접 자료 업로드" type="file" multiple accept=".pdf,.docx,.pptx,.txt,.md" onChange={e => void upload(e.target.files)} /><button className="drop" disabled={busy} onClick={() => uploadInput.current?.click()} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); void upload(Array.from(e.dataTransfer.files)); }}><Upload size={22} /><b>{processingPdf ? 'PDF 텍스트를 읽는 중입니다…' : progress !== null ? `자료 전송 ${progress}%` : '파일을 끌어다 놓거나 선택하세요'}</b>PDF, DOCX, PPTX, TXT, MD<br />파일당 20MB · 한 면접 최대 5개</button><button className="btn ghost sm paste-button" disabled={busy || setup.documentIds.length >= 5} onClick={() => setPasteOpen(true)}><FileText size={14} />텍스트 붙여넣기</button>
              <ul className="files">{documents.map(doc => <li key={doc.id}><label className="file-choice"><input type="checkbox" checked={setup.documentIds.includes(doc.id)} disabled={busy || (!setup.documentIds.includes(doc.id) && setup.documentIds.length >= 5)} onChange={() => setSetup(previous => ({ ...previous, documentIds: previous.documentIds.includes(doc.id) ? previous.documentIds.filter(id => id !== doc.id) : [...previous.documentIds, doc.id], items: previous.documentIds.includes(doc.id) ? previous.items.filter(item => item.sourceDoc !== doc.id) : [...previous.items, ...sourceItems(doc, 20 - previous.items.length)] }))} /><strong>{doc.name}</strong></label><button className="icon-btn" aria-label={`${doc.name} 자료 삭제`} disabled={busy} onClick={() => void perform(async () => { if (!window.confirm('업로드한 자료와 이번 준비의 관련 항목을 삭제할까요?')) return; await api(`/documents/${doc.id}`, json('DELETE')); setDocuments(previous => previous.filter(d => d.id !== doc.id)); setSetup(previous => ({ ...previous, documentIds: previous.documentIds.filter(id => id !== doc.id), items: previous.items.filter(item => item.sourceDoc !== doc.id) })); })}><Trash2 size={14} /></button><small><span className="ok">추출 완료</span> · {doc.text.length.toLocaleString()}자 · {doc.segments.length}개 문단</small><details><summary>추출 원문 확인</summary>{doc.segments.map(segment => <p key={segment.id}><small>{segment.location}</small>{segment.text}</p>)}</details></li>)}</ul></div>}
              {section === '경험 편집' && <div><div className="items-head"><h3>면접관이 파고들 경험 {setup.items.length}개</h3><button className="btn ghost sm" disabled={setup.items.length >= 20} onClick={() => setSetup(previous => ({ ...previous, items: [...previous.items, { id: crypto.randomUUID(), title: '직접 추가한 경험', summary: '', quote: '면접에서 이야기하고 싶은 경험을 입력해 주세요.', probePoints: ['본인의 기여'], priority: 'normal' }] }))}><Plus size={13} />직접 추가하기</button></div><p className="analyzer-note">자료에서 가져온 경험을 확인해 주세요. 꼭 이야기하고 싶은 항목을 고르거나 직접 다듬을 수 있어요.</p>{setup.items.length === 0 && <div className="empty-box">자료를 올리거나 경험을 직접 추가해 주세요.<br />자료 없이 다음 단계로 진행해도 됩니다.</div>}
                {setup.items.map(item => <article className={`item ${item.priority === 'exclude' ? 'ex' : ''}`} key={item.id}><div><input className="item-title" aria-label="경험 제목" value={item.title} maxLength={120} onChange={e => editItem(item.id, { title: e.target.value })} /><span className="src">{documents.find(doc => doc.id === item.sourceDoc)?.name || '직접 작성'}</span>{item.sourceDoc ? <q>{item.quote}</q> : <AutoTextarea aria-label="경험 내용" value={item.quote} maxLength={2000} onChange={e => editItem(item.id, { quote: e.target.value })} />}<div className="probe">확인할 점: {item.probePoints.join(', ')}</div></div><div className="prio" role="group" aria-label={`${item.title} 우선순위`}>{([['must', '꼭 물어보기'], ['normal', '기본'], ['exclude', '제외']] as const).map(([key, label]) => <button key={key} className={item.priority === key ? 'on' : ''} aria-pressed={item.priority === key} onClick={() => editItem(item.id, { priority: key })}>{label}</button>)}</div><div className="item-actions"><button className="mini danger-text" onClick={() => setSetup(previous => ({ ...previous, items: previous.items.filter(i => i.id !== item.id) }))}>항목 삭제</button></div></article>)}
              </div>}</>}
          {step===2 && <div className="persona-guide">
            <div><span className="persona-progress" aria-label={`전체 ${personaSteps.length}개 중 ${choiceIndex+1}번째 선택`}>{choiceIndex+1} / {personaSteps.length}</span>
              <span className="persona-current">{persona.displayName || `면접관 ${setup.panel.indexOf(persona) + 1}`}</span></div>
          </div>}
          {step === 2 && section === '질문 스타일' && <div className="prep-style"><StylePicker persona={persona} styles={shownStyles} onChoose={({ attributes: style }) => attributes({ ...(pitchMode && style.role === pitchAttributes.role ? { expertise: style.expertise } : {}), role: style.role, focus: [...style.focus], strictness: style.strictness, depth: style.depth, temperament: style.temperament })}/><div><StudioPreview persona={persona}/><section className="policy" aria-label="면접관의 질문 방식" aria-live="polite"><h3>면접관의 질문 방식</h3><div className="chips"><span className="tag">꼬리 질문 최대 {policy.maxFollowUps}회</span><span className="tag">반박 {['낮음', '보통', '높음'][persona.attributes.strictness - 1]}</span><span className="tag">{temperaments[persona.attributes.temperament]}</span></div><p>{policy.speechStyle}. {persona.attributes.strictness === 3 ? '숫자가 나오면 비교 기준과 근거를 확인합니다.' : '경험을 먼저 듣고 빠진 내용을 확인합니다.'}</p></section></div></div>}
          {step === 2 && section === '면접관 구성' && <div className="prep-panel"><h2 className="persona-question">누구와 연습할까요?</h2><p className="persona-hint">면접관을 고르면 아바타 선택으로 넘어가요.</p><Field label="기본 구성 불러오기"><select value="" onChange={e => { if (e.target.value === 'preset') { const panel = pitchMode ? pitchSetup('', pitchQuestions).panel : studioPreset(setup.interviewType, faces); setSetup({ ...setup, panel, selectedInterviewerId: panel[Math.min(1, panel.length - 1)].interviewerId }); } else { const saved = panels.find(p => p.id === e.target.value); if (saved) setSetup({ ...setup, panel: alignStudioPanel(setup.interviewType, structuredClone(saved.panel), faces), selectedInterviewerId: saved.selectedInterviewerId }); } }}><option value="" disabled>구성을 선택해 주세요</option><option value="preset">{interviewTypes[setup.interviewType]} 기본 구성</option>{panels.map(panel => <option key={panel.id} value={panel.id}>{panel.name}</option>)}</select></Field><div className="ivlist">{setup.panel.map((p, index) => <div className="ivw" key={p.interviewerId}><button className={`ivc ${p.interviewerId === persona.interviewerId ? 'on' : ''}`} aria-pressed={p.interviewerId === persona.interviewerId} onClick={() => { setSetup(previous=>({ ...previous, selectedInterviewerId:p.interviewerId })); advanceChoice(); }}><PersonaAvatar persona={p} faces={faces} /><span><b>면접관 {index + 1}</b><span>{p.displayName !== `면접관 ${index + 1}` && p.displayName + ' · '}{p.attributes.role}, 엄격도 {['낮음', '보통', '높음'][p.attributes.strictness - 1]}</span></span></button><button className="del" aria-label={`면접관 ${index + 1} 삭제`} disabled={setup.panel.length <= 1} onClick={() => { const panel = numberedPanel(setup.panel.filter(item => item.interviewerId !== p.interviewerId)); setSetup({ ...setup, panel, selectedInterviewerId: p.interviewerId === persona.interviewerId ? panel[0].interviewerId : persona.interviewerId }); }}><X size={15} /></button></div>)}<button className="add" disabled={setup.panel.length >= 3} onClick={() => { const p = newStudioInterviewer(setup.panel, faces); setSetup({ ...setup, panel: [...setup.panel, p], selectedInterviewerId: p.interviewerId }); }}><Plus size={14} />면접관 추가 (최대 3명)</button></div><p className="scope-note">설정은 최대 3명까지 보관합니다.<br />이번 회의에는 <b>선택한 면접관 1명</b>이 참가합니다.</p>
              <button className="btn ghost sm save-panel" disabled={busy} onClick={() => void perform(async () => { const panel = await api<SavedPanel>('/panels', json('POST', { name: `${setup.target.role || interviewTypes[setup.interviewType]} · ${persona.displayName}`, panel: setup.panel, selectedInterviewerId: persona.interviewerId })); setPanels(previous => [panel, ...previous]); await api(draftPath, json('PUT', setup)); setNotice('면접관 구성을 저장했습니다.'); })}><Save size={14} />내 설정 저장</button>{panels.length > 0 && <details className="saved-panels"><summary>저장한 설정 관리 ({panels.length})</summary>{panels.map(p => <div key={p.id}><span>{p.name}</span><button aria-label={`${p.name} 설정 삭제`} onClick={() => void perform(async () => { await api(`/panels/${p.id}`, json('DELETE')); setPanels(previous => previous.filter(item => item.id !== p.id)); })}><Trash2 size={13} /></button></div>)}</details>}
          </div>}
          {step === 2 && section === '엄격도' && <PersonaChoice label="엄격도" question="답변을 얼마나 엄격하게 살펴볼까요?" value={persona.attributes.strictness}
            options={[[1,'낮음','경험을 편하게 풀어내요.'],[2,'보통','핵심 근거를 짚어요.'],[3,'높음','답이 길어지면 잠시 끊고 핵심 근거를 물어요.']]} onChoose={strictness => attributes({ strictness })}/>}
          {step === 2 && section === '질문 깊이' && <PersonaChoice label="질문 깊이" question="꼬리 질문은 얼마나 깊게 할까요?" value={persona.attributes.depth}
            options={[[1,'얕게','한 질문씩 넓게 연습해요.'],[2,'보통','중요한 답은 한 번 더 물어요.'],[3,'깊게','한 주제의 선택과 근거를 파고들어요.']]} onChoose={depth => attributes({ depth })}/>}
          {step === 2 && section === '성격' && <PersonaChoice label="성격" question="어떤 말투가 좋으세요?" value={persona.attributes.temperament}
            options={Object.entries(temperaments).map(([key,label])=>[key as Persona['attributes']['temperament'],label])}
            onChoose={temperament => attributes({ temperament })}/>}
          {step === 2 && section === '역할' && <PersonaChoice label="역할" question="어떤 역할의 면접관인가요?" value={persona.attributes.role}
            options={Array.from(new Set([...roles, ...(pitchMode ? [pitchAttributes.role] : []),persona.attributes.role])).filter(Boolean).map(role=>[role,role])} onChoose={role => attributes({ role })}/>}
          {step === 2 && section === '세부 설정' && <div className="editor prep-details">
            <h2 className="full persona-question">면접관 프로필</h2>
            <Field label="호칭"><input id="persona-name" value={persona.displayName} maxLength={80} onChange={e => updatePersona({ displayName: e.target.value })}/></Field>
            <Field label="전문 분야"><input value={persona.attributes.expertise} maxLength={200} placeholder="예: 백엔드 인프라" onChange={e => attributes({ expertise: e.target.value })}/></Field>
            <div className="full"><span className="lbl">평가 초점 · 여러 개 선택</span><div className="chips" role="group" aria-label="평가 초점">{shownFocus.map(focus => <button key={focus} className={`chip ${persona.attributes.focus.includes(focus) ? 'on' : ''}`} aria-pressed={persona.attributes.focus.includes(focus)} onClick={() => attributes({ focus: persona.attributes.focus.includes(focus) ? persona.attributes.focus.length > 1 ? persona.attributes.focus.filter(item => item !== focus) : persona.attributes.focus : [...persona.attributes.focus, focus] })}>{focus}</button>)}</div></div>
          </div>}
          {step === 2 && section === '연습 메모' && <div className="prep-fields"><h2 className="persona-question">구체적으로 연습할 점이 있나요?</h2><StudioPreview persona={persona}/><div className="full"><Field label="이번 면접에서 연습할 점 (선택)"><input value={persona.attributes.practiceGoal || ''} maxLength={300} placeholder="예: 팀 성과에서 내가 맡은 역할을 구체적으로 설명하기" onChange={e => attributes({ practiceGoal:e.target.value })}/></Field></div>
                <div className="full"><Field label="메모로 더 자세히 (선택)"><AutoTextarea className="short" value={persona.attributes.memo} maxLength={1500} placeholder="예: 숫자가 나오면 기준을 꼭 되묻는 사람. 말이 짧고 빠름." onChange={e => attributes({ memo: e.target.value })} /></Field></div>
          </div>}
          {step === 2 && section === '아바타' && <MediaPicker persona={persona} config={capabilities} onChange={patch => {
            updatePersona(patch);
            advanceChoice();
          }}/>}
          {step === 3 && section === '초대 링크' && <><h1 className="a-h1">시작하기 전에 확인할게요</h1><div className="prep-invite"><div className="box full"><h3><Link2 size={16} />회의 초대 링크</h3><Field label="Zoom 또는 Google Meet 초대 링크"><input type="url" value={meetingUrl} maxLength={2048} placeholder="https://meet.google.com/abc-defg-hij" onChange={e => setMeetingUrl(e.target.value)} /></Field><p className="field-help">Zoom 비밀번호가 포함된 전체 링크를 붙여넣으세요. 회의를 먼저 열고 면접관의 입장 요청을 허용해 주세요.</p>{meetingUrl && <p className={platform ? 'link-valid' : 'inline-error'}>{platform ? `${platform === 'zoom' ? 'Zoom' : 'Google Meet'} 초대 링크를 확인했습니다.` : '올바른 HTTPS 회의 링크를 입력해 주세요.'}</p>}</div>
            <div className="full"><label className="consent"><input type="checkbox" disabled={busy} checked={consent} onChange={e => setConsent(e.target.checked)} /><span>이 회의에 AI 면접관이 참여하고, 설정·선택 자료·대화를 Tavus가 처리하는 데 참가자 모두 동의했습니다.<small>초대하면 Tavus 이용 시간이 차감될 수 있어요.</small></span></label>
            <label className="consent"><input type="checkbox" disabled={busy} checked={mediaConsent} onChange={e => setMediaConsent(e.target.checked)} /><span>내 마이크·카메라 분석과 면접 기록의 저장·관리자 열람에 동의합니다.<small>초대 전에 브라우저 권한을 확인해요. 음성 조각은 서버에 보관될 수 있고, 카메라 장면은 이 기기에만 저장해요. 시선 이동 시각과 음성 전사를 함께 분석해 피드백을 만들어요. 관리자는 참가자 이름, 대화 전사, 피드백과 평가 점수를 면접별로 볼 수 있어요. 회의 기록에서 공유를 해제할 수 있어요.</small></span></label>{(!capabilities?.configured || (!persona.faceId && !capabilities.defaultFaceId)) && <div className="connection-note"><ShieldCheck size={16} /><span>{!capabilities?.configured ? '면접관 연결을 확인한 뒤 초대할 수 있어요.' : '면접관 설정에서 아바타를 선택해 주세요.'}</span><button className="mini" onClick={() => !capabilities?.configured ? setConnectionOpen(true) : void go(2, '아바타')}>{!capabilities?.configured ? '연결 확인' : '아바타 선택'}</button></div>}{requestId.current && <button className="mini recover" disabled={busy} onClick={() => void recover()}>이전 참가 요청 결과 확인</button>}</div></div></>}
          {step === 3 && section === '면접 요약' && <div className="box s3-start"><div><h3>오늘의 면접</h3><div className="panel-sum"><div><PersonaAvatar persona={persona} faces={faces} /><span><b>{persona.displayName}</b><br />{persona.attributes.role} · {temperaments[persona.attributes.temperament]}</span></div></div><ul className="rules"><li>{interviewTypes[setup.interviewType]} · {setup.target.role} · {setup.target.durationMin}분 · {setup.language === 'ko' ? '한국어' : 'English'}</li><li>질문할 경험 {setup.items.filter(item => item.priority !== 'exclude').length}개 · 제외한 항목은 전달하지 않습니다.</li><li>회의가 시작되면 면접관의 입장 요청을 허용해 주세요.</li></ul></div><button className="btn ghost sm" onClick={() => void go(2)}>면접관 수정</button></div>}
          {step === 3 && section === '마이크' && <MicCheck />}
          {step === 3 && section === '카메라' && <NonverbalCalibrationBox />}
        </PrepWorkspace>
      </> : view === 'meeting' && current?.state === 'ended' ? <FeedbackReview faces={faces} key={current.id} run={current} busy={busy} api={api} onRefresh={() => void perform(async () => updateRun(await api<MeetingRun>(`/meetings/${current.id}/sync`, json('POST'))))} onHistory={() => setView('history')} onRepeat={() => { setSetup({ ...current.setup, pitchQuestions: undefined, panel: alignStudioPanel(current.setup.interviewType, current.setup.panel, faces) }); setStep(2); setView('prepare'); setSelected(null); setMeetingUrl(''); }} /> : view === 'meeting' && current ? <><div className="room meeting-room"><div className="room-top"><span className={`connection-state ${current.state}`}><span />{stateLabels[current.state]}</span><span className="timer">{current.platform === 'zoom' ? 'Zoom' : 'Google Meet'} · 최대 {current.setup.target.durationMin}분</span><button className="dbtn" disabled={busy} onClick={() => void perform(async () => updateRun(await api<MeetingRun>(`/meetings/${current.id}/sync`, json('POST'))))}><RotateCcw size={14} />상태 확인</button></div><div className="room-main"><div className="iv"><PersonaAvatar className="face" persona={current.setup.panel.find(p => p.interviewerId === current.setup.selectedInterviewerId)!} faces={faces} /><b>{current.setup.panel.find(p => p.interviewerId === current.setup.selectedInterviewerId)!.displayName}</b><span>{current.setup.panel.find(p => p.interviewerId === current.setup.selectedInterviewerId)!.attributes.role}</span></div><div className="room-copy"><h1>{stateLabels[current.state]}</h1><p>{({ preparing: '면접관을 준비하고 있습니다. 다시 초대하기 전에 상태를 확인해 주세요.', requested: '면접관에게 참가 요청을 전달했습니다. 실제 연결이 확인되면 상태가 바뀝니다. 회의에서 입장 요청을 허용해 주세요.', joined: '면접관이 회의에 연결되었습니다. 회의 화면에서 자기소개를 시작해 주세요.', ended: 'AI 면접관의 참여가 종료되었습니다. 같은 설정으로 다시 준비할 수 있어요.', failed: '면접관이 참가하지 못했습니다. 안내를 확인한 뒤 새 면접을 준비할 수 있습니다.', uncertain: '참가 또는 퇴장 요청의 결과를 확인하고 있습니다. 상태 확인으로 기존 요청을 조회해 주세요.' })[current.state]}</p>{current.error && <p className="room-error" role="alert">{friendlyError(current.error)}</p>}<a className="btn" href={current.meetingUrl} target="_blank" rel="noreferrer">회의 열기<ExternalLink size={15} /></a></div></div><div className="me-bar"><span>면접 대화는 Zoom·Google Meet에서 진행됩니다.</span>{activeMeeting(current.state) ? <button className="btn danger sm" disabled={busy} onClick={() => void endMeeting(current)}>{ending ? <LoaderCircle size={13} className="spin" /> : <Square size={13} />}{ending ? '퇴장 처리 중…' : '면접관 퇴장'}</button> : <button className="dbtn" onClick={() => { setSetup({ ...current.setup, pitchQuestions: undefined, panel: alignStudioPanel(current.setup.interviewType, current.setup.panel, faces) }); setStep(2); setView('prepare'); setSelected(null); setMeetingUrl(''); }}>같은 설정으로 다시 준비</button>}</div>{syncNotice && <p className="uncertain-note" role="status">{syncNotice}</p>}{current.state === 'uncertain' && <p className="uncertain-note">요청 결과를 확인하고 있어요. 상태를 다시 확인하거나 면접관 퇴장을 눌러 종료할 수 있습니다.</p>}</div><NonverbalMeetingPanel key={current.id} meetingId={current.id} active={current.state === 'requested' || current.state === 'joined'} devices={media} onCamera={logCamera} onSave={current.captureConsent || autoRun === current.id ? saveVideo : undefined} /><div className="a-body"><InterviewAnalysis key={current.id} run={current} api={api} devices={media} priorConsent={current.captureConsent === 'camera-mic-v1' || autoRun === current.id} /></div></> : <div className="a-body"><div className="history-heading"><div><div className="section-code">YOUR MEETINGS</div><h1 className="a-h1">회의 기록</h1><p className="a-sub">이 브라우저에서 초대한 면접관과 설정을 다시 확인합니다.</p></div><button className="btn ghost sm" disabled={busy} onClick={() => void perform(async () => setRuns(await api<MeetingRun[]>('/meetings')))}><RotateCcw size={14} />새로고침</button></div>{runs.length === 0 ? <div className="empty-box large"><History size={26} /><h2>아직 초대한 면접관이 없어요</h2><p>면접관을 설정하고 나의 회의로 초대해 보세요.</p><button className="btn" onClick={() => setView('prepare')}>면접 준비하기</button></div> : <div className="history-table table-space"><table className="hist reflow-table" role="table" aria-label="회의 기록"><thead><tr><th>날짜</th><th>면접·분야</th><th>면접관</th><th>상태</th><th>기록</th></tr></thead><tbody>{runs.map(run => <tr key={run.id}><td data-label="날짜" className="n">{stamp(run.createdAt)}</td><td data-label="면접·분야">{run.setup.target.role}<small>{interviewTypes[run.setup.interviewType]} · {run.setup.target.durationMin}분</small></td><td data-label="면접관">{run.setup.panel.find(p => p.interviewerId === run.setup.selectedInterviewerId)?.displayName}</td><td data-label="상태"><span className={`tag ${run.state === 'joined' ? 'done' : ''}`}>{stateLabels[run.state]}</span></td><td data-label="기록"><div className="row-actions"><button className="mini" onClick={() => { setSelected(run.id); setView('meeting'); }}>{run.state === 'ended' ? '피드백 보기' : '열기'}</button><button className="mini" disabled={busy} onClick={() => setArchiveSharing(run)}>{run.archiveConsent ? '관리자 공유 해제' : '관리자에게 공유'}</button><button className="icon-btn" aria-label={`${run.setup.target.role} 회의 기록 삭제`} disabled={busy || activeMeeting(run.state)} onClick={() => void perform(async () => { if (!window.confirm('이 공간에 저장된 회의 기록을 삭제할까요?')) return; await api(`/meetings/${run.id}`, json('DELETE')); setRuns(previous => previous.filter(item => item.id !== run.id)); })}><Trash2 size={14} /></button></div></td></tr>)}</tbody></table></div>}</div>}
    </main><footer className="product-footer"><span>Persona Interview</span><span className="service-indicator"><i />{capabilities?.configured ? capabilities.error ? '면접관 연결 확인 필요' : '면접관 연결 준비 완료' : '면접관 연결 확인 필요'}</span></footer>

    {pasteOpen && <div className="modal-backdrop" onClick={() => setPasteOpen(false)}><section className="dialog" role="dialog" aria-modal="true" aria-labelledby="paste-title" onClick={e => e.stopPropagation()}><div className="dialog-title"><h2 id="paste-title">텍스트 붙여넣기</h2><button className="icon-btn" aria-label="텍스트 입력 닫기" onClick={() => setPasteOpen(false)}><X size={19} /></button></div><Field label="자료 이름"><input value={pasteTitle} maxLength={100} onChange={e => setPasteTitle(e.target.value)} /></Field><Field label="자료 내용"><AutoTextarea value={pasteText} maxLength={100000} placeholder="자기소개서, 연구 경험이나 참고할 내용을 붙여넣으세요." onChange={e => setPasteText(e.target.value)} /></Field><button className="btn" disabled={busy || !pasteText.trim() || !pasteTitle.trim()} onClick={() => { setPasteOpen(false); void upload([new File([pasteText], `${pasteTitle.replace(/[/\\]/g, '-')}.txt`, { type: 'text/plain' })]); setPasteText(''); }}>자료에 추가하기</button></section></div>}
  </div>;
}
