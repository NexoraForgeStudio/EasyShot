import type { RecordingQuality } from './model.js';
import { t } from './messages/index.ts';

export function parseRecordingQuality(value: unknown): RecordingQuality {
  if (value !== 'low' && value !== 'standard' && value !== 'high') throw new Error(t('录屏质量只支持低、标准或高'));
  return value;
}
export function recordingQualityPreset(value: RecordingQuality = 'standard') {
  const quality = parseRecordingQuality(value);
  if (quality === 'low') return { bitsPerSecond: 2_000_000, mp4Bitrate: '2000k', gifFps: 8, gifWidth: 640, gifColors: 128 };
  if (quality === 'high') return { bitsPerSecond: 12_000_000, mp4Bitrate: '12000k', gifFps: 20, gifWidth: 1280, gifColors: 256 };
  return { bitsPerSecond: 6_000_000, mp4Bitrate: '6000k', gifFps: 12, gifWidth: 960, gifColors: 256 };
}
export function recordingGifFilter(value?: RecordingQuality): string {
  const preset = recordingQualityPreset(value), colors = preset.gifColors === 256 ? '' : `max_colors=${preset.gifColors}:`;
  return `fps=${preset.gifFps},scale=w='min(${preset.gifWidth},iw)':h='min(${preset.gifWidth},ih)':force_original_aspect_ratio=decrease,split[a][b];[a]palettegen=${colors}stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a`;
}
