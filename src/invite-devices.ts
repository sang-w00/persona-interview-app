import type { Landmarkers } from '../nonverbal/src/models/landmarkers';
import { appAssets } from '../nonverbal/src/react/useAnalyzer';
import { frontendAssetUrl } from './api';
/** Tracks are acquired together before the paid invitation, then handed to the two recorders once. */
export class InviteDevices {
  private context?: AudioContext;
  private models?: Landmarkers;
  private closed = false;
  private constructor(private stream: MediaStream) {}
  static async open() {
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode)
      throw new Error('마이크와 카메라를 사용할 수 있는 브라우저에서 열어 주세요.');
    const context = new AudioContext({ sampleRate: 24000 });
    void context.resume().catch(() => {});
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
      });
    } catch {
      void context.close().catch(() => {});
      throw new Error('초대를 보내려면 이 사이트의 카메라와 마이크 접근을 허용해 주세요. 다른 앱이 장치를 사용 중이면 닫고 다시 시도해 주세요.');
    }
    const devices = new InviteDevices(stream);
    devices.context = context;
    if (!devices.ready) { devices.close(); throw new Error('카메라와 마이크 연결을 확인한 뒤 다시 초대해 주세요.'); }
    return devices;
  }
  async prepare() {
    const context = this.context;
    if (!context || this.closed) throw new Error('장치 준비가 취소됐어요.');
    try {
      const prepareAudio = async () => {
        try {
          await Promise.all([
            context.resume(),
            context.audioWorklet.addModule(frontendAssetUrl('interview-audio.worklet.js')),
          ]);
        } catch {
          throw new Error('음성 분석을 시작하지 못해 초대를 보내지 않았어요. 브라우저에서 소리 재생을 허용하고 새로고침해 주세요.');
        }
      };
      const prepareVideo = async () => {
        const { createLandmarkers } = await import('../nonverbal/src/models/landmarkers').catch(() => {
          throw new Error('영상 분석 파일을 불러오지 못해 초대를 보내지 않았어요. 페이지를 새로고침한 뒤 다시 초대해 주세요.');
        });
        if (this.closed) return;
        const models = await createLandmarkers({ assets: appAssets() }).catch(() => {
          throw new Error('영상 분석 모델을 시작하지 못해 초대를 보내지 않았어요. 인터넷 연결을 확인한 뒤 최신 Chrome에서 다시 시도해 주세요.');
        });
        if (this.closed) models.close(); else this.models = models;
      };
      await Promise.all([prepareAudio(), prepareVideo()]);
    } catch (error) {
      this.close();
      throw error;
    }
  }
  takeContext() { const value = this.context; this.context = undefined; return value; }
  takeModels() { const value = this.models; this.models = undefined; return value; }
  get ready() {
    return ['audio', 'video'].every(kind => this.stream.getTracks().some(track => track.kind === kind && track.readyState === 'live'));
  }
  take(kind: 'audio' | 'video') {
    const track = this.stream.getTracks().find(item => item.kind === kind);
    if (!track) return undefined;
    this.stream.removeTrack(track);
    return new MediaStream([track]);
  }
  close() {
    this.closed = true;
    this.models?.close(); this.models = undefined;
    if (this.context && this.context.state !== 'closed') void this.context.close().catch(() => {});
    this.context = undefined;
    this.stream.getTracks().forEach(track => { track.stop(); this.stream.removeTrack(track); });
  }
}
