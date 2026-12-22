import type { AudioMeasurements } from '../shared/analysis';
import { TavusError } from './tavus';

/** Accept only the bounded, mono PCM16 WAV format produced by our browser capture. */
export function measureWav(bytes: Uint8Array): AudioMeasurements {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (start: number) => String.fromCharCode(...bytes.subarray(start, start + 4));
  const bad = () => { throw new TavusError('지원하는 16-bit mono WAV 오디오가 아닙니다.', 400); };
  if (bytes.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || tag(12) !== 'fmt ' || view.getUint32(16, true) !== 16 || view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 1 || view.getUint16(34, true) !== 16 || tag(36) !== 'data') bad();
  const rate = view.getUint32(24, true), size = view.getUint32(40, true), count = size / 2;
  if (rate < 16000 || rate > 48000 || !size || size % 2 || size + 44 !== bytes.length || view.getUint32(4, true) !== bytes.length - 8 || view.getUint32(28, true) !== rate * 2 || view.getUint16(32, true) !== 2 || count / rate > 8) bad();
  const block = Math.round(rate * .02), threshold = .015;
  let energy = 0, clipped = 0, voiced = 0, silence = 0, longest = 0, leading = 0, heard = false;
  for (let start = 0; start < count; start += block) {
    const end = Math.min(count, start + block); let sum = 0;
    for (let i = start; i < end; i++) { const value = view.getInt16(44 + i * 2, true) / 32768; sum += value * value; if (Math.abs(value) >= .99) clipped++; }
    energy += sum;
    if (Math.sqrt(sum / (end - start)) >= threshold) { voiced += end - start; silence = 0; heard = true; }
    else { silence += end - start; longest = Math.max(longest, silence); if (!heard) leading = silence; }
  }
  const ms = (samples: number) => Math.round(samples * 1000 / rate);
  return { durationMs: ms(count), voicedMs: ms(voiced), rmsDbfs: 10 * Math.log10(Math.max(energy / count, 1e-12)),
    clippingFraction: clipped / count, longestSilenceMs: ms(longest), leadingSilenceMs: ms(leading), trailingSilenceMs: ms(silence) };
}
