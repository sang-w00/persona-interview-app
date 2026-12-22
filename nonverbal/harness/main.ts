import { CALIBRATION, RUBRIC_VERSION, RULES } from '../src/config/rubric.config';
import { drawOverlay } from '../src/capture/overlay';
import { computeBaseline, defaultBaseline, deltas, type Baseline } from '../src/engine/baseline';
import { RuleEngine } from '../src/engine/ruleEngine';
import { computeFeatures, HEAD_YAW_SIGN, type FeatureVector } from '../src/features';
import { createLandmarkers, localAssets, MODEL_VERSIONS, type Landmarkers } from '../src/models/landmarkers';
import { nowEpochMs } from '../src/time';

// ---- DOM ----
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const video = $<HTMLVideoElement>('video');
const canvas = $<HTMLCanvasElement>('overlay');
const ctx = canvas.getContext('2d')!;
const stage = $<HTMLDivElement>('stage');
const statusEl = $<HTMLDivElement>('status');
const logEl = $<HTMLDivElement>('log');
const btn = {
  cam: $<HTMLButtonElement>('btnCam'),
  calib: $<HTMLButtonElement>('btnCalib'),
  pip: $<HTMLButtonElement>('btnPip'),
  mirror: $<HTMLButtonElement>('btnMirror'),
  exp: $<HTMLButtonElement>('btnExport'),
  stop: $<HTMLButtonElement>('btnStop'),
};
const fileInput = $<HTMLInputElement>('file');

// State
let landmarkers: Landmarkers | null = null;
let stream: MediaStream | null = null;
let running = false;
let baseline: Baseline | null = null;
let calibUntil = 0;
let calibSamples: FeatureVector[] = [];
let loopTicks: number[] = [];
let lastFv: FeatureVector | null = null;
const startedAt = nowEpochMs();
const samples: ReturnType<typeof compact>[] = [];
const spikeLog: { tMs: number; visibility: DocumentVisibilityState; pip: boolean; loopHz: number; face: number; pose: number; hand: number }[] = [];
const signWindow: { nose: number; yaw: number }[] = [];
let pipWindow: Window | null = null;
const engine = new RuleEngine(defaultBaseline());

const assetBase = `${import.meta.env.BASE_URL}mediapipe/`;

function setStatus(text: string) { statusEl.textContent = text; }
function log(line: string) {
  logEl.textContent = `${new Date().toLocaleTimeString()} ${line}\n${logEl.textContent}`.slice(0, 8000);
}

// Start and stop
async function ensureModels() {
  if (landmarkers) return landmarkers;
  setStatus('모델 로딩…');
  // Force CPU execution with ?delegate=CPU for headless runs and GPU comparisons.
  const delegate = new URLSearchParams(location.search).get('delegate') === 'CPU' ? 'CPU' : 'GPU';
  landmarkers = await createLandmarkers({ assets: localAssets(assetBase), delegate });
  log(`모델 준비 완료 (delegate=${landmarkers.stats().delegate})`);
  return landmarkers;
}

async function startCamera() {
  try {
    await ensureModels();
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: 'user' }, audio: false });
    video.srcObject = stream;
    await video.play();
    begin('카메라');
  } catch (error) {
    setStatus('카메라/모델 오류');
    log(`오류: ${(error as Error).message}`);
  }
}

async function startFile(file: File) {
  await ensureModels();
  stopStream();
  video.srcObject = null;
  video.src = URL.createObjectURL(file);
  video.loop = false;
  await video.play();
  begin(`파일 ${file.name}`);
}

function begin(source: string) {
  running = true;
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  for (const b of [btn.calib, btn.pip, btn.exp, btn.stop]) b.disabled = false;
  log(`시작: ${source} ${video.videoWidth}x${video.videoHeight}`);
  schedule();
}

function stopStream() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

function stop() {
  running = false;
  stopStream();
  video.pause();
  setStatus('중지됨');
  btn.stop.disabled = true;
}

// Frame loop
type RVFC = (cb: () => void) => number;
function schedule() {
  if (!running) return;
  const rvfc = (video as HTMLVideoElement & { requestVideoFrameCallback?: RVFC }).requestVideoFrameCallback;
  if (rvfc) rvfc.call(video, tick);
  else requestAnimationFrame(tick);
}

