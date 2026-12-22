import { mediaClockId, nowEpochMs } from '../nonverbal/src/time';
import type { AudioChunk, AudioSource, CaptureMode, CaptureSession } from '../shared/analysis';
import { frontendAssetUrl } from './api';

export type AnalysisApi = <T>(path: string, init?: RequestInit) => Promise<T>;

interface PendingAudio { blob: Blob; source: AudioSource; sequence: number; offsetMs: number }
export function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2), view = new DataView(buffer);
  const text = (at: number, value: string) => [...value].forEach((v, i) => view.setUint8(at + i, v.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true); text(8, 'WAVE'); text(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  samples.forEach((value, i) => view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, value)) * (value < 0 ? 32768 : 32767)), true));
  return new Blob([buffer], { type: 'audio/wav' });
}

export class InterviewCapture {
  private streams: MediaStream[] = [];
  private context?: AudioContext;
  private nodes: AudioWorkletNode[] = [];
  private tasks = new Set<Promise<void>>();
  private queues: Partial<Record<AudioSource, Promise<void>>> = {};
  private failed: PendingAudio[] = [];
  private session?: CaptureSession;
  private closing?: Promise<void>;
  private disposed = false;
  private finished = false;
  constructor(private meetingId: string, private api: AnalysisApi, private changed: () => void, private problem: (message: string) => void, private mode: CaptureMode = 'microphone') {}
  get failedCount() { return this.failed.length; }
  get isFinished() { return this.finished; }
  private base() { return `/meetings/${this.meetingId}/analysis`; }

