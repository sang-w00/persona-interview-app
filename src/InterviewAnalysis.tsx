import { FinalParagraph } from './FinalParagraph';
import { ReportWorkspace } from './ReportWorkspace';
import type { InviteDevices } from './invite-devices';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, Square, RotateCcw, LoaderCircle, Sparkles, Camera, AudioLines } from 'lucide-react';
import type { MeetingRun } from '../shared/contracts';
import { type AnalysisSnapshot, type AnalysisSegment, type CaptureMode, type JudgeOutput, type NonverbalRecord, type OmniNoteSet } from '../shared/analysis';
import type { NonverbalSession } from '../nonverbal/src/session/summary';
import { idbAvailable, listSessions } from '../nonverbal/src/storage/idb';
import { InterviewCapture, type AnalysisApi } from './interview-capture';
import { VideoPreview } from './VideoPreview';

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}초`;
const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
function position(segment: AnalysisSegment) {
  if (segment.startMs === null) return 'Tavus 기록 · 정밀 시간 없음';
  const time = Math.floor(segment.startMs / 1000);
  return `${Math.floor(time / 60)}:${String(time % 60).padStart(2, '0')} · ${segment.source === 'tavus' ? 'Tavus 전사' : '수집 구간'}`;
}
function Rubric({ value, label }: { value: JudgeOutput['questions'][number]['relevance']; label: string }) {
  return <section className="analysis-rubric"><div><b>{label}</b><span className="tag">{value.status === 'assessed' ? `${value.score} / 5` : '근거 부족 · 평가 보류'}</span></div><p>{value.reason}</p>{value.evidence.map((e, i) => <blockquote key={i}><q>{e.quote}</q><small>발화 근거 · {e.segmentId.slice(-18)}</small></blockquote>)}</section>;
}
/** autoStart: the invitation consent in this session already covered microphone capture, so recording starts as soon as the meeting is requested. */
export function InterviewAnalysis({ run, api, devices, priorConsent = false }: { run: MeetingRun; api: AnalysisApi; devices?: InviteDevices; priorConsent?: boolean }) {
  const [snapshot, setSnapshot] = useState<AnalysisSnapshot | null>(null), [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [consent, setConsent] = useState(priorConsent), [activity, setActivity] = useState<'idle' | 'starting' | 'recording' | 'stopping'>('idle');
  const [judging, setJudging] = useState(false), [selected, setSelected] = useState(0), [failed, setFailed] = useState(0), [tabAudio, setTabAudio] = useState(false);
  const [nonverbalBusy, setNonverbalBusy] = useState(false), [nonverbalNote, setNonverbalNote] = useState(''), [omniBusy, setOmniBusy] = useState(false);
  const mounted = useRef(true), loading = useRef(false), capture = useRef<InterviewCapture | null>(null), autoStarted = useRef(false), consentRef = useRef(consent);
  consentRef.current = consent;
  const base = `/meetings/${run.id}/analysis`;
  const refresh = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    try { const data = await api<AnalysisSnapshot>(base); if (mounted.current) { setSnapshot(data); setLoadError(''); } }
    catch (problem) { if (mounted.current) setLoadError((problem as Error).message); }
    finally { loading.current = false; }
  }, [api, base]);
  useEffect(() => {
    mounted.current = true; void refresh();
    const timer = setInterval(() => void refresh(), 3000);
    const stopCapture = () => { void capture.current?.stop(); };
    window.addEventListener('pagehide', stopCapture);
    return () => { mounted.current = false; window.removeEventListener('pagehide', stopCapture); clearInterval(timer); stopCapture(); };
  }, [refresh]);
  async function start(mode: CaptureMode = tabAudio ? 'microphone_and_tab' : 'microphone', mic?: MediaStream, context?: AudioContext) {
    setError(''); setActivity('starting');
    const current = new InterviewCapture(run.id, api, () => {
      if (mounted.current) { setFailed(current.failedCount); if (current.isFinished) setActivity('idle'); void refresh(); }
    }, message => { if (mounted.current) setError(message); }, mode);
    capture.current = current;
    try { await current.start(mic, context); if (mounted.current) setActivity('recording'); }
    catch (problem) { if (mounted.current) { setError((problem as Error).message); setActivity('idle'); } }
  }
  async function stop() {
    setActivity('stopping'); await capture.current?.stop();
    if (mounted.current) { setActivity('idle'); setFailed(capture.current?.failedCount || 0); await refresh(); }
  }
  /** Uploads the on-device nonverbal module's session JSON (events only, no images); the server converts times to the meeting axis. */
  const uploadNonverbal = useCallback(async (sessions: NonverbalSession[]) => {
    if (!sessions.length) return;
    setNonverbalBusy(true); setError('');
    let uploaded = 0, events = 0;
    try {
      for (const session of sessions) { const record = await api<NonverbalRecord>(`${base}/nonverbal`, { method: 'POST', body: JSON.stringify(session) }); uploaded++; events += record.events.length; }
      if (mounted.current) setNonverbalNote(`비언어 감지 기록 ${uploaded}건(이벤트 ${events}개)을 이 회의에 반영했습니다.`);
    } catch (problem) { if (mounted.current) setError((problem as Error).message); }
    finally { if (mounted.current) { setNonverbalBusy(false); await refresh(); } }
  }, [api, base, refresh]);
  useEffect(() => {
    // The nonverbal panel (teammate module) broadcasts a finished session; include it only when the analysis consent is checked.
    const handler = (event: Event) => { const session = (event as CustomEvent<NonverbalSession>).detail; if (session?.meetingId === run.id && consentRef.current) void uploadNonverbal([session]); };
    window.addEventListener('persona:nonverbal-session', handler);
    return () => window.removeEventListener('persona:nonverbal-session', handler);
  }, [run.id, uploadNonverbal]);
  async function includeStoredNonverbal() {
    if (!idbAvailable()) { setError('이 브라우저에서는 기기 저장소(IndexedDB)를 쓸 수 없습니다.'); return; }
    try {
      const known = new Set(snapshot?.nonverbal?.map(r => r.sessionId) || []);
      const sessions = (await listSessions(run.id)).filter(s => !known.has(s.sessionId) && s.status !== 'running');
      if (!sessions.length) { setNonverbalNote(known.size ? '이 기기의 비언어 기록은 이미 모두 반영되어 있습니다.' : '이 기기에 저장된 비언어 감지 기록이 없습니다. 회의 화면의 비언어 분석을 종료·저장한 뒤 다시 눌러 주세요.'); return; }
      await uploadNonverbal(sessions);
    } catch (problem) { setError((problem as Error).message); }
  }
  /** Asks the omni audio LLM for delivery notes on the stored answer audio (force = regenerate even if cached). */
  async function omniNotes(force = false) {
    setOmniBusy(true); setError('');
    try { const result = await api<OmniNoteSet>(`${base}/omni-notes`, { method: 'POST', body: JSON.stringify({ consent: true, force }) }); if (mounted.current && result.errors.length) setError(`음성 LLM 메모 일부 실패: ${result.errors.join(' / ')}`); }
    catch (problem) { if (mounted.current) setError((problem as Error).message); }
    finally { if (mounted.current) { setOmniBusy(false); await refresh(); } }
  }
  async function judge() {
    if (!snapshot) return;
    setJudging(true); setError('');
    try { await api(`${base}/judge`, { method: 'POST', body: JSON.stringify({ consent: true, snapshotHash: snapshot.snapshotHash, background: true }) }); }
    catch (problem) { if (mounted.current) setError((problem as Error).message); }
    finally { if (mounted.current) { setJudging(false); await refresh(); } }
  }
  const segments = snapshot?.segments || [];
  const report = snapshot?.report, evaluated = report?.status === 'completed' && !snapshot?.reportStale ? report.output : undefined;
  const exchanges = evaluated?.questions || [], item = exchanges[selected] || exchanges[0];
  const byId = new Map(segments.map(s => [s.id, s]));
  const text = (ids: string[]) => ids.map(id => byId.get(id)?.text || '').join(' ');
  const criterion = evaluated?.questions[selected] || (selected >= exchanges.length ? evaluated?.questions[0] : undefined);
  const audio = snapshot?.audioNotes.find(note => note.source === 'microphone');
  const answerAudio = snapshot?.chunks.filter(c => c.status === 'completed' && item?.answerIds.includes(c.id)) || [];
  const openCaptures = snapshot?.captures.filter(c => !c.stoppedAt) || [];
  const collecting = activity !== 'idle';
  useEffect(() => {
    if (!devices || !consent || autoStarted.current) return;
    const timer = window.setTimeout(() => {
      const mic = devices.take('audio');
      if (!mic) return;
      autoStarted.current = true;
      void start('microphone', mic, devices.takeContext());
    }, 0);
    return () => clearTimeout(timer);
  }, [devices, consent]);
  const running = judging || (report?.status === 'running' && Date.now() - report.startedAt < 590000);
  const pendingAudio = !!snapshot?.chunks.some(c => c.status === 'processing' && Date.now() - c.createdAt < 45000);
  const blocked = !snapshot ? '면접 기록을 불러오는 중이에요.' : !snapshot.configured.judge ? '평가 모델 연결을 확인해 주세요.' :
    openCaptures.length ? '이전 수집을 닫으면 평가할 수 있어요.' : pendingAudio ? '마지막 음성 구간을 전사하고 있어요.' :
    !segments.some(s => s.role === 'candidate') ? '평가할 지원자 답변 전사를 기다리고 있어요.' : '';
  const judgeButton = <button className="btn" disabled={!consent || collecting || running || !!blocked} onClick={() => void judge()}>
    {running ? <LoaderCircle className="spin" size={16}/> : <Sparkles size={16}/>}
    {running ? 'AI가 질문을 구분하고 평가 중이에요…' : report?.status === 'failed' ? 'AI 평가 다시 실행' : 'AI 평가 시작'}</button>;
  const consentField = <label className="consent analysis-consent"><input type="checkbox" checked={consent} disabled={collecting || judging} onChange={e => setConsent(e.target.checked)} /><span>참가자 동의를 받았으며, 내 마이크 음성(선택 시 회의 탭 음성)을 전사 API로 보내고 전사·측정값을 평가 API에서 처리하는 데 동의합니다.<small>분석 설정에 따라 답변 음성 조각을 보관할 수 있습니다. 전사·측정값·평가는 회의 기록과 함께 저장됩니다. 비언어 분석을 반영하면 기기에서 감지한 이벤트의 시각·종류·지속 시간만 올라가고, 영상·이미지는 올라가지 않습니다.</small></span></label>;
  const controls = <details className="analysis-controls" open={run.state !== 'ended'}><summary>기록 관리</summary>
    {run.state !== 'ended' && consentField}
    <div className="analysis-heading"><div><h2>대화 기록과 질문별 피드백</h2><p>마이크 전사와 카메라 관찰 기록을 확인할 수 있어요.</p></div><span className="tag">{activity === 'recording' ? '음성 수집 중' : activity === 'stopping' ? '남은 전사 저장 중' : '음성 수집 대기'}</span></div>
    {run.state !== 'ended' && <label className="analysis-option"><input type="checkbox" checked={tabAudio} disabled={collecting} onChange={e => setTabAudio(e.target.checked)} /><span>회의 탭 오디오도 함께 수집 (Zoom을 브라우저 탭으로 열었을 때만; 기본은 마이크만)</span></label>}
    <div className="analysis-actions">{['requested', 'joined'].includes(run.state) && <button className="btn sm" disabled={activity === 'starting' || activity === 'stopping' || (!collecting && (!consent || !snapshot?.configured.stt || !!openCaptures.length || !!failed))} onClick={() => collecting ? void stop() : void start()}>{activity === 'starting' || activity === 'stopping' ? <LoaderCircle size={14} className="spin" /> : collecting ? <Square size={13} /> : <Mic size={14} />}{collecting ? activity === 'recording' ? '전사 중지·저장' : '처리 중…' : tabAudio ? '회의 탭 선택·전사 시작' : '마이크 전사 시작'}</button>}
      <button className="btn ghost sm" onClick={() => void refresh()}><RotateCcw size={13} />기록 새로고침</button>
      <button className="btn ghost sm" disabled={!consent || nonverbalBusy} onClick={() => void includeStoredNonverbal()}>{nonverbalBusy ? <LoaderCircle className="spin" size={13} /> : <Camera size={13} />}비언어 기록 반영{snapshot?.video?.sessions ? ` (${snapshot.video.sessions})` : ''}</button>
      {!!snapshot?.audioStored && <button className="btn ghost sm" disabled={!consent || collecting || judging || omniBusy || !snapshot.configured?.omni || !!openCaptures.length} onClick={() => void omniNotes(!!snapshot.omniNotes)}>{omniBusy ? <LoaderCircle className="spin" size={13} /> : <AudioLines size={13} />}{snapshot.omniNotes ? '음성 LLM 메모 다시 생성' : '음성 LLM 메모 생성'}</button>}
      {run.state !== 'ended' && judgeButton}
    </div>
    </details>;
  const closeCaptures = async () => {
    try {
      for (const c of openCaptures) await api(`${base}/captures/${c.id}/stop`, { method: 'POST', body: '{}' });
      await refresh();
    } catch (problem) { setError((problem as Error).message); }
  };
  if (run.state === 'ended') return <ReportWorkspace snapshot={snapshot} output={evaluated} error={loadError || (running || evaluated ? '' : error)}
    action={<>{judgeButton}{!priorConsent && consentField}{blocked && <p role="status">{blocked}</p>}
      {!!openCaptures.length && <button className="btn ghost sm" onClick={() => void closeCaptures()}>이전 수집 닫기</button>}</>}
    summary={<FinalParagraph final={snapshot?.finalFeedback} fallback={evaluated?.summary} meetingId={run.id} api={api} consent={consent} refresh={refresh}/>}
    settings={<>{controls}{!priorConsent && consentField}{(error || nonverbalNote) && <p role="status">{error || nonverbalNote}</p>}</>}/>;
  return <section className="interview-analysis" aria-label="실시간 전사와 질문별 평가">
    {controls}
    {nonverbalNote && <p className="analysis-notice" role="status">{nonverbalNote}</p>}
    {snapshot && (!snapshot.configured.stt || !snapshot.configured.judge) && <p className="analysis-notice">{!snapshot.configured.stt && '음성 전사를 준비 중이에요. '}{!snapshot.configured.judge && '질문별 자동 피드백을 준비 중이에요. '}대화 기록과 카메라 분석은 각각 확인할 수 있어요.</p>}
    {<p className="analysis-hint">초대 직후 이 페이지가 내 마이크를 켭니다(Zoom 앱·브라우저 모두 가능). 헤드셋을 쓰면 아바타 소리가 마이크에 섞이지 않습니다. 대화 원문은 전체 전사에서 확인할 수 있어요. AI 평가를 실행하면 질문과 후속 질문을 구분합니다.</p>}
    {activity === 'idle' && !!openCaptures.length && <div className="analysis-notice">이전 수집 세션이 열려 있습니다. 새로고침·연결 종료로 남은 세션을 닫을 수 있습니다.<button className="mini" onClick={() => void (async () => { try { for (const c of openCaptures) await api(`${base}/captures/${c.id}/stop`, { method: 'POST', body: '{}' }); await refresh(); } catch (problem) { setError((problem as Error).message); } })()}>이전 수집 닫기</button></div>}
    {!!failed && <div className="analysis-notice">이 탭에 미전사 음성 {failed}개가 남아 있습니다. 페이지를 닫으면 해당 음성이 사라집니다.<button className="mini" disabled={collecting} onClick={() => void capture.current?.retry()}>미전사 구간 재시도</button></div>}
    {(error || loadError) && <p className="inline-error" role="alert">{error || loadError}</p>}
    {snapshot?.chunks.some(c => c.status === 'failed') && <p className="analysis-notice">일부 음성 구간의 전사가 실패했습니다. 피드백에는 누락 구간이 있습니다.</p>}
    {report?.status === 'failed' && <p className="inline-error">평가 실패: {report.error}</p>}
    {report?.status === 'failed' && report.invalidOutput !== undefined && <details className="analysis-details"><summary>검증에서 떨어진 모델 출력 보기 (프롬프트 수정용)</summary><p>규칙: {report.validationError}</p><pre className="invalid-output">{typeof report.invalidOutput === 'string' ? report.invalidOutput : JSON.stringify(report.invalidOutput, null, 2)}</pre></details>}
    {snapshot?.reportStale && <p className="analysis-notice">평가 후 전사나 평가 설정(프롬프트·임계값·영상 메모)이 바뀌었습니다. 이전 점수는 숨겼으며 최신 기록으로 다시 평가할 수 있습니다.</p>}
    {report?.status === 'completed' && report.refineError && <p className="analysis-notice">다듬기 2차 패스가 검증을 통과하지 못해 1차 결과를 표시합니다: {report.refineError}</p>}
    {evaluated && <div className="analysis-summary"><b>전체 피드백</b><p>{evaluated.summary}</p><small>{report?.model} · {report?.rubricVersion}{report?.promptVersion ? ` · 프롬프트 ${report.promptVersion}` : ''}{report?.refined ? ' · 다듬기 적용' : ''}{report?.repairs?.length ? ` · 자동 보정 ${report.repairs.length}건` : ''}{report?.usage ? ` · ${(report.usage.promptTokens + report.usage.completionTokens).toLocaleString()} 토큰` : ''}</small>{!!report?.repairs?.length && <details><summary>자동 보정 내역 (모델이 어긴 구조 규칙)</summary><ul>{report.repairs.map((r, i) => <li key={i}>{r}</li>)}</ul></details>}</div>}
    {evaluated && !!evaluated.priorities.length && <div className="analysis-priorities" aria-label="먼저 고칠 것">{evaluated.priorities.map((p, i) => <article key={i} className="priority"><small>먼저 고칠 것 {i + 1}</small><h4>{p.issue}</h4><dl><dt>관찰</dt><dd>{p.observation}</dd><dt>영향</dt><dd>{p.impact}</dd><dt>제안</dt><dd><b>{p.suggestion}</b></dd>{p.drill && <><dt>연습</dt><dd>{p.drill}</dd></>}{p.nextTarget && <><dt>다음 목표</dt><dd>{p.nextTarget}</dd></>}</dl>{!!p.evidence.length && <ul className="priority-evidence">{p.evidence.map((e, j) => <li key={j}>{e.t !== null && <span>{clock(e.t)} · </span>}{e.note}</li>)}</ul>}</article>)}</div>}
    {evaluated && !!evaluated.strengths.length && <ul className="analysis-strengths" aria-label="잘한 점">{evaluated.strengths.map((s, i) => <li key={i}>{s.text}{s.evidence && <small> · {s.evidence}</small>}</li>)}</ul>}
    {!!snapshot?.notes.some(n=>n.channel!=='audiovisual') && <div className="analysis-notes" aria-label="관찰 메모"><b>관찰 메모 <small>(측정값에서 규칙으로 쓴 것 · 해석 아님)</small></b><ul>{snapshot.notes.filter(n=>n.channel!=='audiovisual').map(n => <li key={n.id}><span className="note-t">{clock(n.t)}</span><span className={`note-channel ${n.channel === 'video' ? 'video' : ''}`}>{n.channel === 'video' ? '영상' : '음성'}</span>{n.text}</li>)}</ul></div>}
    {snapshot?.omniNotes && <div className="omni-notes" aria-label="음성 LLM 메모"><b>음성 LLM 메모 <small>({snapshot.omniNotes.model} · 답변 {snapshot.omniNotes.answers}개 · 오디오 {snapshot.omniNotes.audioSeconds}초 · {new Date(snapshot.omniNotes.createdAt).toLocaleTimeString('ko')}{snapshot.omniNotesCurrent ? '' : ' · 설정 또는 오디오가 바뀌어 다시 생성 필요'}{snapshot.prompts?.audioNotesSource === 'rules' ? ' · 지금은 평가에 전달되지 않음(설정: 규칙만)' : ''})</small></b>{snapshot.omniNotes.notes.length ? <ul>{snapshot.omniNotes.notes.map(n => <li key={n.id}><span className="note-t">{clock(n.t)}</span><span className="note-channel omni">음성 LLM</span>{n.text}</li>)}</ul> : <p className="review-muted">모델이 특별히 적은 것이 없습니다.</p>}{!!snapshot.omniNotes.errors.length && <p className="inline-error">{snapshot.omniNotes.errors.join(' / ')}</p>}</div>}
    {audio && <div className="analysis-metrics" aria-label="지원자 전체 음성 관측값"><div><b>{seconds(audio.voicedMs)}</b><small>전체 · 레벨 기준 발화 추정</small></div><div><b>{seconds(audio.longestSilenceMs)}</b><small>전체 · 가장 긴 낮은 입력 구간</small></div><div><b>{audio.fillerCount}회{audio.fillerLowConfidenceCount ? ` (+${audio.fillerLowConfidenceCount} 추정)` : ''}</b><small>전체 · 추임새(음·어 / 그·이제 추정)</small></div><div><b>{audio.syllablesPerVoicedSecond?.toFixed(1) || '—'}</b><small>전체 · 음절/초 (발화 시간 기준)</small></div><div><b>{audio.meanRmsDbfs.toFixed(1)} dBFS</b><small>전체 · 평균 입력 레벨</small></div></div>}
    {item ? <div className="analysis-review"><nav aria-label="질문 목록">{exchanges.map((question, index) => <button key={question.id} className={question === item ? 'on' : ''} aria-pressed={question === item} onClick={() => setSelected(index)}><small>{String(index + 1).padStart(2, '0')} · {evaluated ? ({ question: '질문', follow_up: '후속 질문', opening: '도입', closing: '마무리', unmatched_answer: '앞선 질문 없음' }[evaluated.questions[index].kind]) : '발화 순서 기준 임시 구분'}</small><span>{evaluated?.questions[index].title || text(question.questionIds) || '앞선 질문이 없는 답변'}</span></button>)}</nav>
      <div className="analysis-question"><h3>{criterion?.title || `대화 ${Math.min(selected + 1, exchanges.length)}`}</h3><div className="analysis-question-text"><small>면접관</small><p>{text(item.questionIds) || (snapshot?.sources.interviewer === 'none' ? '면접관 질문은 Tavus 전사가 도착하면 표시됩니다. 지금은 쉼 기준 임시 구분입니다.' : '앞선 면접관 질문이 기록되지 않았습니다.')}</p></div><div className="analysis-answer"><h4>내 답변</h4>{item.answerIds.length ? item.answerIds.map(id => { const s = byId.get(id)!; return <div key={id}><small>{position(s)}</small><p>{s.text}</p></div>; }) : <p>답변 기록이 없습니다.</p>}</div>
        {!!answerAudio.length && <p className="analysis-notice">이 답변의 수집 구간: {seconds(answerAudio.reduce((sum, c) => sum + c.measurements.durationMs, 0))} · 발화 레벨 추정 {seconds(answerAudio.reduce((sum, c) => sum + c.measurements.voicedMs, 0))} · 구간 내 가장 긴 낮은 입력 {seconds(Math.max(...answerAudio.map(c => c.measurements.longestSilenceMs)))}</p>}
        {criterion ? <><Rubric label="적합성" value={criterion.relevance} /><Rubric label="근거" value={criterion.evidence} /><Rubric label="명료성" value={criterion.clarity} />{criterion.improvement && <div className="sugg"><b>다음 답변에서 시도할 점</b><p>{criterion.improvement}</p></div>}</> : <p className="review-muted">최종 LLM 평가 전입니다. 현재 질문 묶음은 발화 순서 기준이며, 평가 시 후속 질문과 본 질문을 구분합니다.</p>}
      </div></div> : <div className="empty-box"><h3>{segments.length ? '전사를 기록하고 있어요' : '대화 기록을 기다리고 있어요'}</h3><p>전체 전사에서 대화를 확인할 수 있어요.</p></div>}
    <details className="analysis-details"><summary>음성 측정 기준과 전체 전사</summary><p>시간은 회의 생성 시점 기준 ms로 저장한 수집 구간입니다. 전사 구간은 발화 앞뒤의 낮은 입력을 제외한 추정값입니다. 교차 관찰에는 전사 모델이 제공한 단어 시각도 사용합니다. RMS 0.015 기준 20ms 블록으로 발화·낮은 입력을 추정하므로 잡음·마이크 거리에 영향을 받습니다. 군말은 전사의 문자 일치 횟수이며 음향 판정이 아닙니다.</p>{audio && <p>전사 문자 / 추정 발화 분: {audio.charactersPerVoicedMinute?.toFixed(0) || '—'} · clipping {(audio.clippingFraction * 100).toFixed(2)}% · 분석 오디오 {seconds(audio.durationMs)}</p>}<p>{snapshot?.video?.description || '영상은 회의 화면의 비언어 분석 패널이 기기 안에서 분석합니다.'} 표정·감정 점수는 생성하지 않습니다.</p>{!!snapshot?.history?.length && <div className="analysis-history"><b>이전 평가 {snapshot.history.length}건</b><ul>{snapshot.history.map(h => <li key={h.id}>{new Date(h.startedAt).toLocaleString('ko')} · {h.model} · 프롬프트 {h.promptVersion || '-'}{h.refined ? ' · 다듬기' : ''} · {h.status === 'completed' ? h.summary.slice(0, 90) : h.status === 'failed' ? `실패: ${h.error || ''}` : h.status}</li>)}</ul></div>}{snapshot?.chunks.some(c => c.asrEmotion) && <p>클라우드 ASR 감정 태그(참고용, 평가 미사용): {snapshot.chunks.filter(c => c.asrEmotion).map(c => `${clock(c.startMs)} ${c.asrEmotion}`).join(' · ')}</p>}{!!snapshot?.metrics.length && <p>답변별 측정: {snapshot.metrics.map(m => `답변 ${m.index + 1} 말속도 ${m.syllablesPerSpeechSecond ?? '-'}음절/초 · 간투어 ${m.fillers}(+${m.fillersLowConfidence}) · 1초+ 쉼 ${m.pausesOver1s} · 음높이 폭 ${m.pitchRangeSemitones ?? '-'}반음 · 지연 ${m.responseLatencyS ?? '-'}초`).join(' / ')}</p>}{evaluated?.limitations.map((value, i) => <p key={i}>{value}</p>)}<ol>{segments.map(s => <li key={s.id}><small>{s.role === 'candidate' ? '지원자' : '면접관'} · {position(s)}</small><p>{s.text}</p></li>)}</ol></details>
    {<details className="analysis-details"><summary>카메라 확인 (비언어 분석은 회의 화면의 "비언어 분석" 패널에서 실행)</summary><VideoPreview consent={consent} /></details>}
  </section>;
}
