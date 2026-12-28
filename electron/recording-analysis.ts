import { runMediaProcess } from './media-process.ts';
import { activityRanges, silenceRanges } from '../src/shared/recording-silence.ts';

// FFmpeg emits bitexact stereo PCM WAV. Keep only the louder channel's RMS per 20 ms.
export async function analyzeRecording(binary: string, path: string, duration: number, db: number, minimum: number, signal?: AbortSignal) {
  if (!Number.isFinite(db) || db < -60 || db > -20 || !Number.isSafeInteger(minimum) || minimum < 400 || minimum > 3000) throw Error('静音检测参数无效');
  const windows = new Float32Array(Math.ceil(duration / 20));
  const block = 320 * 4;
  let pending = Buffer.alloc(0), count = 0, header = true;
  function consume(data: Buffer) {
    const bytes = pending.length ? Buffer.concat([pending, data]) : data;
    let offset = 0;
    if (header) {
      if (bytes.length < 44) { pending = Buffer.from(bytes); return; }
      if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 36, 40) !== 'data'
        || bytes.readUInt16LE(22) !== 2 || bytes.readUInt32LE(24) !== 16000 || bytes.readUInt16LE(34) !== 16) throw Error('音频分析格式无效');
      offset = 44;
      header = false;
    }
    for (; offset + block <= bytes.length; offset += block) {
      if (count >= windows.length) break;
      let left = 0, right = 0;
      for (let i = offset; i < offset + block; i += 4) {
        left += bytes.readInt16LE(i) ** 2;
        right += bytes.readInt16LE(i + 2) ** 2;
      }
      windows[count++] = Math.sqrt(Math.max(left, right) / 320) / 32768;
    }
    pending = count >= windows.length ? Buffer.alloc(0) : Buffer.from(bytes.subarray(offset));
  }
  let stop: (() => void) | undefined;
  const cancel = () => stop?.();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    await runMediaProcess(binary, ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe', '-i', path,
      '-map', '0:a:0', '-t', String(duration / 1000), '-ac', '2', '-ar', '16000', '-c:a', 'pcm_s16le',
      '-fflags', '+bitexact', '-f', 'wav', 'pipe:1'], {
      cancelled: () => !!signal?.aborted, terminate: fn => { stop = fn; },
    }, { consume, timeout: 120000 });
  } finally { signal?.removeEventListener('abort', cancel); }
  if (!count) throw Error('无法读取原声');
  const levels = [windows.subarray(0, count)];
  return { silence: silenceRanges(levels, 50, db, minimum), activity: activityRanges(levels, 50, count * 20) };
}
