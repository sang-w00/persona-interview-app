import { AdminInterviews } from './AdminInterviews';
import { AdminActivity } from './AdminActivity';
import { AutoTextarea } from './AutoTextarea';
import { StudioAdmin } from './StudioAdmin';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { LoaderCircle, Lock, LockOpen, RotateCcw, Save } from 'lucide-react';
import { NOTE_THRESHOLD_INFO, type AudioNotesSource, type NoteThresholds, type PromptSettings, type PromptSettingsInput, type SttProvider } from '../shared/analysis';
import type { AnalysisApi } from './interview-capture';

interface Env { judgeModel: string; judgeHost: string; judgeConfigured: boolean; omniModel: string; omniHost: string; omniConfigured: boolean; sttWorkerModel: string; sttHost: string; sttConfigured: boolean }
interface Payload { settings: PromptSettings; defaults: PromptSettingsInput; admin: { required: boolean; allowed: boolean }; env: Env }
const KEY_STORAGE = 'persona-interview-admin-key';
const JUDGE_MODELS = ['qwen4-max', 'qwen4-max-preview', 'qwen3.8-max', 'qwen3.8-flash', 'qwen3.7-max', 'deepseek-v4.1-flash', 'kimi-k3.1-pro', 'gpt-4.1-mini', 'gpt-4.1'];
const ASR_MODELS = ['qwen-audio-3.0-asr-flash', 'qwen3-asr-flash'];
const OMNI_MODELS = ['qwen3.8-omni-flash', 'qwen3.5-omni-flash', 'qwen3.5-omni-plus', 'qwen3-omni-flash'];
const STT_LABELS: Record<SttProvider, string> = { worker: '로컬 워커 (faster-whisper)', qwen_asr: 'Qwen ASR 클라우드', omni: 'Omni 오디오 LLM 클라우드' };
const SOURCE_LABELS: Record<AudioNotesSource, string> = { rules: '규칙 측정 메모만', omni: 'Omni 메모만', both: '둘 다' };
const pick = (s: PromptSettingsInput): PromptSettingsInput => ({ judgeInstructions: s.judgeInstructions, refineEnabled: s.refineEnabled, refineInstructions: s.refineInstructions, judgeModel: s.judgeModel, includeVideoNotes: s.includeVideoNotes, noteThresholds: { ...s.noteThresholds }, sttProvider: s.sttProvider, sttCloudModel: s.sttCloudModel, sttPrompt: s.sttPrompt, audioNotesSource: s.audioNotesSource, omniModel: s.omniModel, omniNotesPrompt: s.omniNotesPrompt, omniMaxAnswerSeconds: s.omniMaxAnswerSeconds, keepAnswerAudio: s.keepAnswerAudio,
  judgeContextBasics: s.judgeContextBasics, judgeContextPosting: s.judgeContextPosting, judgeContextItems: s.judgeContextItems, judgeContextDocuments: s.judgeContextDocuments, judgeContextMaxChars: s.judgeContextMaxChars });
const stamp = (ms: number) => ms ? new Date(ms).toLocaleString('ko') : '저장 전 (코드 기본값)';
const storedKey = () => { try { return sessionStorage.getItem(KEY_STORAGE) || ''; } catch { return ''; } };
const isForbidden = (problem: unknown) => !!problem && typeof problem === 'object' && 'status' in problem && (problem as { status: number }).status === 403;

function Radio<T extends string>({ name, value, options, onChange }: { name: string; value: T; options: [T, ReactNode][]; onChange: (value: T) => void }) {
  return <div className="admin-radio" role="radiogroup" aria-label={name}>{options.map(([key, label]) => <label key={key}><input type="radio" name={name} value={key} checked={value === key} onChange={() => onChange(key)} /><span>{label}</span></label>)}</div>;
}
function Models({ id, names }: { id: string; names: string[] }) { return <datalist id={id}>{names.map(name => <option key={name} value={name} />)}</datalist>; }

/**
 * The admin key unlocks transcription settings, delivery observations, thresholds,
 * and model prompts for judging and refinement.
 */
