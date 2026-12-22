import { useEffect, useState } from 'react';
import type { NonverbalSession } from '../session/summary';
import { deleteCaptures, deleteSession, idbAvailable, listCaptures, listSessions, purgeExpired, type CaptureRecord } from '../storage/idb';
import { clock, detailLabel, elapsed, ruleLabel } from './labels';
import './nonverbal.css';

interface Loaded {
  session: NonverbalSession;
  captures: (Omit<CaptureRecord, 'raw' | 'overlay'> & { rawUrl: string; overlayUrl: string })[];
}

const STATUS: Record<NonverbalSession['status'], string> = {
  running: '중간 저장 (정상 종료 전)',
  succeeded: '분석 완료',
  failed: '분석 실패',
  unavailable: '분석 불가',
};

/**
 * Review locally stored observations and snapshots.
 * Render nothing for an empty history.
 */
export function NonverbalSessionReview({ meetingId }: { meetingId: string }) {
  const [items, setItems] = useState<Loaded[] | null>(null);
  const [error, setError] = useState('');
  const [big, setBig] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const refresh = (event: Event) => { if ((event as CustomEvent<string>).detail === meetingId) setVersion(v => v+1); };
    window.addEventListener('persona:nonverbal-saved', refresh);
    return () => window.removeEventListener('persona:nonverbal-saved', refresh);
  }, [meetingId]);

  useEffect(() => {
    if (!idbAvailable()) return;
    let alive = true;
    const urls: string[] = [];
    (async () => {
      await purgeExpired().catch(() => undefined); // Purge expired snapshots before rendering.
      const sessions = await listSessions(meetingId);
      const loaded: Loaded[] = [];
      for (const session of sessions) {
        const captures = (await listCaptures(session.sessionId)).map(({ raw, overlay, ...rest }) => {
          const rawUrl = URL.createObjectURL(raw), overlayUrl = URL.createObjectURL(overlay);
          urls.push(rawUrl, overlayUrl);
          return { ...rest, rawUrl, overlayUrl };
        });
        loaded.push({ session, captures });
      }
      if (alive) setItems(loaded);
    })().catch((problem) => { if (alive) setError(`기기 저장소를 읽지 못했어요: ${(problem as Error).message}`); });
    return () => { alive = false; urls.forEach((u) => URL.revokeObjectURL(u)); };
  }, [meetingId, version]);

  if (error) return <p className="nv-note bad" role="alert">{error}</p>;
  if (!items?.length) return null;

  function exportJson(session: NonverbalSession) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(session, null, 2)], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `nonverbal-${session.meetingId}-${new Date(session.clock.startedAt).toISOString().replace(/[:.]/g, '-')}.json` });
    a.click();
    URL.revokeObjectURL(url);
  }

  async function act(action: () => Promise<void>, question: string) {
    if (!window.confirm(question)) return;
    await action().catch((problem) => setError((problem as Error).message));
    setVersion((v) => v + 1);
  }

  return (
    <div className="nv-review" aria-label="비언어 감지 기록">
      <p className="nv-note">이 기기에 저장된 장면을 눌러 당시의 화면 구도를 확인할 수 있어요.</p>
      {items.map(({ session: s, captures }) => {
        const byEvent = new Map<string, Loaded['captures']>();
        for (const c of captures) byEvent.set(c.eventId, [...(byEvent.get(c.eventId) ?? []), c]);
        const minutes = s.clock.endedAt ? Math.max(0, (s.clock.endedAt - s.clock.startedAt) / 60000) : undefined;
        return (
          <div className="nv-session table-space" key={s.sessionId}>
            <h4>
              <span>{clock(s.clock.startedAt)} 시작{minutes !== undefined ? ` · ${minutes.toFixed(1)}분` : ''}</span>
              <span className="tag">{STATUS[s.status]}</span>
              <span className="tag">평균 {s.quality.meanFps}fps · 얼굴 {Math.round(s.quality.faceDetectedRatio * 100)}%</span>
              {s.quality.missingSpans.length > 0 && <span className="tag">처리 멈춤 {s.quality.missingSpans.length}회</span>}
              {s.metrics.screenGazeRatio !== null && <span className="tag">화면 응시 {Math.round(s.metrics.screenGazeRatio * 100)}%</span>}
              <span className="tag">기준 자세 {s.baseline.source === 'calibrated' ? '측정' : '기본값'}</span>
            </h4>
            {s.error && <p className="nv-note bad">{s.error}</p>}
            {s.events.length === 0 ? <p className="nv-note">감지된 항목이 없어요.</p> : (
              <table className="nv-events reflow-table" role="table" aria-label="감지된 동작과 시각">
                <thead><tr><th>시각</th><th>경과</th><th>항목</th><th>세부</th><th>지속</th><th>장면</th></tr></thead>
                <tbody>{s.events.map((e) => {
                  const shot = byEvent.get(e.id)?.[0];
                  return (
                    <tr key={e.id}>
                      <td data-label="시각">{clock(e.startMs)}</td>
                      <td data-label="경과">{elapsed(e.startMs - s.clock.startedAt)}</td>
                      <td data-label="항목">{ruleLabel(e.ruleId)}</td>
                      <td data-label="세부">{detailLabel(e) || '—'}</td>
                      <td data-label="지속" className={`sev-${e.severity}`}>{((e.endMs - e.startMs) / 1000).toFixed(1)}초 · {e.severity === 'improve' ? '개선 필요' : '주의'}</td>
                      <td data-label="장면">{shot ? <img src={shot.overlayUrl} alt={`${ruleLabel(e.ruleId)} 장면 (키포인트 표시)`} onClick={() => setBig(shot.overlayUrl)} /> : <span className="nv-note">—</span>}</td>
                    </tr>
                  );
                })}</tbody>
              </table>
            )}
            <div className="nv-actions">
              <button type="button" className="btn ghost sm" onClick={() => exportJson(s)}>기록 JSON 내보내기</button>
              {captures.length > 0 && <button type="button" className="btn ghost sm" onClick={() => void act(() => deleteCaptures(s.sessionId), '이 기록의 장면 이미지를 삭제할까요?')}>이미지 삭제</button>}
              <button type="button" className="btn ghost sm" onClick={() => void act(() => deleteSession(s.sessionId), '이 감지 기록과 이미지를 모두 삭제할까요?')}>기록 삭제</button>
            </div>
          </div>
        );
      })}
      {big && <div className="nv-big" role="dialog" aria-label="장면 이미지" onClick={() => setBig(null)}><img src={big} alt="장면 이미지 확대" /></div>}
    </div>
  );
}
