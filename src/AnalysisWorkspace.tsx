import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, FileText, Mic, RotateCcw, Sparkles, Video } from 'lucide-react';
import type { AnalysisCapabilities } from '../shared/analysis';
import { stateLabels, type MeetingRun } from '../shared/contracts';
import type { AnalysisApi } from './interview-capture';
import { InterviewAnalysis } from './InterviewAnalysis';
import { VideoPreview } from './VideoPreview';

export function AnalysisWorkspace({ api, runs, onPrepare }: { api: AnalysisApi; runs: MeetingRun[]; onPrepare: () => void }) {
  const [config, setConfig] = useState<AnalysisCapabilities | null>(null), [error, setError] = useState('');
  const [selected, setSelected] = useState(''), [consent, setConsent] = useState(false);
  const refresh = useCallback(async () => {
    try { const result = await api<AnalysisCapabilities>('/analysis/config'); setConfig(result); setError(''); }
    catch (problem) { setError((problem as Error).message); }
  }, [api]);
  useEffect(() => { void refresh(); }, [refresh]);
  const run = runs.find(r => r.id === selected);
  const status = (value: boolean | undefined) => value === undefined ? '확인 중' : value ? '사용 설정됨' : '준비 중';
  return <div className="a-body analysis-workspace">
    <div className="section-code">면접 기록</div><h1 className="a-h1">실시간 전사 · 질문별 평가</h1>
    <p className="a-sub">Zoom 면접관의 질문과 내 답변을 따로 기록하고, 질문별 음성 관측값과 최종 LLM 피드백을 확인합니다.</p>
    <div className="analysis-services" aria-label="사용 가능한 면접 기능">
      <article><Video size={18} /><h2>화상 면접관</h2><span className={`tag ${config?.tavus.configured ? 'done' : ''}`}>{status(config?.tavus.configured)}</span><p>선택한 면접관이 회의에 참가합니다.</p></article>
      <article><Mic size={18} /><h2>한국어 음성 전사</h2><span className={`tag ${config?.stt.configured ? 'done' : ''}`}>{status(config?.stt.configured)}</span><p>내 마이크 음성을 텍스트로 변환합니다.</p></article>
      <article><Sparkles size={18} /><h2>질문별 피드백</h2><span className={`tag ${config?.judge.configured ? 'done' : ''}`}>{status(config?.judge.configured)}</span><p>본 질문·후속 질문을 구분하고 답변을 평가합니다.</p></article>
    </div>

    <button className="btn ghost sm" onClick={() => void refresh()}><RotateCcw size={13} />사용 가능 상태 새로고침</button>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <div className="analysis-workflow" aria-label="전사와 평가 흐름">
      <div><span>01</span><h3>마이크 수집</h3><p>초대 직후 내 마이크로 지원자 음성 기록,<br />면접관 질문은 Tavus 전사에서</p></div><ArrowRight size={17} />
      <div><span>02</span><h3>질문별 기록</h3><p>최대 4초 구간 전사,<br />입력 레벨·낮은 입력 구간·군말 기록</p></div><ArrowRight size={17} />
      <div><span>03</span><h3>LLM 피드백</h3><p>수집 종료 후 질문·답변 구분,<br />실제 발언을 인용한 평가와 개선안</p></div>
    </div>
    <section className="analysis-meeting-select"><h2>분석할 회의</h2>{runs.length ? <label className="fld">회의 선택<select value={selected} onChange={event => setSelected(event.target.value)}><option value="">회의를 선택해 주세요</option>{runs.map(r => <option key={r.id} value={r.id}>{r.setup.target.role || '면접'} · {new Date(r.createdAt).toLocaleString('ko-KR')} · {stateLabels[r.state]}</option>)}</select></label> : <div className="empty-box"><FileText size={23} /><h3>아직 초대한 회의가 없습니다</h3><p>면접관을 초대한 뒤 이곳에서 전사를 시작할 수 있습니다.<br />아래에서 카메라를 미리 확인할 수 있어요.</p><button className="btn sm" onClick={onPrepare}>면접 준비하기<ArrowRight size={14} /></button></div>}</section>
    {run && <InterviewAnalysis key={run.id} run={run} api={api} />}
    {!run && <section className="analysis-device-preview"><h2>영상 입력 확인</h2><label className="consent"><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} /><span>내 카메라를 이 기기에서 미리봅니다. 영상은 업로드·저장하지 않습니다.</span></label><VideoPreview consent={consent} /></section>}
  </div>;
}