  async start(preparedMic?: MediaStream, preparedContext?: AudioContext): Promise<void> {
    if (preparedMic) this.streams.push(preparedMic);
    this.context = preparedContext;
    const withTab = this.mode === 'microphone_and_tab';
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode || (withTab && !navigator.mediaDevices.getDisplayMedia)) throw new Error('데스크톱 Chrome 또는 Edge의 localhost/HTTPS에서 열어 주세요.');
      let tab: MediaStream | undefined;
      if (withTab) {
        // Must be the first awaited browser operation: display selection requires a user gesture.
        tab = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }); this.streams.push(tab);
        if (this.disposed) { tab.getTracks().forEach(t => t.stop()); throw new Error('음성 수집 시작이 취소되었습니다.'); }
        if (!tab.getAudioTracks().length) throw new Error('회의 브라우저 탭을 선택하고 ‘탭 오디오 공유’를 켜 주세요. 이 환경에서는 선택한 화면의 소리를 받을 수 없습니다.');
      }
      // Default mode: only the candidate's microphone. Interviewer questions come from the Tavus transcript, so Zoom can be the desktop app.
      const mic = preparedMic ?? await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 }, video: false });
      if (!preparedMic) this.streams.push(mic);
      if (this.disposed) { mic.getTracks().forEach(t => t.stop()); throw new Error('음성 수집 시작이 취소되었습니다.'); }
      this.session = await this.api<CaptureSession>(`${this.base()}/captures`, { method: 'POST', body: JSON.stringify({ captureId: crypto.randomUUID(), consent: true, clock: { id: mediaClockId(), clientEpochMs: Math.round(nowEpochMs()) } }) });
      if (this.disposed) { await this.api(`${this.base()}/captures/${this.session.id}/stop`, { method: 'POST', body: '{}' }); throw new Error('음성 수집 시작이 취소되었습니다.'); }
      const origin = this.session.clock?.clientEpochMs ?? nowEpochMs();
      const context = preparedContext ?? new AudioContext({ sampleRate: 24000 }); this.context = context;

      if (!preparedContext) await context.audioWorklet.addModule(frontendAssetUrl('interview-audio.worklet.js'));
      if (this.disposed) throw new Error('음성 수집 시작이 취소되었습니다.');
      const gain = context.createGain(); gain.gain.value = 0; gain.connect(context.destination);
      const inputs: [AudioSource, MediaStream][] = tab ? [['meeting_audio', tab], ['microphone', mic]] : [['microphone', mic]];
      for (const [source, stream] of inputs) {
        const node = new AudioWorkletNode(context, 'interview-audio', { channelCount: 1, channelCountMode: 'explicit' });
        let sequence = 0;
        node.port.onmessage = (event: MessageEvent<{ type: string; samples: Float32Array; startFrame: number }>) => {
          if (event.data.type !== 'audio') return;
          // The worklet sample clock pauses when the audio device is suspended; anchor each delivered buffer anew.
          const offsetBase = nowEpochMs() - origin - context.currentTime * 1000;
          const pending: PendingAudio = { source, sequence: sequence++, offsetMs: Math.max(0, Math.round(offsetBase + event.data.startFrame * 1000 / context.sampleRate)), blob: encodeWav(event.data.samples, context.sampleRate) };
          if (this.tasks.size >= 16) { this.failed.push(pending); this.problem('전사가 입력 속도를 따라가지 못해 수집을 중지합니다. 미전사 구간을 확인해 주세요.'); void this.stop(); return; }
          const task = (this.queues[source] || Promise.resolve()).then(() => this.send(pending)).catch(error => {
            this.failed.push(pending); this.problem((error as Error).message);
            if (this.failed.length >= 16) { this.problem('미전사 음성이 누적되어 수집을 중지합니다. 이 탭에서 재시도하거나 누락 구간으로 남겨 주세요.'); void this.stop(); }
          }).finally(() => { this.tasks.delete(task); this.changed(); });
          this.tasks.add(task); this.queues[source] = task;
        };
        this.nodes.push(node);
        context.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(node); node.connect(gain);
      }
      for (const stream of this.streams) for (const track of stream.getTracks()) track.onended = () => {
        if (!this.closing) { this.problem('공유 또는 마이크가 종료되어 음성 수집을 중지했습니다.'); void this.stop(); }
      };
      await context.resume();
      if (this.disposed) throw new Error('음성 수집이 종료되었습니다.');
    } catch (error) { await this.stop(); throw error; }
  }
  private async send(item: PendingAudio, retry = false) {
    if (!this.session) return;
    const query = new URLSearchParams({ source: item.source, sequence: String(item.sequence), offsetMs: String(item.offsetMs), ...(retry ? { retry: '1' } : {}) });
    const result = await this.api<AudioChunk>(`${this.base()}/captures/${this.session.id}/audio?${query}`, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: item.blob });
    if (result.status !== 'completed') throw new Error('전사 완료를 확인하지 못했습니다. 해당 음성 구간을 재시도해 주세요.');
  }
  async retry() {
    const failed = this.failed; this.failed = [];
    for (const item of failed) { try { await this.send(item, true); } catch (error) { this.failed.push(item); this.problem((error as Error).message); } }
    this.changed();
  }
  stop(): Promise<void> {
    this.disposed = true;
    if (this.closing) return this.closing;
    this.closing = this.finish(); return this.closing;
  }
  private async finish() {
    for (const stream of this.streams) for (const track of stream.getTracks()) track.onended = null;
    // Flush the last speech fragment before stopping input and draining upload queues.
    if (this.context?.state === 'running') await Promise.all(this.nodes.map(node => new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); node.port.removeEventListener('message', listener); resolve(); };
      const listener = (event: MessageEvent) => { if (event.data.type === 'flushed') done(); };
      const timer = window.setTimeout(done, 750); node.port.addEventListener('message', listener); node.port.postMessage('flush');
    })));
    this.streams.forEach(stream => stream.getTracks().forEach(track => track.stop()));
    this.nodes.forEach(node => node.disconnect());
    if (this.context && this.context.state !== 'closed') await this.context.close();
    await Promise.allSettled([...this.tasks]);
    if (this.session) {
      try { await this.api(`${this.base()}/captures/${this.session.id}/stop`, { method: 'POST', body: '{}' }); }
      catch { this.problem('수집 종료 상태를 저장하지 못했습니다. ‘이전 수집 닫기’로 정리해 주세요.'); }
    }
    this.finished = true;
    this.changed();
  }
}
