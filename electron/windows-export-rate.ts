import { dirname, join } from 'node:path';
import { runMediaProcess } from './media-process.ts';
import type { MediaProcessControl } from './media-process.ts';

function validRate(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)?(?:\/\d+)?$/.test(value)) return;
  const [numerator, denominator = '1'] = value.split('/');
  const rate = Number(numerator) / Number(denominator);
  return Number.isFinite(rate) && rate >= .5 && rate <= 120 ? value : undefined;
}

export function selectWindowsExportRate(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return;
  const stream = value as { avg_frame_rate?: unknown; r_frame_rate?: unknown };
  return validRate(stream.avg_frame_rate) ?? validRate(stream.r_frame_rate);
}

export function estimateWindowsExportRate(value: unknown): string {
  if (!Array.isArray(value)) return '30';
  const times = value.map(frame => typeof frame?.best_effort_timestamp_time === 'string' ? Number(frame.best_effort_timestamp_time) : NaN).filter(Number.isFinite);
  const deltas = times.slice(1).map((time, index) => time - times[index]).filter(delta => delta >= 1 / 120 && delta <= .25).sort((a, b) => a - b);
  if (!deltas.length) return '30';
  const rate = 1 / deltas[Math.floor(deltas.length / 2)];
  // WebM timestamps have millisecond precision. Recover common camera/canvas
  // rates rather than treating a 33 ms sample as a 30.303 fps mode.
  const closest = [15, 24, 25, 30, 50, 60, 120].sort((a, b) => Math.abs(rate - a) / a - Math.abs(rate - b) / b)[0];
  if (Math.abs(rate - closest) / closest <= .05) return String(closest);
  return String(Math.max(1, Math.min(120, Math.round(rate))));
}

export async function windowsExportRate(binary: string, input: string, control: MediaProcessControl): Promise<string> {
  const probe = join(dirname(binary), 'ffprobe.exe');
  const common = ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-select_streams', 'v:0'];
  const metadata = JSON.parse(await runMediaProcess(probe, [...common, '-show_entries', 'stream=avg_frame_rate,r_frame_rate', '-of', 'json', input], control, { timeout: 8000 }));
  const declared = selectWindowsExportRate(metadata.streams?.[0]);
  if (declared) return declared;
  // Bound work for recordings with no reliable rate (Chrome often reports
  // avg=0/0 and r=1000/1). Never decode a whole 30-minute recording to count it.
  const sample = JSON.parse(await runMediaProcess(probe, [...common, '-read_intervals', '%+#90',
    '-show_frames', '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'json', input], control, { timeout: 8000 }));
  return estimateWindowsExportRate(sample.frames);
}
