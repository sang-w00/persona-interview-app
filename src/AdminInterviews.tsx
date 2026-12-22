import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, ChevronRight, RefreshCw, Search } from 'lucide-react';
import { interviewTypes, stateLabels } from '../shared/contracts';
import type { ArchiveCursor, ArchivedInterview, ArchivePage, InterviewRecord } from '../shared/interview-archive';
import type { AnalysisApi } from './interview-capture';
import { EvaluationQuestions } from './ReportWorkspace';
import { PracticeFeedback } from './PracticeFeedback';
import './archive.css';

const evaluationLabels = { running: '평가 중', completed: '평가 완료', failed: '평가 실패' };
const stamp = (ms: number) => new Date(ms).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
const elapsed = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
};
type AdminProps = { api: AnalysisApi; adminKey: string };
type Load<T> = { data: T; error?: never } | { error: string; data?: never };

// Keep responses scoped to the record, search and key that requested them.
function useArchive<T>(api: AnalysisApi, adminKey: string, path: string, version: number) {
  const [result, setResult] = useState<{ path: string; version: number; key: string; value: Load<T> }>();
  useEffect(() => {
    let live = true;
    const finish = (value: Load<T>) => { if (live) setResult({ path, version, key: adminKey, value }); };
    void api<T>(path, { headers: { 'x-admin-key': adminKey } })
      .then(data => finish({ data })).catch((e: Error) => finish({ error: e.message }));
    return () => { live = false; };
  }, [api, adminKey, path, version]);
  if (result?.path === path && result.version === version && result.key === adminKey) return result.value;
}

function SavedFeedback({ record }: { record: InterviewRecord }) {
  const [version, setVersion] = useState(0);
  const evaluation = record.evaluations[version], output = evaluation?.output;
  return <div className="archive-feedback">
    {record.feedback?.paragraph && <section><h4>한 문단 피드백</h4><p>{record.feedback.paragraph}</p></section>}
    {record.feedback?.status === 'failed' && <p>한 문단 피드백 생성에 실패했어요.</p>}
    {record.feedback?.status === 'running' && <p>한 문단 피드백을 생성하고 있어요.</p>}
    {record.evaluations.length > 1 && <label>평가 이력 <select value={version} onChange={e => setVersion(Number(e.target.value))}>
      {record.evaluations.map((entry, i) => <option key={entry.startedAt} value={i}>{stamp(entry.startedAt)} · {evaluationLabels[entry.status]}{i === 0 ? ' (최근)' : ''}</option>)}
    </select></label>}
    {evaluation && <small>{evaluationLabels[evaluation.status]} · {stamp(evaluation.completedAt ?? evaluation.startedAt)} · {evaluation.model}</small>}
    {output ? <>
      <PracticeFeedback assessment={output.practice}><section><h4>평가 요약</h4><p>{output.summary}</p></section></PracticeFeedback>
      {output.strengths.length > 0 && <section><h4>잘한 점</h4><ul>{output.strengths.map((s, i) => <li key={i}>{s.text}</li>)}</ul></section>}
      {output.priorities.length > 0 && <section><h4>다음에 연습할 점</h4><ul>{output.priorities.map((p, i) => <li key={i}><b>{p.issue}</b> {p.suggestion}</li>)}</ul></section>}
      {output.questions.length > 0 && <section><h4>질문별 피드백</h4><EvaluationQuestions key={evaluation.startedAt} output={output} turns={[...record.turns, ...record.providerTurns]}/></section>}
    </> : <p>{evaluation?.status === 'failed' ? '이번 평가에서 저장된 결과가 없어요.' : evaluation?.status === 'running' ? '평가를 마치면 여기에 결과가 표시돼요.' : '아직 생성된 평가가 없어요.'}</p>}
  </div>;
}

function SavedTranscript({ record }: { record: InterviewRecord }) {
  const bothRoles = record.providerTurns.some(t => t.role === 'candidate') && record.providerTurns.some(t => t.role === 'interviewer');
  const [provider, selectProvider] = useState(bothRoles);
  const turns = provider ? record.providerTurns : record.turns;
  return <>
    {record.providerTurns.length > 0 && <label>전사 출처 <select value={provider ? 'provider' : 'analysis'} onChange={e => selectProvider(e.target.value === 'provider')}>
      <option value="provider">화상회의 대화</option><option value="analysis">마이크·분석 전사</option>
    </select></label>}
    {turns.length ? <ol className="report-transcript">{turns.map(turn => <li key={turn.id}><b>{turn.role === 'candidate' ? '지원자' : '면접관'}</b>
      {turn.startMs !== null && <time>{elapsed(turn.startMs)}</time>}<p>{turn.text}</p></li>)}</ol> : <p>이 면접에 저장된 대화 전사가 없어요.</p>}
  </>;
}