function tick() {
  if (!running || !landmarkers) return;
  if (video.ended) { stop(); log('영상 끝'); return; }
  const obs = landmarkers.process(video);
  const fv = computeFeatures(obs);
  lastFv = fv;
  loopTicks.push(fv.tMs);

  if (canvas.width !== obs.width && obs.width) { canvas.width = obs.width; canvas.height = obs.height; }
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const d = baseline ? deltas(fv, baseline) : {};
  drawOverlay(ctx, obs, fv, {
    gaze: Math.abs(d.gazeYawDeg ?? 0) > RULES.gaze_away.thresholds.yawDeg,
    shoulders: Math.abs(d.shoulderAngleDeg ?? 0) > RULES.body_lean_lateral.thresholds.shoulderAngleDeg,
    handIndices: fv.handFace?.hands.filter((h) => h.contact).map((h) => h.handIndex),
  });

  if (calibUntil) {
    calibSamples.push(fv);
    if (fv.tMs >= calibUntil) finishCalibration();
  }
  if (fv.face?.head) {
    signWindow.push({ nose: fv.face.noseOffsetX, yaw: HEAD_YAW_SIGN * fv.face.head.yawDeg });
    if (signWindow.length > 150) signWindow.shift();
  }
  for (const emit of engine.push(fv)) {
    const e = emit.event;
    const detail = [e.direction, e.subtype].filter(Boolean).join('/');
    log(`이벤트 ${emit.type === 'closed' ? '종료' : emit.type === 'merged' ? '병합' : '확정'}: ${RULES[e.ruleId].label}${detail ? ` (${detail})` : ''} ${((e.endMs - e.startMs) / 1000).toFixed(1)}초 ${e.severity}`);
  }
  samples.push(compact(fv));
  schedule();
}

// Calibration
function startCalibration() {
  calibSamples = [];
  calibUntil = nowEpochMs() + CALIBRATION.durationMs;
  setStatus('캘리브레이션: 화면 속 면접관 자리를 보며 편하게 앉아 주세요');
}

function finishCalibration() {
  calibUntil = 0;
  const result = computeBaseline(calibSamples);
  if (!result) {
    log(`캘리브레이션 실패: 검출률 부족 (표본 ${calibSamples.length})`);
    setStatus('캘리브레이션 실패 — 다시 시도');
    return;
  }
  baseline = result;
  engine.setBaseline(result);
  log(`기준선 확보: face ${(result.faceRatio * 100).toFixed(0)}%, pose ${(result.poseRatio * 100).toFixed(0)}%, 표본 ${result.sampleCount}`);
}

// Picture in picture keeps the preview visible behind the meeting window.
interface DocumentPiP { requestWindow(opts: { width: number; height: number }): Promise<Window> }
async function openPip() {
  const dpip = (window as Window & { documentPictureInPicture?: DocumentPiP }).documentPictureInPicture;
  if (!dpip) { log('Document PiP 미지원 브라우저 (Chrome/Edge 116+ 필요)'); return; }
  if (pipWindow) return;
  const home = stage.parentElement!;
  pipWindow = await dpip.requestWindow({ width: 360, height: 300 });
  for (const style of document.querySelectorAll('style')) pipWindow.document.head.append(style.cloneNode(true));
  pipWindow.document.body.style.margin = '0';
  pipWindow.document.body.append(stage);
  log('PiP 열림 — 이제 Zoom 창을 앞으로 가져와 로그의 loopHz를 확인하세요');
  pipWindow.addEventListener('pagehide', () => {
    home.prepend(stage);
    pipWindow = null;
    log('PiP 닫힘');
  });
}

// Refresh diagnostics and record spikes once per second.
setInterval(() => {
  const now = nowEpochMs();
  loopTicks = loopTicks.filter((t) => now - t <= 1000);
  if (!landmarkers || !running) return;
  const s = landmarkers.stats();
  spikeLog.push({ tMs: now, visibility: document.visibilityState, pip: !!pipWindow, loopHz: loopTicks.length, face: s.hz.face, pose: s.hz.pose, hand: s.hz.hand });
  if (!calibUntil) setStatus(`${document.visibilityState}${pipWindow ? ' · PiP' : ''} · loop ${loopTicks.length}Hz · ${s.delegate}`);
  if (document.visibilityState === 'hidden' || loopTicks.length < 5) log(`loop ${loopTicks.length}Hz, face ${s.hz.face}, pose ${s.hz.pose}, hand ${s.hz.hand}, ${document.visibilityState}${pipWindow ? ', PiP' : ''}`);
  renderPanels(s);
}, 1000);

