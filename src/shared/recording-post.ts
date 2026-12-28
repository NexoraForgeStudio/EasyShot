import { legacyCredit } from './legacy-media.ts';
import type { RecordingAdjust, RecordingAudio, RecordingAudioPart, RecordingGeometry, RecordingMusic, RecordingRotation, Rect } from './model.js';
import { MAX_RECORDING_MS } from './media.ts';
import { t } from './messages/index.ts';

export const MAX_MUSIC_BYTES = 100 * 1024 * 1024;
const ROTATIONS: readonly RecordingRotation[] = [0, 90, 180, 270];
function object(value: unknown, keys: string[], message = t('录屏裁剪／音频字段无效')): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new Error(message);
  return value as Record<string, unknown>;
}
function number(value: unknown, min: number, max: number, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) throw new Error(t('录屏裁剪／音频数值超出范围'));
  return value;
}
export function parseRecordingCrop(value: unknown): Rect {
  const v = object(value, ['x', 'y', 'width', 'height']);
  return { x: number(v.x, 0, 8192, true), y: number(v.y, 0, 8192, true), width: number(v.width, 2, 8192, true), height: number(v.height, 2, 8192, true) };
}
export function parseRecordingGeometry(value: unknown): RecordingGeometry {
  const v = object(value, ['rotation', 'flipHorizontal', 'flipVertical'], t('画面方向包含无效字段'));
  if (!ROTATIONS.includes(v.rotation as RecordingRotation)) throw new Error(t('画面旋转须为 0、90、180 或 270 度顺时针'));
  if (typeof v.flipHorizontal !== 'boolean' || typeof v.flipVertical !== 'boolean') throw new Error(t('画面镜像开关须为布尔值'));
  return { rotation: v.rotation as RecordingRotation, flipHorizontal: v.flipHorizontal, flipVertical: v.flipVertical };
}
// Mirrors act on the already-rotated picture, which is the order the exported file shows.
export function recordingGeometryFilters(geometry?: RecordingGeometry): string[] {
  if (geometry === undefined) return [];
  const { rotation, flipHorizontal, flipVertical } = parseRecordingGeometry(geometry);
  const stages = rotation === 90 ? ['transpose=1'] : rotation === 180 ? ['transpose=1', 'transpose=1'] : rotation === 270 ? ['transpose=2'] : [];
  if (flipHorizontal) stages.push('hflip');
  if (flipVertical) stages.push('vflip');
  return stages;
}
export const defaultRecordingAdjust: RecordingAdjust = { opacity: 100, brightness: 0, contrast: 0, saturation: 0, hue: 0 };
export const MIN_ADJUST = -100, MAX_ADJUST = 100, MIN_ADJUST_HUE = -180, MAX_ADJUST_HUE = 180;
function adjustValue(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(t('{label}须为 {min} 至 {max} 的整数', { label: t(label), min, max }));
  return value;
}
/** Grading sliders are whole percents, so every stored value round-trips exactly through JSON and ffmpeg. */
export function parseRecordingAdjust(value: unknown): RecordingAdjust {
  const v = object(value, ['opacity', 'brightness', 'contrast', 'saturation', 'hue'], t('画面调色包含无效字段'));
  return {
    opacity: adjustValue(v.opacity, 0, 100, '不透明度'),
    brightness: adjustValue(v.brightness, MIN_ADJUST, MAX_ADJUST, '亮度'),
    contrast: adjustValue(v.contrast, MIN_ADJUST, MAX_ADJUST, '对比度'),
    saturation: adjustValue(v.saturation, MIN_ADJUST, MAX_ADJUST, '饱和度'),
    hue: adjustValue(v.hue, MIN_ADJUST_HUE, MAX_ADJUST_HUE, '色相'),
  };
}
export function normalizeRecordingAdjust(adjust?: RecordingAdjust): RecordingAdjust {
  return adjust === undefined ? defaultRecordingAdjust : parseRecordingAdjust(adjust);
}
export function recordingAdjustIsNeutral(adjust?: RecordingAdjust): boolean {
  if (adjust === undefined) return true;
  const a = normalizeRecordingAdjust(adjust);
  return Object.keys(defaultRecordingAdjust).every(key => a[key as keyof RecordingAdjust] === defaultRecordingAdjust[key as keyof RecordingAdjust]);
}
function gain(value: number): number { return Number(((100 + value) / 100).toFixed(3)); }
function decimal(value: number): string { return Number(value.toFixed(3)).toString(); }
/**
 * Brightness and contrast move the whole picture, so they share one `lut` stage around mid grey;
 * `eq` would be the obvious filter but it is GPL-only and this converter ships under the LGPL.
 */
