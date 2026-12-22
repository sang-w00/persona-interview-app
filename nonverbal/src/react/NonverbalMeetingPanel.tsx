import type { InviteDevices } from '../../../src/invite-devices';
import type { NonverbalSession } from '../session/summary';
import { useEffect, useRef, useState } from 'react';
import { BASELINE_FRESH_MS, loadBaseline, loadConsent, saveConsent } from '../storage/baselineStore';
import { ago, clock, detailLabel, elapsed, ruleLabel } from './labels';
import { NonverbalSessionReview } from './NonverbalSessionReview';
import { useAnalyzer } from './useAnalyzer';
import './nonverbal.css';

/**
 * Show camera analysis status without interrupting the interview.
 * Keep events collapsed and save the session on meeting end or unmount.
 */
export function NonverbalMeetingPanel({ meetingId, active, devices, onSave, onCamera }: { meetingId: string; active: boolean; devices?: InviteDevices; onSave?: (session: NonverbalSession) => void; onCamera?: (id:string, status:string) => void }) {
  const [consent, setConsent] = useState(() => Boolean(devices) || loadConsent());
  const [stored] = useState(loadBaseline);
  const [note, setNote] = useState('');
  const [savedVersion, setSavedVersion] = useState(0);
  const { snap, attach, ensure, stop } = useAnalyzer(meetingId, true, onSave);
  const running = snap?.phase === 'running';
  const loading = snap?.phase === 'loading';
  const wasActive = useRef(active);

  const lastPhase = useRef('');
  useEffect(() => {
    const phase = snap?.phase;
    if (!phase || phase === lastPhase.current) return;
    lastPhase.current = phase;
    if (phase === 'running' || phase === 'error' || phase === 'stopped')
      onCamera?.(meetingId, phase === 'running' ? 'camera_started' : phase === 'error' ? 'camera_failed' : 'camera_stopped');
  }, [meetingId, onCamera, snap?.phase]);

  useEffect(() => {
    if (!devices || !active) return;
    let cancelled = false;
    void ensure().then(analyzer => {
      if (cancelled || !analyzer) return;
      const stream = devices.take('video');
      if (stream) return analyzer.start(stream, devices.takeModels());
    }).catch(() => { if (!cancelled) setNote('카메라 분석을 시작하지 못했어요. 분석 시작을 눌러 다시 시도해 주세요.'); });
    return () => { cancelled = true; };
  }, [devices, active, ensure]);

  // Stop analysis when the interviewer leaves.
  useEffect(() => {
    if (wasActive.current && !active) void stop().then(() => setSavedVersion((v) => v + 1));
    wasActive.current = active;
  }, [active, stop]);

  const baselineFresh = stored && Date.now() - stored.savedAt <= BASELINE_FRESH_MS;
  const baselineText = snap?.baselineSource === 'calibrated' && snap.baselineSavedAt
    ? `기준 자세: ${ago(snap.baselineSavedAt)} 저장`
    : stored ? `기준 자세: ${ago(stored.savedAt)} 저장${baselineFresh ? '' : ' (10분이 지나 다시 맞추기를 권해요)'}` : '기준 자세 없음 (정면 가정으로 분석, 자세 크기 변화는 판단하지 않음)';

  async function begin() {
    setNote('');
    const a = await ensure();
    if (!a) return;
    // Request picture in picture while the click still counts as user activation.
    const started = a.start();
    if (a.snapshot().pipSupported) await a.openPip().catch(() => setNote('PiP 창을 열지 못했어요. 이 탭을 Zoom 옆에 띄워 두세요.'));
    await started;
  }

  async function finish() {
    await stop();
    setSavedVersion((v) => v + 1);
  }

  async function recalibrate() {
    const a = await ensure();
    if (!a) return;
    setNote('5초 동안 평소 자세로 Zoom 화면을 봐 주세요…');
    const result = await a.calibrate();
    setNote(result ? '기준 자세를 다시 맞췄어요.' : '얼굴과 어깨가 충분히 보이지 않아 이전 기준을 그대로 써요.');
  }

  const events = snap?.events ?? [];
  const startedAt = snap?.startedAt ?? 0;

  return (
    <section className="box nv-box nv-panel" aria-label="비언어 분석">
      <h3>비언어 분석 <span className="tag">{running ? '분석 중' : loading ? '준비 중' : snap?.phase === 'stopped' ? '저장됨' : '선택'}</span></h3>
      {!consent ? (
        <label className="nv-consent">
          <input type="checkbox" checked={consent} onChange={(e) => { setConsent(e.target.checked); saveConsent(e.target.checked); }} />
          <span>면접 중 카메라 영상을 이 기기 안에서만 분석하고, 장면 이미지는 이 기기에만 저장하는 데 동의합니다. 전사·평가에도 동의하면 감지 시각과 유형을 회의 기록에 포함합니다.</span>
        </label>
      ) : (
        <div className="nv-cols">
          <div className="nv-box">
            <div className="nv-stage" ref={attach} hidden={!running && !loading} />
            {snap?.pip && <p className="nv-note">셀프뷰가 PiP 창에 떠 있어요. Zoom 옆에 두면 분석이 멈추지 않아요.</p>}
          </div>
          <div className="nv-box">
            <p className="nv-note">{running ? '시선·자세·손 동작을 기록하고 있어요. 감지 결과는 면접이 끝난 뒤 확인하세요.' : 'Zoom에서 카메라를 켠 상태로 시작해도 돼요. 시작하면 작은 셀프뷰 창(PiP)이 떠요.'}</p>
            <div className="nv-actions">
              {!running && <button type="button" className="btn sm" disabled={loading || !active} onClick={() => void begin()}>{loading ? '카메라·모델 준비 중…' : '분석 시작'}</button>}
              {running && !snap?.pip && snap?.pipSupported && <button type="button" className="btn ghost sm" onClick={() => void ensure().then((a) => a?.openPip())}>PiP 창 열기</button>}
              {running && <button type="button" className="btn ghost sm" disabled={snap?.calibrating} onClick={() => void recalibrate()}>{snap?.calibrating ? '측정 중…' : '기준 자세 다시 맞추기'}</button>}
              {running && <button type="button" className="btn ghost sm" onClick={() => void finish()}>분석 종료·저장</button>}
            </div>
            <div className="nv-stats">
              <span className="tag">{baselineText}</span>
              {running && <span className="tag">{snap.loopHz}fps{snap.loopHz < 5 ? ' · 느림' : ''}</span>}
              {running && snap.delegate && <span className="tag">{snap.delegate}</span>}
              {running && snap.faceDetected === false && <span className="tag">얼굴이 보이지 않음</span>}
              {snap?.sessionId && <span className="tag">감지 {events.length}건 · 캡처 {snap.captures}장</span>}
            </div>
            {!snap?.pipSupported && snap && <p className="nv-note">이 브라우저는 PiP 창을 지원하지 않아요(Chrome·Edge 116 이상). 이 탭이 가려지면 분석이 느려질 수 있어요.</p>}
            {note && <p className="nv-note" role="status">{note}</p>}
            {snap?.error && <p className="nv-note bad" role="alert">{snap.error}</p>}
            {snap?.saveError && <p className="nv-note bad" role="alert">{snap.saveError}</p>}
            {running && events.length > 0 && (
              <details className="table-space">
                <summary className="nv-note">감지 기록 보기 (면접 중에는 접어 두세요)</summary>
                <table className="nv-events reflow-table" role="table" aria-label="감지된 동작과 시각">
                  <thead><tr><th>시각</th><th>경과</th><th>항목</th><th>세부</th><th>지속</th></tr></thead>
                  <tbody>{[...events].reverse().map((e) => (
                    <tr key={e.id}>
                      <td data-label="시각">{clock(e.startMs)}</td><td data-label="경과">{elapsed(e.startMs - startedAt)}</td><td data-label="항목">{ruleLabel(e.ruleId)}</td>
                      <td data-label="세부">{detailLabel(e) || '—'}</td><td data-label="지속" className={`sev-${e.severity}`}>{((e.endMs - e.startMs) / 1000).toFixed(1)}초{e.open ? ' …' : ''}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </details>
            )}
          </div>
        </div>
      )}
      {!running && <NonverbalSessionReview key={savedVersion} meetingId={meetingId} />}
    </section>
  );
}