const fmt = (v: number | undefined, digits = 1) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '—');
const row = (k: string, v: string, cls = '') => `<tr><td>${k}</td><td class="${cls}">${v}</td></tr>`;

function renderPanels(s: ReturnType<Landmarkers['stats']>) {
  $('models').innerHTML = [
    row('delegate', s.delegate),
    row('loop', `${loopTicks.length} Hz`, loopTicks.length < 5 ? 'warn' : ''),
    ...(['face', 'pose', 'hand'] as const).map((k) => row(k, `${s.hz[k]} Hz · ${fmt(s.lastInferMs[k])} ms`)),
  ].join('');

  const fv = lastFv;
  if (!fv) return;
  const f = fv.face, p = fv.posture;
  $('features').innerHTML = [
    row('face / pose / hands', `${fv.faceDetected ?? '—'} / ${fv.poseDetected ?? '—'} / ${fv.handsVisible ?? '—'}`),
    row('head yaw·pitch·roll', `${fmt(f?.head?.yawDeg)} · ${fmt(f?.head?.pitchDeg)} · ${fmt(f?.head?.rollDeg)}`),
    row('eye-line roll', fmt(f?.eyeLineRollDeg)),
    row('iris offX·offY', `${fmt(f?.eye?.offX, 2)} · ${fmt(f?.eye?.offY, 2)}`),
    row('gaze yaw·pitch(아래+)', `${fmt(f?.gaze.yawDeg)} · ${fmt(f?.gaze.pitchDeg)}`),
    row('face outside frame', fmt(f?.outsideFrameRatio, 2)),
    row('inter-pupil', fmt(f?.interPupilRatio, 3)),
    row('shoulder angle', fmt(p?.shoulderAngleDeg)),
    row('shoulder midX·width', `${fmt(p?.midX, 2)} · ${fmt(p?.shoulderWidthRatio, 2)}`),
    row('nose-shoulder', fmt(p?.noseShoulderRatio, 2)),
    row('hand-face', fv.handFace ? `${fv.handFace.contact ? `${fv.handFace.handsInContact}손 ${fv.handFace.subtype}` : '없음'} (${fv.handFace.hands.map((h) => h.pointsInside).join('/')})` : '—', fv.handFace?.contact ? 'warn' : ''),
    row('smile·blink', `${fmt(f?.smile, 2)} · ${fmt(f?.blink, 2)}`),
  ].join('');

  if (!baseline) {
    $('deltas').innerHTML = row('기준선', '캘리브레이션 필요', 'muted');
  } else {
    const d = deltas(fv, baseline), b = baseline.values;
    const T = (id: keyof typeof RULES) => RULES[id].thresholds;
    const midShift = d.shoulderMidX !== undefined && b.shoulderWidthRatio ? Math.abs(d.shoulderMidX) / b.shoulderWidthRatio : undefined;
    const noseDrop = d.noseShoulderRatio !== undefined ? -d.noseShoulderRatio / b.noseShoulderRatio : undefined;
    const pupilGrow = d.interPupilRatio !== undefined ? d.interPupilRatio / b.interPupilRatio : undefined;
    const over = (cond: boolean) => (cond ? 'warn' : 'ok');
    $('deltas').innerHTML = [
      row('R1 Δgaze yaw', fmt(d.gazeYawDeg), over(Math.abs(d.gazeYawDeg ?? 0) > T('gaze_away').yawDeg)),
      row('R1 Δgaze pitch(아래+)', fmt(d.gazePitchDeg), over((d.gazePitchDeg ?? 0) > T('gaze_away').pitchDownDeg || (d.gazePitchDeg ?? 0) < -T('gaze_away').pitchUpDeg)),
      row('R2 outside frame', fmt(f?.outsideFrameRatio, 2), over(fv.faceDetected === false || (f?.outsideFrameRatio ?? 0) > T('face_out_of_frame').outsideAreaRatio)),
      row('R3 hand-face', fv.handFace?.contact ? `${fv.handFace.handsInContact === 2 ? '양손 ' : ''}${fv.handFace.subtype ?? ''}` : '없음', over(!!fv.handFace?.contact)),
      row('R4 Δroll', fmt(d.headRollDeg), over(Math.abs(d.headRollDeg ?? 0) > T('head_tilt').rollDeg)),
      row('R5 Δshoulder angle', fmt(d.shoulderAngleDeg), over(Math.abs(d.shoulderAngleDeg ?? 0) > T('body_lean_lateral').shoulderAngleDeg)),
      row('R5 mid shift / width', fmt(midShift, 2), over((midShift ?? 0) > T('body_lean_lateral').midpointShiftShoulderWidthRatio)),
      row('R6 nose-shoulder drop', fmt(noseDrop, 2), over((noseDrop ?? 0) > T('slouch_or_too_close').noseShoulderDropRatio)),
      row('R6 inter-pupil grow', fmt(pupilGrow, 2), over((pupilGrow ?? 0) > T('slouch_or_too_close').interPupilGrowRatio)),
    ].join('');
  }

  const r = pearson(signWindow.map((x) => x.nose), signWindow.map((x) => x.yaw));
  $('sign').innerHTML = [
    row('표본', String(signWindow.length)),
    row('corr(noseOffsetX, yaw·sign)', fmt(r, 2), Number.isFinite(r) && Math.abs(r) > 0.6 ? (r > 0 ? 'ok' : 'warn') : 'muted'),
  ].join('');
}

