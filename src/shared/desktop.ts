import type { CaptureAspect, CaptureOptions, CaptureWindow, CaptureWindowTarget, Point, Rect } from './model.js';

export const captureAspects: { value: CaptureAspect; label: string }[] = [
  { value: 'free', label: '自由比例' }, { value: '1:1', label: '1:1 方形' },
  { value: '4:3', label: '4:3 横向' }, { value: '16:9', label: '16:9 宽屏' },
  { value: '9:16', label: '9:16 竖向' },
];

export function parseCaptureOptions(value: unknown): Required<CaptureOptions> {
  if (value === undefined) return { delaySeconds: 0, aspect: 'free', snapWindows: false };
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的截图设置');
  const { delaySeconds = 0, aspect = 'free', snapWindows = false } = value as Record<string, unknown>;
  if (typeof delaySeconds !== 'number' || ![0, 3, 5, 10].includes(delaySeconds)) throw new Error('截图延迟只支持 0、3、5 或 10 秒');
  const preset = captureAspects.find(item => item.value === aspect);
  if (!preset) throw new Error('无效的截图比例');
  if (typeof snapWindows !== 'boolean') throw new Error('无效的窗口吸附设置');
  return { delaySeconds, aspect: preset.value, snapWindows };
}

export function captureRegionPixels(value: unknown, viewport: { width: number; height: number }, image: { width: number; height: number }, aspect: CaptureAspect): Rect {
  const rect = regionPixels(value, viewport, image);
  if (aspect === 'free') return rect;
  const [width, height] = aspect.split(':').map(Number);
  const multiple = Math.floor(Math.min(rect.width / width, rect.height / height));
  if (!multiple) throw new Error('区域太小，无法满足所选截图比例');
  return { ...rect, width: width * multiple, height: height * multiple };
}

export interface RememberedRegion { displayId: number; viewport: { width: number; height: number }; rect: Rect; aspect: CaptureAspect }
export function repeatSelection(last: RememberedRegion | undefined, displays: { id: number; bounds: Rect }[]): Rect {
  if (!last) throw new Error('还没有上次选区，请先完成一次框选截图');
  const display = displays.find(d => d.id === last.displayId);
  if (!display) throw new Error('上次选区的显示器已断开，请重新框选');
  if (display.bounds.width !== last.viewport.width || display.bounds.height !== last.viewport.height) throw new Error('上次选区的显示器尺寸已变化，请重新框选');
  regionPixels(last.rect, display.bounds, display.bounds);
  return { ...last.rect };
}

export function localWindowTargets(windows: CaptureWindow[], display: Rect): CaptureWindowTarget[] {
  return windows.flatMap(window => {
    const x = Math.max(window.bounds.x, display.x), y = Math.max(window.bounds.y, display.y);
    const right = Math.min(window.bounds.x + window.bounds.width, display.x + display.width);
    const bottom = Math.min(window.bounds.y + window.bounds.height, display.y + display.height);
    return right > x && bottom > y ? [{ id: window.id, name: window.name, rect: { x: x - display.x, y: y - display.y, width: right - x, height: bottom - y } }] : [];
  });
}

export function snapRegionPoint(point: Point, targets: CaptureWindowTarget[]): Point {
  let x = point.x, y = point.y, dx = 8, dy = 8;
  for (const { rect } of targets) {
    if (point.y >= rect.y - 8 && point.y <= rect.y + rect.height + 8) for (const edge of [rect.x, rect.x + rect.width]) {
      const distance = Math.abs(point.x - edge);
      if (distance <= dx) { x = edge; dx = distance; }
    }
    if (point.x >= rect.x - 8 && point.x <= rect.x + rect.width + 8) for (const edge of [rect.y, rect.y + rect.height]) {
      const distance = Math.abs(point.y - edge);
      if (distance <= dy) { y = edge; dy = distance; }
    }
  }
  return { x, y };
}

export function regionPixels(value: unknown, viewport: { width: number; height: number }, image: { width: number; height: number }): Rect {
  if (!value || typeof value !== 'object') throw new Error('请选择有效截图区域');
  const r = value as Record<string, unknown>;
  const { x, y, width, height } = r;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number'
    || ![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width < 1 || height < 1
    || x + width > viewport.width || y + height > viewport.height) throw new Error('截图区域无效或超出屏幕范围');
  // Multiply before dividing: x / viewport.width * image.width lands a hair above the integer
  // for exact edges (220 / 400 * 800 === 440.00000000000006), and ceil would add a pixel column.
  const left = Math.floor(x * image.width / viewport.width), top = Math.floor(y * image.height / viewport.height);
  const right = Math.min(image.width, Math.ceil((x + width) * image.width / viewport.width));
  const bottom = Math.min(image.height, Math.ceil((y + height) * image.height / viewport.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function fitPinSize(image: { width: number; height: number }, workArea: { width: number; height: number }): { width: number; height: number } {
  const scale = Math.min(1, workArea.width * 0.7 / image.width, (workArea.height * 0.7 - 44) / image.height);
  return { width: Math.max(220, Math.round(image.width * scale)), height: Math.max(130, Math.round(image.height * scale) + 44) };
}

/** The floating scrolling-capture panel takes the selected region's shape. A fixed portrait panel left
 *  a wide viewport centred with a band above and below it, which read as the preview floating in empty
 *  space instead of showing what is scrolling. */
export function fitScrollMonitorSize(region: { width: number; height: number } | undefined): { width: number; height: number } {
  if (!region || !(region.width > 0) || !(region.height > 0)) return { width: 300, height: 520 };
  const scale = Math.min(300 / region.width, 520 / region.height);
  return { width: Math.max(160, Math.min(300, Math.round(region.width * scale))),
    height: Math.max(120, Math.min(520, Math.round(region.height * scale))) };
}

export interface CaptureDisplay { id: number; size: { width: number; height: number }; scaleFactor: number }

/** The pixel size a display's frame must be requested at to come back 1:1. */
export function nativeDisplaySize(display: Omit<CaptureDisplay, 'id'>): { width: number; height: number } {
  if (!Number.isFinite(display.scaleFactor) || display.scaleFactor <= 0) throw new Error('无效的显示器缩放比例');
  const { width, height } = display.size;
  if (![width, height].every(value => Number.isFinite(value) && value > 0)) throw new Error('无效的显示器尺寸');
  return { width: Math.max(1, Math.ceil(width * display.scaleFactor)), height: Math.max(1, Math.ceil(height * display.scaleFactor)) };
}

/**
 * Chromium fits every screen frame into the requested thumbnail box with the aspect ratio preserved —
 * it never treats the box as a cap and never returns native pixels when the box is larger. A single box
 * covering the whole desktop (max width x max height) therefore upscales every display that is not the
 * largest in both dimensions, and the full-screen overlay showing that frame makes the desktop look soft.
 * Each display needs its own request; identical resolutions (a mirrored pair) can share one.
 */
export function screenCaptureSizes(displays: readonly CaptureDisplay[]): { size: { width: number; height: number }; ids: number[] }[] {
  const groups = new Map<string, { size: { width: number; height: number }; ids: number[] }>();
  for (const display of displays) {
    const size = nativeDisplaySize(display), key = `${size.width}x${size.height}`;
    const group = groups.get(key);
    if (group) group.ids.push(display.id); else groups.set(key, { size, ids: [display.id] });
  }
  return [...groups.values()];
}