export function recordingAdjustFilters(adjust?: RecordingAdjust): string[] {
  const a = normalizeRecordingAdjust(adjust), stages: string[] = [];
  if (a.brightness !== 0 || a.contrast !== 0) {
    const shift = Number((a.brightness * 1.28).toFixed(2));
    const expr = `(val-128)*${decimal(gain(a.contrast))}+128${shift === 0 ? '' : shift < 0 ? `-${Math.abs(shift)}` : `+${shift}`}`;
    stages.push('format=gbrp', `lut=r='${expr}':g='${expr}':b='${expr}'`);
  }
  if (a.hue !== 0 || a.saturation !== 0) stages.push(`hue=h=${a.hue}:s=${decimal(gain(a.saturation))}`);
  if (stages.length) stages.push('format=yuv420p');
  return stages;
}
/** Scales the alpha an already transparent foreground carries, so the background shows through. */
export function recordingOpacityStage(adjust?: RecordingAdjust): string {
  const { opacity } = normalizeRecordingAdjust(adjust);
  return opacity === 100 ? '' : `,colorchannelmixer=aa=${decimal(opacity / 100)}`;
}
/** An output with no background layer behind it can only blend toward black. */
export function recordingDimFilters(adjust?: RecordingAdjust): string[] {
  const { opacity } = normalizeRecordingAdjust(adjust);
  if (opacity === 100) return [];
  const gainValue = decimal(opacity / 100);
  return ['format=gbrp', `colorchannelmixer=rr=${gainValue}:gg=${gainValue}:bb=${gainValue}`, 'format=yuv420p'];
}
export function recordingPostSize(video: { width: number; height: number }, crop?: Rect, geometry?: RecordingGeometry) {
  let size: { width: number; height: number };
  if (!crop) size = { width: video.width, height: video.height };
  else {
    const checked = parseRecordingCrop(crop);
    if (checked.x + checked.width > video.width || checked.y + checked.height > video.height) throw new Error(t('后期裁剪必须完整位于原片内'));
    size = { width: checked.width, height: checked.height };
  }
  const parsed = geometry === undefined ? undefined : parseRecordingGeometry(geometry);
  return parsed && (parsed.rotation === 90 || parsed.rotation === 270) ? { width: size.height, height: size.width } : size;
}
export function parseRecordingMusic(value: unknown, label = '配乐'): RecordingMusic {
  const v = object(value, ['bytes', 'sha256', 'durationMs', 'name', 'stock']);
  if (typeof v.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(v.sha256) || typeof v.name !== 'string'
    || !v.name.trim() || v.name.length > 200 || /[/\\\x00-\x1f]/.test(v.name)) throw new Error(t('{label}名称或校验值无效', { label: t(label) }));
  return { bytes: number(v.bytes, 4, MAX_MUSIC_BYTES, true), sha256: v.sha256, durationMs: number(v.durationMs, 100, MAX_RECORDING_MS, true), name: v.name, ...legacyCredit(v.stock, 'music') };
}
export function parseRecordingAudio(value: unknown, duration: number): RecordingAudio {
  const v = object(value, ['volume', 'muted', 'fadeIn', 'fadeOut', 'noiseReduction', 'music', 'musicParts', 'voiceover', 'voiceoverParts']);
  const fades = (v: Record<string, unknown>, length: number) => {
    const fadeIn = number(v.fadeIn, 0, length, true), fadeOut = number(v.fadeOut, 0, length, true);
    if (fadeIn + fadeOut > length) throw new Error(t('音频淡入与淡出总长不能超过实际播放长度'));
    return { fadeIn, fadeOut };
  };
  const clip = (value: unknown, label: string) => {
    const c = object(value, ['asset', 'volume', 'start', 'offset', 'fadeIn', 'fadeOut']), asset = parseRecordingMusic(c.asset, label);
    const start = number(c.start, 0, duration - 100, true), offset = number(c.offset, 0, asset.durationMs - 100, true);
    return { asset, volume: number(c.volume, 0, 2), start, offset, ...fades(c, Math.min(duration - start, asset.durationMs - offset)) };
  };
  const parts = (value: unknown, asset: RecordingMusic | undefined, label: string): RecordingAudioPart[] | undefined => {
    if (value === undefined) return undefined;
    if (!asset || !Array.isArray(value) || !value.length || value.length > 64) throw new Error(t('{label}分段须为 1–64 个音频片段', { label: t(label) }));
    const seen = new Set<string>();
    const parsed = value.map(entry => {
      const p = object(entry, ['id', 'start', 'offset', 'duration', 'volume', 'fadeIn', 'fadeOut']);
      if (typeof p.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(p.id) || seen.has(p.id)) throw new Error(t('{label}分段标识无效或重复', { label: t(label) }));
      seen.add(p.id);
      const start = number(p.start, 0, duration - 100, true), offset = number(p.offset, 0, asset.durationMs - 100, true);
      const length = number(p.duration, 100, Math.min(duration - start, asset.durationMs - offset), true);
      const fadeIn = number(p.fadeIn, 0, length, true), fadeOut = number(p.fadeOut, 0, length, true);
      if (fadeIn + fadeOut > length) throw new Error(t('{label}分区淡入与淡出超过片段长度', { label: t(label) }));
      return { id: p.id, start, offset, duration: length, volume: number(p.volume, 0, 2), fadeIn, fadeOut };
    });
    const ordered = [...parsed].sort((a, b) => a.start - b.start);
    if (ordered.some((part, index) => index > 0 && part.start < ordered[index - 1].start + ordered[index - 1].duration)) throw new Error(t('{label}分段不能重叠', { label: t(label) }));
    return parsed;
  };
  if (typeof v.muted !== 'boolean') throw new Error(t('原声音频静音选项无效'));
  if (v.noiseReduction !== undefined && typeof v.noiseReduction !== 'boolean') throw new Error(t('原声降噪须为布尔开关'));
  const base: RecordingAudio = { volume: number(v.volume, 0, 2), muted: v.muted, ...fades(v, duration),
    ...(v.noiseReduction === undefined ? {} : { noiseReduction: v.noiseReduction }) };
  if (v.music !== undefined) base.music = clip(v.music, '配乐');
  if (v.voiceover !== undefined) base.voiceover = clip(v.voiceover, '旁白');
  const musicParts = parts(v.musicParts, base.music?.asset, '配乐');
  const voiceoverParts = parts(v.voiceoverParts, base.voiceover?.asset, '旁白');
  if (musicParts !== undefined) base.musicParts = musicParts;
  if (voiceoverParts !== undefined) base.voiceoverParts = voiceoverParts;
  return base;
}

export function recordingAudioParts(audio: RecordingAudio | undefined, kind: 'music' | 'voiceover'): RecordingAudioPart[] {
  if (!audio) return [];
  const configured = kind === 'music' ? audio.musicParts : audio.voiceoverParts;
  if (configured) return configured.map(part => ({ ...part }));
  const clip = audio[kind];
  return clip ? [{
    id: kind, start: clip.start, offset: clip.offset, duration: Math.max(100, clip.asset.durationMs - clip.offset),
    volume: clip.volume, fadeIn: clip.fadeIn, fadeOut: clip.fadeOut,
  }] : [];
}
