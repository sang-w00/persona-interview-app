import type { ReactNode } from 'react';
import type { PracticeAssessment } from '../shared/analysis';
import { practiceScore } from '../shared/practice-score';

export function PracticeFeedback({ assessment, children }: { assessment?: PracticeAssessment; children: ReactNode }) {
  if (!assessment) return <>{children}</>;
  const result = practiceScore(assessment);
  return <section className="practice-feedback" aria-label="연습 결과">
    <div className="practice-overview"><div><h2>AI 면접 연습 점수</h2><small>{result.possible < 100 ? '측정된 항목 기준' : '답변 완수와 전달 상태'}</small></div>
      <div className="practice-total">{result.possible ? <><strong>{result.points}</strong><span> / {result.possible}점</span></> : <b>측정 대기</b>}</div></div>
    {children}
    <div className="practice-criteria">{result.items.map(item => <article key={item.label}><h3>{item.label}</h3><b>{item.points === null ? '미측정' : `${item.points} / ${item.max}점`}</b><p>{item.reason}</p></article>)}</div>
  </section>;
}
