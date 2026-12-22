import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Optional on-disk copy of candidate microphone chunks (settings.keepAnswerAudio) so an omni audio LLM can listen to whole answers.
 * Files live under DATA_DIR/audio/<meeting>/, mode 0600, and are removed with the meeting. Nothing here is uploaded anywhere else.
 */
const root = () => resolve(process.env.DATA_DIR || '.data', 'audio');
const safe = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, '_');
const pathOf = (meetingId: string, chunkId: string) => join(root(), safe(meetingId), `${safe(chunkId)}.wav`);

export function saveChunkAudio(meetingId: string, chunkId: string, bytes: Uint8Array) {
  const dir = join(root(), safe(meetingId));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = pathOf(meetingId, chunkId);
  writeFileSync(path, bytes, { mode: 0o600 });
  chmodSync(path, 0o600);
}
export function readChunkAudio(meetingId: string, chunkId: string): Buffer | undefined {
  try { return readFileSync(pathOf(meetingId, chunkId)); } catch { return undefined; }
}
export const hasChunkAudio = (meetingId: string, chunkId: string) => existsSync(pathOf(meetingId, chunkId));
export function deleteMeetingAudio(meetingId: string) {
  rmSync(join(root(), safe(meetingId)), { recursive: true, force: true });
}

interface WavLayout { channels: number; sampleRate: number; bitsPerSample: number; dataOffset: number; dataLength: number }
function layout(buffer: Buffer): WavLayout | undefined {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return undefined;
  let offset = 12, format: Omit<WavLayout, 'dataOffset' | 'dataLength'> | undefined;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4), size = buffer.readUInt32LE(offset + 4), body = offset + 8;
    if (id === 'fmt ' && body + 16 <= buffer.length) {
      if (buffer.readUInt16LE(body) !== 1) return undefined;  // PCM only
      format = { channels: buffer.readUInt16LE(body + 2), sampleRate: buffer.readUInt32LE(body + 4), bitsPerSample: buffer.readUInt16LE(body + 14) };
    } else if (id === 'data' && format) {
      return { ...format, dataOffset: body, dataLength: Math.min(size, buffer.length - body) };
    }
    offset = body + size + (size % 2);
  }
  return undefined;
}
function header(dataLength: number, f: Pick<WavLayout, 'channels' | 'sampleRate' | 'bitsPerSample'>): Buffer {
  const b = Buffer.alloc(44), blockAlign = f.channels * f.bitsPerSample / 8;
  b.write('RIFF', 0); b.writeUInt32LE(36 + dataLength, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(f.channels, 22); b.writeUInt32LE(f.sampleRate, 24); b.writeUInt32LE(f.sampleRate * blockAlign, 28);
  b.writeUInt16LE(blockAlign, 32); b.writeUInt16LE(f.bitsPerSample, 34); b.write('data', 36); b.writeUInt32LE(dataLength, 40);
  return b;
}
/**
 * Joins PCM WAV chunks of one answer into a single WAV (first chunk's format; chunks with another format are skipped), inserting
 * `gapMs` of silence between chunks and cutting at `maxSeconds`. Returns undefined when nothing usable was given.
 */
export function concatWav(chunks: { bytes: Buffer; gapMs?: number }[], maxSeconds: number): { wav: Buffer; seconds: number; truncated: boolean } | undefined {
  const parts: Buffer[] = []; let format: WavLayout | undefined, total = 0, truncated = false;
  for (const chunk of chunks) {
    const l = layout(chunk.bytes);
    if (!l) continue;
    if (!format) format = l;
    else if (l.channels !== format.channels || l.sampleRate !== format.sampleRate || l.bitsPerSample !== format.bitsPerSample) continue;
    const bytesPerSecond = format.sampleRate * format.channels * format.bitsPerSample / 8, limit = Math.floor(maxSeconds * bytesPerSecond);
    if (parts.length && chunk.gapMs) {
      const gap = Math.min(Math.round(chunk.gapMs / 1000 * bytesPerSecond), bytesPerSecond) & ~(format.channels * format.bitsPerSample / 8 - 1);
      if (total + gap < limit) { parts.push(Buffer.alloc(gap)); total += gap; }
    }
    let data = chunk.bytes.subarray(l.dataOffset, l.dataOffset + l.dataLength);
    if (total + data.length > limit) { data = data.subarray(0, Math.max(0, limit - total)); truncated = true; }
    if (data.length) { parts.push(data); total += data.length; }
    if (truncated) break;
  }
  if (!format || !total) return undefined;
  const seconds = total / (format.sampleRate * format.channels * format.bitsPerSample / 8);
  return { wav: Buffer.concat([header(total, format), ...parts]), seconds: Math.round(seconds * 10) / 10, truncated };
}
