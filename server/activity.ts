import type { RequestHandler } from 'express';
import { randomUUID } from 'node:crypto';
import type { RecordStore } from './persistence';
import type { ActivityFilter } from '../shared/activity';

// Identical read projection in SQLite and D1. Older sessions contribute only evidence still stored.
const historic = [
  ['meeting', 'createdAt', '회의 준비', "'preparing'"], ['meeting','joinedAt','면접관 입장',"'joined'"],
  ['meeting','endedAt','회의 종료',"'ended'"], ['meeting','updatedAt','회의 상태',"json_extract(body,'$.state')"],
  ['capture','startedAt','마이크 수집 시작',"'started'"], ['capture','stoppedAt','마이크 수집 종료',"'ended'"],
  ['audio_chunk','createdAt','음성 구간 처리',"json_extract(body,'$.status')"],
  ['nonverbal_session','uploadedAt','카메라 기록 저장',"json_extract(body,'$.status')"],
  ['final_feedback','startedAt','한 문단 피드백 시작',"'started'"], ['final_feedback','completedAt','한 문단 피드백 결과',"json_extract(body,'$.status')"],
  ['judge_report','startedAt','피드백 평가 시작',"'started'"], ['judge_report','completedAt','피드백 평가 결과',"json_extract(body,'$.status')"],
  ['judge_history','completedAt','이전 피드백 결과',"json_extract(body,'$.status')"],
];
export const activitySql = `WITH timeline AS (
 SELECT id, updated AS at, owner, json_extract(body,'$.meeting') AS meeting, json_extract(body,'$.action') AS action,
 json_extract(body,'$.outcome') AS outcome,json_extract(body,'$.http') AS http,json_extract(body,'$.reason') AS reason FROM records WHERE kind='activity'
 UNION ALL ${historic.map(([kind,time,action,outcome]) =>
   `SELECT '${kind}/${time}/'||id,json_extract(body,'$.${time}'),owner,${kind === 'meeting' ? 'id' : "json_extract(body,'$.meetingId')"},'${action}',${outcome},0,'' FROM records WHERE kind='${kind}' AND json_extract(body,'$.${time}') IS NOT NULL`).join(' UNION ALL ')}
 ), rows AS (SELECT id,at,substr(owner,1,10) AS visitor,coalesce(meeting,'') AS meeting,action,coalesce(outcome,'') AS outcome,http,coalesce(reason,'') AS reason,
 CASE WHEN http>=400 OR outcome IN ('failed','uncertain','unavailable','denied','camera_failed','prepare_failed') THEN 1 ELSE 0 END AS problem FROM timeline)
 SELECT * FROM rows WHERE (at < ? OR (at = ? AND id < ?)) AND (?='' OR meeting=?) AND (?='' OR visitor=?) AND (?=0 OR problem=1)
 ORDER BY at DESC,id DESC LIMIT 51`;
export const activityArgs = (f: ActivityFilter) => [f.before,f.before,f.cursor,f.meeting,f.meeting,f.visitor,f.visitor,Number(f.problems)];

const routes: [RegExp,string][] = [
  [/^\/auth\/session$/, '방문 세션 연결'], [/^\/(?:analysis\/)?config$/, '연결 설정 조회'], [/^\/admin\/logs$/, '운영 로그 조회'], [/^\/draft$/, '준비 설정'], [/^\/documents(?:\/|$)/,'지원 자료'],
  [/^\/panels(?:\/|$)/,'면접관 구성'], [/^\/meetings\/?$/, '회의 초대'], [/\/captures\/[^/]+\/audio$/, '음성 구간 전사'],
  [/\/captures\/[^/]+\/stop$/, '마이크 수집 종료'], [/\/captures$/, '마이크 수집 시작'], [/\/nonverbal$/, '카메라 기록'],
  [/\/omni-notes$/, '음성 메모 생성'], [/\/final-feedback$/,'한 문단 피드백'], [/\/judge$/, '피드백 평가'], [/\/sync$/, '회의 상태 확인'], [/\/end$/, '면접관 퇴장'],
  [/\/device-events$/,'장치 준비·수집'], [/^\/meetings\//,'회의 기록'], [/^\/admin\/.*\/voice$/, '면접관 음성 설정'], [/^\/admin\//,'관리자 설정'],
  [/^\/data$/,'내 데이터 삭제'], [/^\/device-events$/,'장치 준비'],
];
const states = new Set(['requested','preparing','uncertain','joined','ended','failed','running','completed','succeeded','unavailable','denied','ready','camera_started','camera_stopped','camera_failed','prepare_failed']);
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
export function activityRecorder(store: RecordStore): RequestHandler {
  return (req,res,next) => {
    const path = req.path, method = req.method;
    if (method === 'OPTIONS' || path === '/health') return next();
    const route = routes.find(([pattern]) => pattern.test(path));
    if (!route) return next();
    const send = res.json.bind(res);
    res.json = body => {
      const http = res.statusCode;
      if (method === 'GET' && http < 400) return send(body);
      const rawId = path.match(/^\/meetings\/([^/]+)/)?.[1] ?? (path === '/meetings' ? body?.id ?? req.body?.requestId : '');
      const meeting = typeof rawId === 'string' && uuid.test(rawId) ? rawId : '';
      const state = body?.state ?? body?.status;
      const outcome = states.has(state) ? state : http >= 400 ? 'failed' : 'ok';
      const owner = path === '/data' && method === 'DELETE' && http < 400 ? 'anonymous' : String(res.locals.owner || 'anonymous');
      const error = typeof body?.error === 'string' ? body.error : '';
      const reason = http === 403 || http === 401 ? '권한을 확인해 주세요.' : http === 429 ? '요청 한도에 도달했습니다.' :
        /응답을 받지|시간 초과|timeout/i.test(error) ? '외부 서비스 응답 지연' : /자리|한도/.test(error) ? '서비스 사용 한도' :
        /동의/.test(error) ? '동의 확인 필요' : /준비|연결/.test(error) ? '연결 상태 확인 필요' : '';
      const event = { meeting, action: route[1], outcome, http, reason };
      // Await the write before delivering the reply, including on short-lived Worker instances.
      void Promise.resolve().then(() => store.put('activity', randomUUID(), owner, event))
        .catch(() => console.error('Operational activity could not be persisted')).then(() => send(body));
      return res;
    };
    next();
  };
}
