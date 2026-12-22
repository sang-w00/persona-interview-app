import { useCallback, useEffect, useRef, useState } from 'react';
import type { FinalFeedback } from '../shared/analysis';
import type { AnalysisApi } from './interview-capture';

const statusText = {
  collecting:'면접 기록을 저장하고 있어요. 저장이 끝나면 피드백이 이어집니다.',
  ready:'이번 면접의 피드백을 준비하고 있어요.',
  running:'답변과 측정 기록을 읽고 있어요.',
  insufficient:'피드백을 작성할 답변이나 측정 기록이 아직 없어요.',
  unconfigured:'한 문단 피드백 모델 연결을 기다리고 있어요.',
  failed:'한 문단 피드백을 받아오지 못했어요.',
};

export function FinalParagraph({ final, fallback, meetingId, api, consent, refresh }: {
  final?: FinalFeedback; fallback?: string; meetingId:string; api:AnalysisApi; consent:boolean; refresh:()=>Promise<void>;
}) {
  const [networkError,setNetworkError] = useState(''), [working,setWorking] = useState(false);
  const attempted = useRef(''), mounted = useRef(true);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  const key=final?.key;
  const generate=useCallback(async (retry=false)=>{
    if (!key || !consent) return;
    attempted.current=key; setWorking(true); setNetworkError('');
    try {
      await api('/meetings/'+meetingId+'/analysis/final-feedback',{method:'POST',body:JSON.stringify({key,consent:true,retry})});
    } catch(problem) {
      // A parallel tab may already own the generation lock. Its result appears in the normal snapshot refresh.
      if (mounted.current && (problem as {status?:number}).status!==409) setNetworkError('연결이 끊겼어요. 결과를 확인한 뒤 다시 시도할 수 있어요.');
    } finally { if (mounted.current) { await refresh(); if(mounted.current)setWorking(false); } }
  },[api,consent,key,meetingId,refresh]);
  useEffect(()=>{
    if (final?.status==='ready' && consent && attempted.current!==key && !working) void generate();
  },[final?.status,consent,key,working,generate]);
  if (!final) return <section className="final-paragraph analysis-summary" aria-label="AI 한 문단 피드백"><h3>AI 한 문단 피드백</h3><p>{fallback}</p></section>;
  const blockedByConsent=final.status==='ready' && !consent;
  const message=final.status==='completed' ? final.paragraph : blockedByConsent ? '아래 기록 관리에서 분석에 동의하면 피드백을 받을 수 있어요.' :
    working ? statusText.running : networkError || statusText[final.status];
  return <section className="final-paragraph analysis-summary" aria-label="AI 한 문단 피드백"><h3>AI 한 문단 피드백</h3>
    <p aria-live="polite">{final.status === 'completed' ? message : fallback || message}</p>
    {consent && !working && (final.status==='failed' || (final.status==='ready' && attempted.current===key)) &&
      <button className="mini" onClick={()=>void generate(true)}>피드백 다시 받기</button>}
  </section>;
}