function pearson(a: number[], b: number[]) {
  const n = a.length;
  if (n < 20) return NaN;
  const ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return num / Math.sqrt(da * db);
}

// Export measurements only.
function compact(fv: FeatureVector) {
  const f = fv.face, p = fv.posture;
  const r = (v: number | undefined, k = 100) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * k) / k : null);
  return {
    t: Math.round(fv.tMs),
    fd: fv.faceDetected ?? null, pd: fv.poseDetected ?? null, hv: fv.handsVisible ?? null,
    hy: r(f?.head?.yawDeg), hp: r(f?.head?.pitchDeg), hr: r(f?.head?.rollDeg),
    gy: r(f?.gaze.yawDeg), gp: r(f?.gaze.pitchDeg), nx: r(f?.noseOffsetX, 1000),
    of: r(f?.outsideFrameRatio, 1000), ip: r(f?.interPupilRatio, 10000),
    sa: r(p?.shoulderAngleDeg), mx: r(p?.midX, 1000), sw: r(p?.shoulderWidthRatio, 1000), ns: r(p?.noseShoulderRatio, 1000), sv: r(p?.minVisibility),
    hf: fv.handFace?.contact ? fv.handFace.subtype ?? 'contact' : null, hc: fv.handFace?.handsInContact ?? null,
    sm: r(f?.smile), bl: r(f?.blink),
  };
}

function exportJson() {
  const data = {
    kind: 'nonverbal-harness-export',
    rubricVersion: RUBRIC_VERSION,
    modelVersions: MODEL_VERSIONS,
    userAgent: navigator.userAgent,
    startedAt,
    exportedAt: nowEpochMs(),
    baseline,
    spikeLog,
    events: engine.events,
    sampleKeys: 't=epoch ms, fd/pd=face/pose detected, hv=hands, hy/hp/hr=head deg, gy/gp=gaze deg(pitch 아래+), nx=noseOffsetX, of=face outside ratio, ip=inter-pupil, sa=shoulder deg, mx=mid x, sw=shoulder width, ns=nose-shoulder, sv=shoulder vis, hf=hand-face subtype, hc=hands in contact, sm=smile, bl=blink',
    samples,
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `nonverbal-harness-${new Date(startedAt).toISOString().replace(/[:.]/g, '-')}.json` });
  a.click();
  URL.revokeObjectURL(url);
}

// Event handlers
btn.cam.onclick = () => void startCamera();
fileInput.onchange = () => { const file = fileInput.files?.[0]; if (file) void startFile(file); };
btn.calib.onclick = startCalibration;
btn.pip.onclick = () => void openPip();
btn.mirror.onclick = () => stage.classList.toggle('mirror');
btn.exp.onclick = exportJson;
btn.stop.onclick = stop;
document.addEventListener('visibilitychange', () => log(`visibility → ${document.visibilityState}`));
