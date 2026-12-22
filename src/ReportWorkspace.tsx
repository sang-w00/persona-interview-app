import { useState, type ReactNode } from 'react';
import { AudioLines, FileText, List, Sparkles } from 'lucide-react';
import type { AnalysisSnapshot, JudgeOutput, ObservationNote } from '../shared/analysis';
import { NonverbalSessionReview } from '../nonverbal/src/react';
import { PracticeFeedback } from './PracticeFeedback';

const tabs = ['리포트', '질문별 피드백', '관찰 기록', '전사 노트'] as const;
const icons = [Sparkles, List, AudioLines, FileText];
const time = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const kindLabel = { question: '질문', follow_up: '후속 질문', opening: '도입', closing: '마무리', unmatched_answer: '독립 답변' };

function Observations({ snapshot }: { snapshot: AnalysisSnapshot }) {
  const [selection, setSelection] = useState<number | null>(null);
  const notes = [...snapshot.notes, ...(snapshot.omniNotes?.notes || [])];
  const duration = Math.max(1000, ...notes.map(n => n.endMs ?? n.t), ...snapshot.segments.map(s => s.endMs ?? 0));
  const bins: ObservationNote[][] = Array.from({ length: 12 }, () => []);
  for (const note of notes) bins[Math.min(11, Math.max(0, Math.floor(note.t / duration * 12)))].push(note);
  const peak = Math.max(1, ...bins.map(b => b.length));
  const channel = (n: ObservationNote) => n.channel === 'video' ? '영상' : n.channel === 'audiovisual' ? '음성·영상' : '음성';
  const channels = ['음성', '영상', '음성·영상'];
  const shown = selection === null ? [] : bins[selection];
  return <section className="report-observations">
    <h3>시간대별 관찰</h3>
    {notes.length ? <>
      <p>구간을 선택하면 그때 기록된 관찰을 볼 수 있어요.</p>
      <div className="chart-key">{channels.map((name, i) => <span key={name}><i className={'ink-' + i}/>{name} {notes.filter(n => channel(n) === name).length}건</span>)}</div>
      <div className="note-chart" role="group" aria-label="시간대별 관찰 건수">{bins.map((bin, index) =>
        <button key={index} aria-label={`${time(index * duration / 12)}부터 관찰 ${bin.length}건`} aria-pressed={selection === index} onClick={() => setSelection(index)}>
          {channels.map((name, i) => <span key={name} className={'ink-' + i} style={{height: (100 * bin.filter(n => channel(n) === name).length / peak) + '%'}}/>)}
        </button>)}</div>
      <div className="chart-axis"><time>0:00</time><time>{time(duration)}</time></div>
      {selection !== null && <div className="chart-events" aria-live="polite"><h4>{time(selection * duration / 12)}–{time((selection + 1) * duration / 12)} · 관찰 {shown.length}건</h4>
        {shown.map(n => <p key={n.id}><time>{time(n.t)}</time> <b>{channel(n)}</b> {n.text}</p>)}</div>}
    </> : <p>이 면접에서 기록된 음성·영상 관찰이 없어요.</p>}
    <details><summary>기기에 저장된 비언어 감지 기록</summary><NonverbalSessionReview meetingId={snapshot.meetingId}/></details>
  </section>;
}

