import { useEffect, useRef, useState } from 'react';
import { Video, Square } from 'lucide-react';

/** Future model adapter. Frames stay on device and are closed after this callback returns. */
export interface VideoFrameSink { process(frame: ImageBitmap, capturedAtMs: number): Promise<void> }
export function VideoPreview({ consent, sink }: { consent: boolean; sink?: VideoFrameSink }) {
  const video = useRef<HTMLVideoElement>(null), stream = useRef<MediaStream | null>(null), mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const [active, setActive] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [frames, setFrames] = useState(0);
  function stop() { clearInterval(timer.current); stream.current?.getTracks().forEach(t => t.stop()); stream.current = null; if (video.current) video.current.srcObject = null; if (mounted.current) setActive(false); }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; clearInterval(timer.current); stream.current?.getTracks().forEach(t => t.stop()); }; }, []);
  async function start() {
    setBusy(true); setError('');
    try {
      const media = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 360 } }, audio: false });
      if (!mounted.current) { media.getTracks().forEach(t => t.stop()); return; }
      stream.current = media; if (video.current) { video.current.srcObject = media; await video.current.play(); }
      media.getVideoTracks()[0].onended = stop; setActive(true); setFrames(0);
      let processing = false;
      timer.current = setInterval(async () => {
        if (processing || !video.current || video.current.readyState < 2) return;
        processing = true; let frame: ImageBitmap | undefined;
        try {
          frame = await createImageBitmap(video.current);
          if (sink) await sink.process(frame, performance.now());
          if (mounted.current) setFrames(n => n + 1);
        } catch { if (mounted.current) setError('카메라 프레임을 처리하지 못했습니다.'); }
        finally { frame?.close(); processing = false; }
      }, 1000);
    } catch { stop(); if (mounted.current) setError('카메라 권한과 다른 앱의 카메라 사용 상태를 확인해 주세요.'); }
    finally { if (mounted.current) setBusy(false); }
  }
  return <section className="analysis-video"><div><h3>영상 입력</h3><span className="tag">카메라 확인용 미리보기 · 분석은 회의 화면 "비언어 분석"</span></div><video ref={video} muted playsInline aria-label="내 카메라 미리보기" hidden={!active} /><p>1초마다 프레임 인터페이스를 확인합니다. 영상·프레임은 업로드하거나 저장하지 않습니다.</p><button className="btn ghost sm" disabled={busy || (!active && !consent)} onClick={() => active ? stop() : void start()}>{active ? <Square size={13} /> : <Video size={14} />}{active ? '카메라 중지' : '카메라 미리보기'}</button>{active && <small>확인한 프레임 {frames}개 · 표정·시선 평가는 제공하지 않음</small>}{error && <p role="alert" className="inline-error">{error}</p>}</section>;
}
