import { useEffect, useState } from 'react';
import type { ActivityPage, ActivityRow } from '../shared/activity';
import type { AnalysisApi } from './interview-capture';

const labels: Record<string,string> = { camera_started:'카메라 분석 시작', camera_stopped:'카메라 분석 종료', camera_failed:'카메라 오류', prepare_failed:'장치 준비 실패', ok:'완료', ready:'준비됨', denied:'권한 또는 장치 오류', failed:'실패', unavailable:'측정 불가', uncertain:'확인 필요', joined:'입장', ended:'종료', requested:'초대 전달', preparing:'준비 중', succeeded:'완료', running:'진행 중', started:'시작', completed:'완료' };
export function AdminActivity({ api, adminKey }: { api: AnalysisApi; adminKey: string }) {
  const [meeting, setMeeting] = useState(''), [visitor,setVisitor] = useState(''), [problems,setProblems] = useState(false), [version,reload] = useState(0);
  const [pages,setPages] = useState<{before:number; cursor:string}[]>([]);
  const [result,setResult] = useState<ActivityPage>(), [error,setError] = useState('');
  const current = pages.at(-1);
  useEffect(() => {
    let live = true; setResult(undefined); setError('');
    const query = new URLSearchParams({ meeting, visitor, problems: problems ? '1' : '0' });
    if (current) { query.set('before',String(current.before)); query.set('cursor',current.cursor); }
    void api<ActivityPage>('/admin/logs?'+query,{headers:{'x-admin-key':adminKey}}).then(data=>{if(live)setResult(data);})
      .catch(e=>{if(live)setError((e as Error).message);});
    return () => { live = false; };
  },[api,adminKey,meeting,visitor,problems,version,current]);
  const filter = (id: string) => { setMeeting(id); setPages([]); };
  const older = (row: ActivityRow) => setPages(prev=>[...prev,{before:row.at,cursor:row.id}]);
  return <section className="box admin-activity"><h2>전체 세션 운영 로그</h2>
    <div className="activity-filters"><label><input type="checkbox" checked={problems} onChange={e=>{setProblems(e.target.checked);setPages([]);}}/> 문제만 보기</label>
    {visitor && <button className="mini" onClick={()=>{setVisitor('');setPages([]);}}>모든 방문 세션 보기</button>}
    {meeting && <button className="mini" onClick={()=>filter('')}>모든 회의 보기</button>}
    <button className="mini" onClick={()=>{setPages([]);reload(v=>v+1);}}>로그 새로고침</button></div>
    {error ? <p role="alert">{error}</p> : !result ? <p role="status">기록을 불러오는 중…</p> : <>
    {result.rows.length ? <ul className="activity-list">{result.rows.map(r=><li key={r.id}>
      <time dateTime={new Date(r.at).toISOString()}>{new Date(r.at).toLocaleString('ko-KR')}</time>
      <b>{r.action}</b><span className={r.problem ? 'activity-problem' : ''}>{labels[r.outcome] || r.outcome}{r.http ? ' · '+r.http : ' · 저장 기록'}{r.reason && <small> · {r.reason}</small>}</span>
      <div><button className="mini" onClick={()=>{setVisitor(r.visitor);setMeeting('');setPages([]);}}>방문 {r.visitor}</button> {r.meeting && <button className="mini" onClick={()=>filter(r.meeting)}>회의 {r.meeting.slice(0,8)}</button>}</div>
    </li>)}</ul> : <p>조건에 맞는 기록이 없습니다.</p>}
    <div className="activity-filters"><button className="mini" disabled={!pages.length} onClick={()=>setPages(p=>p.slice(0,-1))}>이전 페이지</button>
    <button className="mini" disabled={!result.more} onClick={()=>older(result.rows[result.rows.length-1])}>다음 페이지</button></div></>}
  </section>;
}
