import { useCallback, useEffect, useRef, useState } from 'react';
export function useMicTest() {
  const [state, setState] = useState<'idle' | 'recording' | 'ready'>('idle');
  const [level, setLevel] = useState(0), [audioUrl, setAudioUrl] = useState(''), [error, setError] = useState('');
  const resources = useRef<{ stream?: MediaStream; context?: AudioContext; recorder?: MediaRecorder; frame?: number; timer?: number; url?: string; generation: number }>({ generation: 0 });
  const stop = useCallback(() => {
    const r = resources.current; r.generation++;
    if (r.timer) clearTimeout(r.timer); if (r.frame) cancelAnimationFrame(r.frame);
    if (r.recorder?.state === 'recording') { r.recorder.onstop = null; r.recorder.stop(); }
    r.stream?.getTracks().forEach(track => track.stop()); if (r.context && r.context.state !== 'closed') void r.context.close();
    if (r.url) URL.revokeObjectURL(r.url); r.url = undefined;
  }, []);
  useEffect(() => stop, [stop]);
  const start = async () => {
    stop(); setAudioUrl(''); setError(''); const generation = resources.current.generation;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('이 브라우저에서 테스트 녹음을 지원하지 않습니다. 회의 앱에서 마이크를 확인해 주세요.');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (generation !== resources.current.generation) { stream.getTracks().forEach(track => track.stop()); return; }
      const context = new AudioContext(), analyser = context.createAnalyser(); analyser.fftSize = 256;
      context.createMediaStreamSource(stream).connect(analyser);
      const recorder = new MediaRecorder(stream), chunks: Blob[] = [], buffer = new Uint8Array(analyser.frequencyBinCount);
      Object.assign(resources.current, { stream, context, recorder });
      const sample = () => { if (generation !== resources.current.generation) return; analyser.getByteTimeDomainData(buffer); setLevel(Math.min(1, Math.sqrt(buffer.reduce((sum, v) => sum + ((v - 128) / 128) ** 2, 0) / buffer.length) * 5)); resources.current.frame = requestAnimationFrame(sample); };
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => {
        if (generation !== resources.current.generation) return;
        const url = URL.createObjectURL(new Blob(chunks, { type: recorder.mimeType })); resources.current.url = url;
        stream.getTracks().forEach(track => track.stop()); void context.close();
        if (resources.current.frame) cancelAnimationFrame(resources.current.frame);
        setAudioUrl(url); setState('ready'); setLevel(0);
      };
      setState('recording'); recorder.start(); sample();
      resources.current.timer = window.setTimeout(() => { if (generation === resources.current.generation && recorder.state === 'recording') recorder.stop(); }, 5000);
    } catch (problem) {
      stop(); setState('idle'); setError(problem instanceof DOMException && problem.name === 'NotAllowedError' ? '마이크 권한이 거부되었습니다. 브라우저의 사이트 설정에서 허용하거나 회의 앱에서 직접 확인해 주세요.' : problem instanceof Error ? problem.message : '마이크를 확인하지 못했습니다.');
    }
  };
  return { state, level, audioUrl, error, start };
}