export function EvaluationQuestions({ output, turns }: { output: JudgeOutput; turns: { id: string; text: string }[] }) {
  const [index, setIndex] = useState(0);
  const selected = Math.min(index, output.questions.length - 1);
  const question = output.questions[selected];
  if (!question) return <p>구분된 질문이 없어요.</p>;
  const segments = new Map(turns.map(s => [s.id, s.text]));
  const words = (ids: string[]) => ids.map(id => segments.get(id)).filter(Boolean).join(' ');
  return <div className="report-questions">
    <label className="mobile-question-select">질문 선택<select value={selected} onChange={e => setIndex(Number(e.target.value))}>
      {output.questions.map((q, i) => <option key={q.id} value={i}>{i + 1}. {q.title}</option>)}</select></label>
    <nav aria-label="질문 목록">{output.questions.map((q, i) => <button key={q.id} aria-pressed={selected === i} onClick={() => setIndex(i)}>
      <small>{i + 1} · {kindLabel[q.kind]}</small><b>{q.title}</b></button>)}</nav>
    <article className="question-detail" tabIndex={0} aria-label="선택한 질문의 피드백"><h3>{question.title}</h3>
      {question.improvement && <p className="coaching-action">{question.improvement}</p>}
      {([['적합성', question.relevance], ['근거', question.evidence], ['명료성', question.clarity]] as const).map(([label, criterion]) => {
        return <section key={label} className="analysis-rubric"><div><b>{label}</b><span>{criterion.status === 'assessed' ? criterion.score + ' / 5' : '근거 부족'}</span></div><p>{criterion.reason}</p>
          {criterion.evidence.map((e, i) => <q key={i}>{e.quote}</q>)}</section>;
      })}
      <details><summary>질문과 답변 원문</summary><p><b>면접관</b> {words(question.questionIds) || '질문 기록 없음'}</p><p><b>지원자</b> {words(question.answerIds) || '답변 기록 없음'}</p></details>
    </article>
  </div>;
}

export function ReportWorkspace({ snapshot, output, action, summary, settings, error }: {
  snapshot: AnalysisSnapshot | null; output?: JudgeOutput; action: ReactNode;
  summary: ReactNode; settings: ReactNode; error: string;
}) {
  const [tab, setTab] = useState<typeof tabs[number]>('리포트');
  const failed = snapshot?.report?.status === 'failed';
  const failure = snapshot?.report?.error;
  return <section className="report-workspace" aria-label="면접 리포트">
    <nav className="report-tabs" aria-label="리포트 보기">{tabs.map((name, i) => {
      const Icon = icons[i];
      return <button key={name} disabled={name === '질문별 피드백' && !output} aria-pressed={tab === name} onClick={() => setTab(name)}><Icon size={16}/>{name}</button>;
    })}</nav>
    <div className="report-content" key={tab} tabIndex={0}>
      {tab === '리포트' && <>
        {!output && <section className="evaluation-start"><Sparkles size={28}/><h2>{failed ? '평가를 다시 시작할 수 있어요' : '면접 피드백 받기'}</h2>
          <p>AI가 대화를 읽고 질문과 후속 질문을 구분해, 잘한 점과 다음에 연습할 점을 정리해요.</p>
          {failed && <p className="inline-error" role="alert">{failure?.includes('finish_reason: length') ? '이전 평가가 출력 한도에 도달했어요. 저장된 전사로 다시 평가할 수 있어요.' : failure}</p>}
          {action}
        </section>}
        {error && <p className="inline-error" role="alert">{error}</p>}
        {output && snapshot && <><PracticeFeedback assessment={output.practice}>{summary}</PracticeFeedback>
          <div className="report-highlights"><section><h3>잘한 점</h3>{output.strengths.length ? output.strengths.map((s,i) => <p key={i}>{s.text}</p>) : <p>별도로 기록된 강점이 없어요.</p>}</section>
          <section><h3>다음에 연습할 점</h3>{output.priorities.length ? output.priorities.map(p => <p key={p.issue}><b>{p.issue}</b> {p.suggestion}</p>) : <p>{output.questions.find(q => q.improvement)?.improvement || '질문별 피드백에서 답변을 확인하세요.'}</p>}</section></div>
          <button className="btn" onClick={() => setTab('질문별 피드백')}>질문별 피드백 보기</button></>}
      </>}
      {tab === '질문별 피드백' && (output && snapshot ? <EvaluationQuestions output={output} turns={snapshot.segments}/> : <p>최신 기록으로 평가를 완료하면 질문별 피드백이 표시돼요.</p>)}
      {tab === '관찰 기록' && (snapshot ? <Observations snapshot={snapshot}/> : <p>관찰 기록을 불러오는 중이에요.</p>)}
      {tab === '전사 노트' && <><h3>대화 전사</h3><ol className="report-transcript">{snapshot?.segments.map(s => <li key={s.id}><b>{s.role === 'interviewer' ? '면접관' : '지원자'}</b>{s.startMs !== null && <time>{time(s.startMs)}</time>}<p>{s.text}</p></li>)}</ol>
        {!snapshot?.segments.length && <p>아직 도착한 전사가 없어요.</p>}{settings}</>}
    </div>
  </section>;
}
