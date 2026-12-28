import type { RecordingRegion, RecordingVideo, Rect } from './model.js';
import { regionPixels } from './desktop.ts';
import { parseRecordingQuality } from './recording-quality.ts';

export function parseRecordingVideo(value: unknown): RecordingVideo {
  if (value === undefined) return { fps: 30 };
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('录屏输出选项无效');
  const { fps = 30, width, quality } = value as Record<string, unknown>;
  if (fps !== 15 && fps !== 30 && fps !== 60) throw new Error('录屏帧率只支持 15、30 或 60 FPS');
  const extra = quality === undefined ? {} : { quality: parseRecordingQuality(quality) };
  if (width === undefined) return { fps, ...extra };
  if (typeof width !== 'number' || !Number.isInteger(width) || width < 16 || width > 7680 || width % 2 !== 0) throw new Error('录屏输出宽度必须是 16 至 7680 的偶数');
  return { fps, width, ...extra };
}

export function parseRecordingRegion(value: unknown, sourceId: string): RecordingRegion {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请选择有效录屏区域');
  const r = value as Record<string, unknown>;
  if (r.sourceId !== sourceId || !/^screen:[\w:-]{1,180}$/.test(sourceId)) throw new Error('录屏区域与屏幕来源不匹配，请重新选择');
  if (typeof r.displayId !== 'number' || !Number.isSafeInteger(r.displayId)
    || typeof r.scaleFactor !== 'number' || !Number.isFinite(r.scaleFactor) || r.scaleFactor <= 0 || r.scaleFactor > 8) throw new Error('录屏显示器信息无效');
  if (!r.bounds || typeof r.bounds !== 'object') throw new Error('录屏显示器范围无效');
  const b = r.bounds as Record<string, unknown>;
  if (typeof b.x !== 'number' || typeof b.y !== 'number' || typeof b.width !== 'number' || typeof b.height !== 'number'
    || ![b.x, b.y, b.width, b.height].every(n => Number.isFinite(n) && Math.abs(n) <= 1_000_000)
    || b.width <= 0 || b.height <= 0) throw new Error('录屏显示器范围无效');
  const bounds = { x: b.x, y: b.y, width: b.width, height: b.height };
  regionPixels(r.rect, bounds, bounds);
  const rect = r.rect as Rect;
  return { sourceId, displayId: r.displayId, scaleFactor: r.scaleFactor, bounds, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
}

export function checkRecordingDisplay(region: RecordingRegion, displays: { id: number; bounds: Rect; scaleFactor: number }[]): void {
  const current = displays.find(d => d.id === region.displayId);
  if (!current || current.scaleFactor !== region.scaleFactor || (['x', 'y', 'width', 'height'] as const).some(key => current.bounds[key] !== region.bounds[key])) {
    throw new Error('录屏显示器配置已变化或已断开，请重新选择录屏区域');
  }
}

export function recordingGeometry(size: { width: number; height: number }, value: RecordingVideo, selection?: RecordingRegion): { crop: Rect; width: number; height: number } {
  if (![size.width, size.height].every(n => Number.isInteger(n) && n > 0 && n <= 32768)) throw new Error('录屏来源尺寸无效');
  const video = parseRecordingVideo(value);
  const region = selection && parseRecordingRegion(selection, selection.sourceId);
  if (region && Math.abs(size.height - size.width * region.bounds.height / region.bounds.width) > 2) throw new Error('录屏来源比例已变化，请重新选择区域');
  const crop = region ? regionPixels(region.rect, region.bounds, size) : { x: 0, y: 0, ...size };
  const width = video.width ?? crop.width;
  if (video.width !== undefined && crop.height * width / crop.width < 1) throw new Error('录屏输出尺寸过小，无法保持区域比例，请增大输出宽度');
  const height = video.width === undefined ? crop.height : Math.max(2, Math.round(crop.height * width / crop.width / 2) * 2);
  if (width > 8192 || height > 8192 || width * height > 16_000_000) throw new Error('录屏输出尺寸超过 8192 像素或 1600 万像素，请减小输出宽度或选区');
  return { crop, width, height };
}
