import { useState } from 'react';
import { Camera } from 'lucide-react';
import { loadBaseline, loadConsent, saveConsent } from '../storage/baselineStore';
import { ago } from './labels';
import { useAnalyzer } from './useAnalyzer';
import './nonverbal.css';

/**
 * Request camera consent and capture a five-second baseline before the meeting.
 * Store calibration locally and release the camera after saving.
 */
export function NonverbalCalibrationBox() {
  const [consent, setConsent] = useState(loadConsent);
  const [stored, setStored] = useState(loadBaseline);
  const [message, setMessage] = useState<{ text: string; tone: 'ok' | 'bad' | '' } | null>(null);
  const { snap, attach, ensure, stop } = useAnalyzer('calibration', false);
  const running = snap?.phase === 'running';
  const loading = snap?.phase === 'loading';

  async function turnOn() {
    setMessage(null);
    const a = await ensure();
    if (!a) return;
    await a.start();
  }

  async function calibrate() {
    const a = await ensure();
    if (!a) return;
    setMessage({ text: '5초 동안 평소 자세로 화면을 봐 주세요…', tone: '' });
    const result = await a.calibrate();
    if (!result) {
      setMessage({ text: '얼굴과 어깨가 충분히 보이지 않았어요. 어깨까지 화면에 들어오게 앉은 뒤 다시 시도해 주세요.', tone: 'bad' });
      return;
    }
    setStored(loadBaseline());
    await stop();
    setMessage({ text: `기준 자세를 저장했어요 (얼굴 ${Math.round(result.faceRatio * 100)}%, 상체 ${Math.round(result.poseRatio * 100)}% 검출). 카메라를 껐어요.`, tone: 'ok' });
  }

  return (
    <div className="box full nv-box">
      <h3><Camera size={16} />카메라 기준 자세 <span className="tag">선택</span></h3>
      <p className="muted">평소처럼 화면을 바라보는 5초 동안 기준 자세를 측정해요. 면접 중 시선·자세·손 동작의 변화를 이 기준과 비교해요. 이 기기에 보관한 장면 이미지는 2일 뒤 자동 삭제됩니다.</p>
      <label className="nv-consent">
        <input type="checkbox" checked={consent} onChange={(e) => { setConsent(e.target.checked); saveConsent(e.target.checked); if (!e.target.checked) void stop(); }} />
        <span>면접 중 카메라 영상을 이 기기 안에서만 분석하고, 장면 이미지는 이 기기에만 저장하는 데 동의합니다. 전사·평가에도 동의하면 감지 시각과 유형을 회의 기록에 포함합니다.</span>
      </label>
      {consent && <>
        <p className="nv-note">Zoom 화면을 띄울 위치를 보며 평소처럼 앉아 주세요. 어깨까지 보이면 자세도 분석할 수 있어요.</p>
        <div className="nv-stage" ref={attach} hidden={!running && !loading} />
        <div className="nv-actions">
          {!running && <button type="button" className="btn ghost sm" disabled={loading} onClick={() => void turnOn()}>{loading ? '카메라 준비 중…' : '카메라 켜기'}</button>}
          {running && <button type="button" className="btn sm" disabled={snap?.calibrating} onClick={() => void calibrate()}>{snap?.calibrating ? '측정 중…' : '5초 기준 자세 저장'}</button>}
          {running && <button type="button" className="btn ghost sm" disabled={snap?.calibrating} onClick={() => void stop()}>카메라 끄기</button>}
        </div>
        {snap?.error && <p className="nv-note bad" role="alert">{snap.error}</p>}
        {message && <p className={`nv-note ${message.tone}`} role="status">{message.text}</p>}
        {!message && <p className="nv-note">{stored ? `저장된 기준 자세: ${ago(stored.savedAt)}` : '아직 저장된 기준 자세가 없어요. 없어도 면접은 진행되고, 회의 화면에서 맞출 수도 있어요.'}</p>}
      </>}
    </div>
  );
}