function InterviewDetail({ api, adminKey, interview, back }: AdminProps & { interview: ArchivedInterview; back: () => void }) {
  const [tab, setTab] = useState<'feedback' | 'transcript'>('feedback'), [version, refresh] = useState(0);
  const result = useArchive<InterviewRecord>(api, adminKey, '/admin/interviews/' + interview.id, version);
  const record = result?.data;
  return <section className="archive-detail">
    <div className="archive-toolbar"><button className="mini" onClick={back}><ArrowLeft size={14}/>목록으로</button>
      <button className="mini" onClick={() => refresh(v => v + 1)}><RefreshCw size={14}/>기록 새로고침</button></div>
    <h3>{interview.participant} · {interview.role}</h3><p>{stamp(interview.createdAt)} · {interviewTypes[interview.interviewType]}</p>
    {result?.error ? <p role="alert">{result.error}</p> : !record ? <p role="status">면접 기록을 불러오는 중이에요.</p> : <>
      <nav className="report-tabs" aria-label="저장된 면접 내용"><button aria-pressed={tab === 'feedback'} onClick={() => setTab('feedback')}>피드백·평가</button>
        <button aria-pressed={tab === 'transcript'} onClick={() => setTab('transcript')}>대화 내역</button></nav>
      <div className="archive-content" tabIndex={0} key={tab}>
        {tab === 'feedback' ? <SavedFeedback record={record}/> : <SavedTranscript record={record}/>}
      </div>
    </>}
  </section>;
}

function InterviewList({ api, adminKey, open, search, pages, next, previous, changeSearch }: AdminProps & {
  open: (interview: ArchivedInterview) => void; search: string; pages: ArchiveCursor[];
  next: (cursor: ArchiveCursor) => void; previous: () => void; changeSearch: (value: string) => void;
}) {
  const [input, setInput] = useState(search), [version, refresh] = useState(0);
  const query = new URLSearchParams({ search }), cursor = pages.at(-1);
  if (cursor) { query.set('before', String(cursor.createdAt)); query.set('cursor', cursor.id); }
  const result = useArchive<ArchivePage>(api, adminKey, '/admin/interviews?' + query, version);
  const page = result?.data;
  function find(e: FormEvent) { e.preventDefault(); changeSearch(input.trim()); }
  return <>
    <form className="archive-toolbar" onSubmit={find}><input aria-label="참가자 이름 또는 지원 분야" placeholder="참가자 이름 또는 지원 분야" maxLength={200} value={input} onChange={e => setInput(e.target.value)}/>
      <button className="mini" type="submit"><Search size={14}/>검색</button><button className="mini" type="button" onClick={() => refresh(v => v + 1)}><RefreshCw size={14}/>새로고침</button></form>
    {result?.error ? <p role="alert">{result.error}</p> : !page ? <p role="status">면접 목록을 불러오는 중이에요.</p> : <>
      {page.interviews.length ? <ul className="archive-list">{page.interviews.map(row => <li key={row.id}><button onClick={() => open(row)}>
        <span><b>{row.participant}</b><span>{row.role} · {interviewTypes[row.interviewType]}</span><small>{stamp(row.createdAt)}</small></span>
        <span className="archive-state">{stateLabels[row.state]}<small>{row.evaluation ? evaluationLabels[row.evaluation] : '평가 없음'}</small></span><ChevronRight size={16}/>
      </button></li>)}</ul> : <p>{search ? '검색 조건에 맞는 면접이 없어요.' : '아직 공유된 면접이 없어요.'}</p>}
      {(pages.length > 0 || page.next) && <div className="archive-toolbar"><button className="mini" disabled={!pages.length} onClick={previous}>이전 면접 목록</button>
        <button className="mini" disabled={!page.next} onClick={() => page.next && next(page.next)}>다음 면접 목록</button></div>}
    </>}
  </>;
}

export function AdminInterviews({ api, adminKey }: AdminProps) {
  const [selected, open] = useState<ArchivedInterview | null>(null), [pages, setPages] = useState<ArchiveCursor[]>([]), [search, setSearch] = useState('');
  return <section className="box interview-archive" aria-label="참가자별 면접 기록"><h2>참가자별 면접 기록</h2>
    {selected ? <InterviewDetail key={selected.id} api={api} adminKey={adminKey} interview={selected} back={() => open(null)}/> :
      <InterviewList api={api} adminKey={adminKey} open={open} pages={pages} search={search} changeSearch={value => { setSearch(value); setPages([]); }}
        next={cursor => setPages(p => [...p, cursor])} previous={() => setPages(p => p.slice(0,-1))}/>}
  </section>;
}
