import { randomUUID } from 'node:crypto';
import { rename, stat, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { RecordingExport } from '../src/shared/model.js';
import { runMediaProcess } from './media-process.ts';
import { parseRecordingQuality, recordingGifFilter, recordingQualityPreset } from '../src/shared/recording-quality.ts';
import { MAX_RECORDING_BYTES } from '../src/shared/media.ts';
import { windowsExportRate } from './windows-export-rate.ts';

export function validateExport(value: unknown, durationMs: number): RecordingExport {
  if (!value || typeof value !== 'object') throw new Error('无效的导出选项');
  const options = value as Record<string, unknown>;
  const extra = options.quality === undefined ? {} : { quality: parseRecordingQuality(options.quality) };
  if (options.format === 'mp4' && options.start === undefined && options.duration === undefined) return { format: 'mp4', ...extra };
  if (!['mp4', 'gif'].includes(String(options.format)) || typeof options.start !== 'number' || typeof options.duration !== 'number'
    || !Number.isFinite(options.start) || !Number.isFinite(options.duration) || options.start < 0
    || options.duration <= 0 || (options.format === 'gif' && options.duration > 60) || (options.start + options.duration) * 1000 > durationMs + 1) {
    throw new Error('导出范围无效：请选择录制范围内的起点和时长，GIF 最长 60 秒');
  }
  if (options.format === 'mp4') return { format: 'mp4', start: options.start, duration: options.duration, ...extra };
  return { format: 'gif', start: options.start, duration: options.duration, ...extra };
}

export function validateConvertedMp4(value: unknown): void {
  const info = value && typeof value === 'object' ? value as { streams?: unknown } : undefined;
  const video = Array.isArray(info?.streams) ? info.streams[0] : undefined;
  const packets = Number(video?.nb_read_packets);
  if (!video || video.codec_name !== 'h264' || !Number.isInteger(video.width) || video.width <= 0
    || !Number.isInteger(video.height) || video.height <= 0 || !Number.isSafeInteger(packets) || packets <= 0) {
    throw new Error('视频转换失败：输出不包含有效的视频轨道');
  }
}

export class MediaConverter {
  private job?: { cancel: () => void };
  private binary: string;
  constructor(binary: string) { this.binary = binary; }
  cancel(): void { this.job?.cancel(); }

  async convert(input: string, output: string, value: unknown, durationMs: number, progress: (fraction: number) => void, capturedFps?: number): Promise<void> {
    if (this.job) throw new Error('已有视频转换任务正在进行');
    const options = validateExport(value, durationMs);
    if (capturedFps !== undefined && ![15, 30, 60].includes(capturedFps)) throw new Error('无效的原始录制帧率');
    if (resolve(input) === resolve(output)) throw new Error('不能覆盖原始录制文件');
    const temp = join(dirname(output), `.easyshot-${randomUUID()}.${options.format}`);
    let cancelled = false;
    let terminate: (() => void) | undefined;
    const job = { cancel: () => { cancelled = true; terminate?.(); } };
    this.job = job;
    try {
      const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe', '-i', input];
      let seconds = durationMs / 1000;
      if (options.format === 'mp4' && options.start !== undefined && options.duration !== undefined) {
        seconds = options.duration;
        args.push('-ss', String(options.start), '-t', String(options.duration));
      }
      if (options.format === 'mp4') {
        // Only main-process, validated own-asset projects provide this
        // clock. Short WebMs can declare a guessed 181/12 rather than 15 FPS.
        // Imported/legacy media still use bounded probing, including fractional rates.
        const rate = process.platform === 'win32' ? capturedFps === undefined
          ? await windowsExportRate(this.binary, input, { cancelled: () => cancelled, terminate: value => { terminate = value; } })
          : String(capturedFps) : undefined;
        args.push('-map', '0:v:0', '-map', '0:a:0?', '-vf', `pad=ceil(iw/2)*2:ceil(ih/2)*2${rate ? `,fps=${rate}` : ''}`,
          '-c:v', process.platform === 'win32' ? 'h264_mf' : 'h264_videotoolbox', '-b:v', recordingQualityPreset(options.quality).mp4Bitrate, '-pix_fmt', 'yuv420p',
          '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart');
        if (rate) args.push('-r', rate, '-fps_mode', 'cfr');
      } else {
        seconds = options.duration;
        args.push('-ss', String(options.start), '-t', String(options.duration), '-an',
          '-filter_complex', recordingGifFilter(options.quality),
          '-loop', '0');
      }
      args.push('-fs', String(MAX_RECORDING_BYTES), '-threads', '2', '-filter_complex_threads', '1', '-progress', 'pipe:1', '-nostats', temp);
      await runMediaProcess(this.binary, args, { cancelled: () => cancelled, terminate: value => { terminate = value; } }, { seconds, progress });
      if (cancelled) throw new Error('视频转换已取消');
      const size = (await stat(temp)).size;
      if (!size || size >= MAX_RECORDING_BYTES) throw new Error('视频转换失败：输出为空或达到 1 GiB 上限');
      if (process.platform === 'win32' && options.format === 'mp4') {
        const info = JSON.parse(await runMediaProcess(join(dirname(this.binary), 'ffprobe.exe'),
          ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=codec_name,width,height,nb_read_packets', '-of', 'json', temp],
          { cancelled: () => cancelled, terminate: value => { terminate = value; } }, { timeout: 8000 }));
        validateConvertedMp4(info);
      }
      if (cancelled) throw new Error('视频转换已取消');
      await rename(temp, output);
      progress(1);
    } finally {
      if (this.job === job) this.job = undefined;
      try { await unlink(temp); }
      catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
    }
  }
}
