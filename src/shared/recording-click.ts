import type { RecordingClickAppearance, RecordingProjectEvent, RecordingSegment } from './model.js';

export const RECORDING_CLICK_MS = 650;
export function defaultRecordingClickAppearance(): RecordingClickAppearance {
  return { color: '#ffd54a', diameter: 32, shape: 'outline', animation: 'expand-fade' };
}
export function parseRecordingClickAppearance(value: unknown): RecordingClickAppearance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('点击外观设置无效');
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(key => !['color', 'diameter', 'shape', 'animation'].includes(key))
    || typeof v.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v.color)
    || typeof v.diameter !== 'number' || !Number.isInteger(v.diameter) || v.diameter < 8 || v.diameter > 128
    || (v.shape !== 'outline' && v.shape !== 'filled') || (v.animation !== 'expand-fade' && v.animation !== 'static')) {
    throw new Error('点击外观须为六位颜色、8–128 整数像素直径、空心／实心圆及扩散淡出／静态提示');
  }
  return { color: v.color.toLowerCase(), diameter: v.diameter, shape: v.shape, animation: v.animation };
}
export function recordingClickPath(events: readonly RecordingProjectEvent[], segments: readonly RecordingSegment[]) {
  const boundaries = events.filter(event => event.type === 'click' || event.type === 'pointer-leave' || event.type === 'pause');
  return (time: number): { x: number; y: number; age: number } | null => {
    const segment = segments.find(segment => time >= segment.start && time < segment.end);
    if (!segment) return null;
    let low = 0, high = boundaries.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (boundaries[middle].at <= time) low = middle + 1;
      else high = middle;
    }
    const event = boundaries[low - 1];
    return event?.type === 'click' && event.at >= segment.start && time - event.at < RECORDING_CLICK_MS
      ? { x: event.x, y: event.y, age: time - event.at } : null;
  };
}
export function recordingClickPixels(appearance: RecordingClickAppearance, age: number): Uint8Array {
  const { diameter, color, shape, animation } = parseRecordingClickAppearance(appearance);
  const size = diameter * 2 + 2, center = size / 2, rgba = new Uint8Array(size * size * 4);
  if (age < 0 || age >= RECORDING_CLICK_MS || !Number.isFinite(age)) return rgba;
  const progress = animation === 'static' ? 0 : age / RECORDING_CLICK_MS;
  const radius = diameter / 2 * (1 + progress), inner = shape === 'filled' ? 0 : Math.max(0, radius - 3);
  const rgb = [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let coverage = 0;
    for (const dy of [.25, .75]) for (const dx of [.25, .75]) {
      const distance = Math.hypot(x + dx - center, y + dy - center);
      if (distance <= radius && distance >= inner) coverage++;
    }
    if (coverage) {
      const offset = (y * size + x) * 4;
      rgba.set(rgb, offset); rgba[offset + 3] = Math.round(255 * coverage / 4 * (1 - progress));
    }
  }
  return rgba;
}