export function AdminSettings({ api, onStudioSaved }: { api: AnalysisApi; onStudioSaved: () => void }) {
  const [key, setKey] = useState(storedKey), [password, setPassword] = useState(''), [gateError, setGateError] = useState(''), [checking, setChecking] = useState(() => !!storedKey());
  const [data, setData] = useState<Payload | null>(null), [form, setForm] = useState<PromptSettingsInput | null>(null);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const load = useCallback(async (candidate: string, keepForm = false) => {
    if (!candidate) { setData(null); setChecking(false); return; }
    setChecking(true);
    try {
      const payload = await api<Payload>('/admin/prompts', { headers: { 'x-admin-key': candidate } });
      if (!mounted.current) return;
      setKey(candidate); setData(payload); setForm(previous => (keepForm && previous ? previous : pick(payload.settings))); setError(''); setGateError('');
      try { sessionStorage.setItem(KEY_STORAGE, candidate); } catch { /* the current tab still works */ }
    } catch (problem) {
      if (!mounted.current) return;
      if (isForbidden(problem)) { setKey(''); setData(null); setForm(null); setGateError('비밀번호가 맞지 않습니다.'); try { sessionStorage.removeItem(KEY_STORAGE); } catch { /* nothing stored */ } }
      else setError((problem as Error).message);
    } finally { if (mounted.current) setChecking(false); }
  }, [api]);
  useEffect(() => { const saved = storedKey(); if (saved) void load(saved); }, [load]);
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(''), 5000); return () => clearTimeout(timer); }, [notice]);
  function unlock(event: FormEvent) { event.preventDefault(); setGateError(''); void load(password.trim()); setPassword(''); }
  function lock() { setKey(''); setData(null); setForm(null); setPassword(''); try { sessionStorage.removeItem(KEY_STORAGE); } catch { /* nothing stored */ } }
  const dirty = !!data && !!form && JSON.stringify(form) !== JSON.stringify(pick(data.settings));
  const update = (patch: Partial<PromptSettingsInput>) => setForm(previous => (previous ? { ...previous, ...patch } : previous));
  const threshold = (name: keyof NoteThresholds, value: string) => setForm(previous => previous ? { ...previous, noteThresholds: { ...previous.noteThresholds, [name]: Number.isFinite(Number(value)) ? Number(value) : 0 } } : previous);
  async function call(path: string, body: string, done: string) {
    setBusy(true); setError('');
    try { const payload = await api<Payload>(path, { method: path.endsWith('/reset') ? 'POST' : 'PUT', headers: { 'x-admin-key': key }, body }); setData(payload); setForm(pick(payload.settings)); setNotice(done.replace('{v}', payload.settings.version)); }
    catch (problem) { if (isForbidden(problem)) lock(); else setError((problem as Error).message); }
    finally { setBusy(false); }
  }
  const save = () => form && call('/admin/prompts', JSON.stringify(form), '저장했습니다 · 버전 {v}');
  const reset = () => window.confirm('저장된 설정을 모두 코드 기본값으로 되돌릴까요?') && call('/admin/prompts/reset', '{}', '기본값으로 되돌렸습니다.');
  if (!data || !form) {
    return <div className="a-body admin-settings" aria-label="관리자 설정">
      <div className="section-code">ADMIN · PIPELINE SETTINGS</div><h1 className="a-h1">관리자 설정</h1>
      <p className="a-sub">참가자별 면접 기록과 페르소나 설정을 확인하려면 로그인하세요.</p>
      <form className="box admin-gate" onSubmit={unlock}>
        <h3><Lock size={16} />관리자 비밀번호</h3>
        <div className="admin-row"><input className="admin-key" type="password" autoComplete="current-password" aria-label="관리자 비밀번호" placeholder="비밀번호" value={password} disabled={checking} autoFocus onChange={event => setPassword(event.target.value)} /><button className="btn sm" type="submit" disabled={checking || !password.trim()}>{checking ? <LoaderCircle className="spin" size={14} /> : <LockOpen size={14} />}들어가기</button></div>
        {gateError && <p className="inline-error" role="alert">{gateError}</p>}
        {error && <p className="inline-error" role="alert">{error}</p>}
        <p className="admin-hint">관리자만 아바타, 목소리, 분석 설정을 변경할 수 있어요.</p>
      </form>
    </div>;
  }
  const { env, defaults } = data, cloudOk = env.omniConfigured, omniOn = form.audioNotesSource !== 'rules';
  const cloudHint = cloudOk ? `클라우드 오디오 엔드포인트 ${env.omniHost} (키 OMNI_API_KEY, 없으면 JUDGE_API_KEY)` : '클라우드 오디오 키가 없습니다 (.env.local에 OMNI_API_KEY 또는 JUDGE_API_KEY)';
  return <div className="a-body admin-settings" aria-label="관리자 설정">
    <h1 className="a-h1">면접 기록과 설정</h1>
    <p className="a-sub">공유된 면접의 대화와 평가를 확인하고 면접관과 분석 방식을 관리합니다.</p>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {notice && <p className="analysis-notice" role="status">{notice}</p>}
    <AdminInterviews api={api} adminKey={key}/>
    <details className="archive-operations"><summary>전체 세션 운영 로그</summary><AdminActivity api={api} adminKey={key}/></details>
    <StudioAdmin api={api} adminKey={key} onSaved={onStudioSaved}/>
    <p className="analysis-hint">지금 설정: 전사 {STT_LABELS[form.sttProvider]} → 음성 메모 {SOURCE_LABELS[form.audioNotesSource]} · 영상 메모 {form.includeVideoNotes ? '포함' : '제외'} → 평가 {form.judgeModel || env.judgeModel}{form.refineEnabled ? ' + 다듬기' : ''} · 마지막 저장 {stamp(data.settings.updatedAt)} · 버전 {data.settings.version}</p>

    <section className="box"><h3>1. 전사 (STT) <span className="tag">입력</span></h3>
      <Radio name="전사 백엔드" value={form.sttProvider} onChange={sttProvider => update({ sttProvider })} options={[
        ['worker', <><b>{STT_LABELS.worker}</b><small>{env.sttConfigured ? `${env.sttWorkerModel} · ${env.sttHost}` : 'STT_API_KEY 미설정'} · 4090 상주 워커, 비언어 음향 측정도 여기서</small></>],
        ['qwen_asr', <><b>{STT_LABELS.qwen_asr}</b><small>{cloudOk ? `${env.omniHost} · 1초 = 25토큰` : '클라우드 키 없음'} · 감정 태그(annotation)는 참고로만 기록</small></>],
        ['omni', <><b>{STT_LABELS.omni}</b><small>{cloudOk ? `${env.omniHost} · 전사 지시문을 아래에서 편집` : '클라우드 키 없음'} · 4초 구간마다 호출</small></>],
      ]} />
      {form.sttProvider !== 'worker' && <div className="admin-row"><label className="fld">모델<input list={form.sttProvider === 'qwen_asr' ? 'asr-models' : 'omni-stt-models'} aria-label="전사 모델" value={form.sttCloudModel} maxLength={80} placeholder={form.sttProvider === 'qwen_asr' ? ASR_MODELS[0] : env.omniModel} onChange={event => update({ sttCloudModel: event.target.value })} /></label><Models id="asr-models" names={ASR_MODELS} /><Models id="omni-stt-models" names={OMNI_MODELS} /><small>비우면 기본 모델. {cloudHint}</small></div>}
      {form.sttProvider === 'omni' && <><AutoTextarea className="prompt short" aria-label="Omni 전사 지시문" value={form.sttPrompt} maxLength={4000} onChange={event => update({ sttPrompt: event.target.value })} /><div className="admin-row"><small>{form.sttPrompt.length.toLocaleString()} / 4,000자</small><button className="btn ghost sm" disabled={form.sttPrompt === defaults.sttPrompt} onClick={() => update({ sttPrompt: defaults.sttPrompt })}><RotateCcw size={12} />기본값</button></div></>}
      <p className="admin-hint">전사 백엔드는 새로 수집하는 음성부터 적용됩니다. 음향 측정(쉼·음높이·떨림)은 백엔드와 관계없이 로컬 워커가 켜져 있을 때 붙습니다.</p>
    </section>

    <section className="box"><h3>2. 음성 비언어 메모 <span className="tag">audio notes</span></h3>
      <Radio name="음성 메모 출처" value={form.audioNotesSource} onChange={audioNotesSource => update({ audioNotesSource })} options={[
        ['rules', <><b>{SOURCE_LABELS.rules}</b><small>워커 측정값에서 고정 규칙이 쓴 메모 (근거 숫자 포함)</small></>],
        ['omni', <><b>{SOURCE_LABELS.omni}</b><small>Omni 오디오 LLM이 답변 오디오를 듣고 쓴 메모만 평가에 전달 (규칙 메모 제외)</small></>],
        ['both', <><b>{SOURCE_LABELS.both}</b><small>규칙 메모와 Omni 메모를 모두 전달 (비교용)</small></>],
      ]} />
      <label className="analysis-option"><input type="checkbox" checked={form.keepAnswerAudio || omniOn} disabled={omniOn} onChange={event => update({ keepAnswerAudio: event.target.checked })} /><span>답변 오디오(내 마이크 구간 WAV)를 서버에 보관{omniOn ? ' (Omni 메모를 쓰려면 필요하여 자동으로 켜짐)' : ''}. 회의 기록을 지우면 같이 삭제됩니다. 전사·평가 화면의 "음성 LLM 메모 생성" 버튼도 이 오디오를 씁니다.</span></label>
      <div className="admin-row"><label className="fld">Omni 모델<input list="omni-models" aria-label="Omni 메모 모델" value={form.omniModel} maxLength={80} placeholder={env.omniModel} onChange={event => update({ omniModel: event.target.value })} /></label><Models id="omni-models" names={OMNI_MODELS} /><label className="fld">답변당 최대 길이(초)<input type="number" min={10} max={120} aria-label="답변당 최대 길이" value={form.omniMaxAnswerSeconds} onChange={event => update({ omniMaxAnswerSeconds: Math.max(10, Math.min(120, Math.round(Number(event.target.value) || 90))) })} /></label><small>{cloudHint}. 답변마다 1회 호출, 오디오 1초 ≈ 25토큰.</small></div>
      <AutoTextarea className="prompt short" aria-label="Omni 메모 지시문" value={form.omniNotesPrompt} maxLength={12000} onChange={event => update({ omniNotesPrompt: event.target.value })} />
      <div className="admin-row"><small>{form.omniNotesPrompt.length.toLocaleString()} / 12,000자 · 출력은 {'{"notes":[{"t","text","severity"}]}'} JSON이어야 메모로 변환됩니다.</small><button className="btn ghost sm" disabled={form.omniNotesPrompt === defaults.omniNotesPrompt} onClick={() => update({ omniNotesPrompt: defaults.omniNotesPrompt })}><RotateCcw size={12} />기본값</button></div>
    </section>

    <section className="box"><h3>3. 영상 비언어 메모 <span className="tag">video notes</span></h3>
      <label className="analysis-option"><input type="checkbox" checked={form.includeVideoNotes} onChange={event => update({ includeVideoNotes: event.target.checked })} /><span>기기에서 올라온 비언어(영상) 감지 기록(시선·얼굴·손·자세 규칙 이벤트)을 관찰 메모와 평가 입력에 포함</span></label>
      <p className="admin-hint">영상 분석 자체는 팀원 모듈이 기기 안에서 규칙으로 처리합니다. 이벤트 최소 지속 시간은 아래 임계값 표의 "영상 메모 최소 지속"으로 조정합니다.</p>
    </section>

    <section className="box table-space"><h3>4. 관찰 메모 임계값 <span className="tag">rules</span></h3>
      <p className="admin-hint">규칙 메모는 모델이 아니라 고정 규칙이 숫자에서 씁니다. 값을 바꾸면 전사·평가 화면의 메모가 즉시 다시 계산되고, 평가는 다시 실행해야 반영됩니다.</p>
      <table className="thresholds reflow-table" role="table" aria-label="관찰 메모 임계값"><thead><tr><th>항목</th><th>값</th><th>설명</th></tr></thead><tbody>
        {(Object.keys(NOTE_THRESHOLD_INFO) as (keyof NoteThresholds)[]).map(name => <tr key={name}><td data-label="항목"><b>{NOTE_THRESHOLD_INFO[name].label}</b><small>{name}</small></td><td data-label="값" className={form.noteThresholds[name] !== defaults.noteThresholds[name] ? 'changed' : ''}><input type="number" step="any" aria-label={NOTE_THRESHOLD_INFO[name].label} value={form.noteThresholds[name]} onChange={event => threshold(name, event.target.value)} /> <small>{NOTE_THRESHOLD_INFO[name].unit}{form.noteThresholds[name] !== defaults.noteThresholds[name] ? ` · 기본 ${defaults.noteThresholds[name]}` : ''}</small></td><td data-label="설명"><small>{NOTE_THRESHOLD_INFO[name].hint}</small></td></tr>)}
      </tbody></table>
      <div className="admin-row"><button className="btn ghost sm" disabled={JSON.stringify(form.noteThresholds) === JSON.stringify(defaults.noteThresholds)} onClick={() => update({ noteThresholds: { ...defaults.noteThresholds } })}><RotateCcw size={12} />임계값 기본값으로</button></div>
    </section>

    <section className="box"><h3>5. 최종 평가 LLM <span className="tag">judge</span></h3>
      <div className="admin-row"><label className="fld">모델<input list="judge-models" aria-label="평가 모델" value={form.judgeModel} maxLength={80} placeholder={env.judgeModel} onChange={event => update({ judgeModel: event.target.value })} /></label><Models id="judge-models" names={JUDGE_MODELS} /><small>비우면 서버의 JUDGE_MODEL({env.judgeModel}) · {env.judgeConfigured ? `엔드포인트 ${env.judgeHost}` : '키 미설정 (.env.local의 JUDGE_API_KEY)'} · json_schema를 거부하는 모델은 json_object로 자동 재시도</small></div>
      <div className="admin-context"><b>평가에 첨부할 준비 자료 <small>(면접 설정과 업로드 자료를 평가 입력의 context로 전달)</small></b>
        <label className="analysis-option"><input type="checkbox" checked={form.judgeContextBasics} onChange={event => update({ judgeContextBasics: event.target.checked })} /><span>기본 정보: 참가자 이름, 면접 유형, 지원 기관·직무, 길이, 언어</span></label>
        <label className="analysis-option"><input type="checkbox" checked={form.judgeContextPosting} onChange={event => update({ judgeContextPosting: event.target.checked })} /><span>채용공고·모집요강 본문</span></label>
        <label className="analysis-option"><input type="checkbox" checked={form.judgeContextItems} onChange={event => update({ judgeContextItems: event.target.checked })} /><span>면접관이 파고들 경험 목록 (제목·요약·인용·확인할 점, 제외 항목 빼고)</span></label>
        <label className="analysis-option"><input type="checkbox" checked={form.judgeContextDocuments} onChange={event => update({ judgeContextDocuments: event.target.checked })} /><span>업로드 문서 본문 발췌 (자기소개서·이력서·포트폴리오, 아래 글자 수까지)</span></label>
        <div className="admin-row"><label className="fld">문서 발췌 최대 글자 수<input type="number" min={1000} max={60000} step={1000} aria-label="문서 발췌 최대 글자 수" value={form.judgeContextMaxChars} disabled={!form.judgeContextDocuments} onChange={event => update({ judgeContextMaxChars: Math.max(1000, Math.min(60000, Math.round(Number(event.target.value) || 12000))) })} /></label><small>한국어 1자 ≈ 1~1.5토큰. 12,000자면 약 15k 토큰이 평가 입력에 더해집니다. 전달된 내용은 보고서의 입력 기록에 남습니다.</small></div>
      </div>
      <p className="admin-hint">전사 세그먼트·관찰 메모·답변별 측정값 JSON이 user 메시지로 들어가고, 출력은 고정 JSON 스키마로 강제됩니다. 인용(quote)은 전사 원문과 글자 단위로 일치해야 하고, priorities의 근거는 관찰 메모를 그대로 인용해야 검증을 통과합니다. 이 규칙을 지우면 출력이 검증에서 떨어져 점수가 표시되지 않습니다.</p>
      <AutoTextarea className="prompt" aria-label="평가 시스템 프롬프트" value={form.judgeInstructions} maxLength={24000} onChange={event => update({ judgeInstructions: event.target.value })} />
      <div className="admin-row"><small>{form.judgeInstructions.length.toLocaleString()} / 24,000자</small><button className="btn ghost sm" disabled={form.judgeInstructions === defaults.judgeInstructions} onClick={() => update({ judgeInstructions: defaults.judgeInstructions })}><RotateCcw size={12} />코드 기본값으로</button></div>
      <label className="analysis-option"><input type="checkbox" checked={form.refineEnabled} onChange={event => update({ refineEnabled: event.target.checked })} /><span><b>다듬기 2차 패스</b> · 1차 평가가 검증을 통과한 뒤, 같은 입력과 1차 결과(draft)를 주고 문장을 다시 쓰게 합니다. 결과는 같은 스키마·같은 검증을 다시 거치고, 실패하면 1차 결과를 그대로 씁니다. 평가 1회당 LLM 호출이 2회가 됩니다.</span></label>
      <AutoTextarea className="prompt short" aria-label="다듬기 프롬프트" value={form.refineInstructions} disabled={!form.refineEnabled} maxLength={24000} onChange={event => update({ refineInstructions: event.target.value })} />
      <div className="admin-row"><small>{form.refineInstructions.length.toLocaleString()} / 24,000자</small><button className="btn ghost sm" disabled={form.refineInstructions === defaults.refineInstructions} onClick={() => update({ refineInstructions: defaults.refineInstructions })}><RotateCcw size={12} />코드 기본값으로</button></div>
    </section>

    <footer className="admin-foot">
      <button className="btn" disabled={busy || !dirty} onClick={() => void save()}>{busy ? <LoaderCircle className="spin" size={14} /> : <Save size={14} />}저장</button>
      <button className="btn ghost sm" disabled={busy} onClick={() => void load(key)}><RotateCcw size={13} />다시 불러오기</button>
      <button className="btn ghost sm" disabled={busy} onClick={() => void reset()}>모두 기본값으로</button>
      <button className="btn ghost sm" disabled={busy} onClick={lock}><Lock size={13} />잠그기</button>
      <span className={`status ${dirty ? 'dirty' : ''}`}>{dirty ? '저장하지 않은 변경이 있습니다.' : '저장된 설정과 같습니다.'}</span>
    </footer>
  </div>;
}
