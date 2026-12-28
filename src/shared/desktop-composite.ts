import type { Rect } from './model.js';

export const compositeDesktopId = 'desktop:all-displays';
interface Display { id: number; bounds: Rect; scaleFactor: number }
interface Bitmap { id: number; width: number; height: number; data: Uint8Array }

export function desktopCompositeLayout(input: readonly Display[]) {
  if (!input.length || input.length > 16) throw new Error('跨显示器捕获需要 1–16 个显示器');
  const displays = input.map(d => ({ id: d.id, bounds: { ...d.bounds }, scaleFactor: d.scaleFactor })).sort((a, b) => a.id - b.id);
  const ids = new Set<number>();
  let sourcePixels = 0;
  for (const d of displays) {
    const { x, y, width, height } = d.bounds;
    if (!Number.isSafeInteger(d.id) || ids.has(d.id) || ![x, y, width, height].every(Number.isSafeInteger)
      || width < 1 || height < 1 || !Number.isFinite(d.scaleFactor) || d.scaleFactor <= 0 || d.scaleFactor > 8) throw new Error('无效的跨显示器配置');
    ids.add(d.id);sourcePixels += Math.ceil(width * d.scaleFactor) * Math.ceil(height * d.scaleFactor);
  }
  if (sourcePixels > 80_000_000) throw new Error('跨显示器来源超过 8000 万像素，请减少显示器或降低分辨率');
  const x = Math.min(...displays.map(d => d.bounds.x)), y = Math.min(...displays.map(d => d.bounds.y));
  const width = Math.max(...displays.map(d => d.bounds.x + d.bounds.width)) - x;
  const height = Math.max(...displays.map(d => d.bounds.y + d.bounds.height)) - y;
  if (width > 30_000 || height > 30_000 || width * height > 20_000_000) throw new Error('跨显示器画布超过 2000 万像素或 30000 像素边长，请调整显示器排列');
  return { displays, bounds: { x, y, width, height }, signature: JSON.stringify(displays) };
}

export function composeDesktopBitmaps(layout: ReturnType<typeof desktopCompositeLayout>, frames: readonly Bitmap[]): Uint8Array {
  if (frames.length !== layout.displays.length || new Set(frames.map(f => f.id)).size !== frames.length) throw new Error('无法匹配跨显示器截图来源');
  let sourcePixels = 0;
  for (const frame of frames) {
    if (![frame.width, frame.height].every(Number.isSafeInteger) || frame.width < 1 || frame.height < 1
      || frame.data.length !== frame.width * frame.height * 4) throw new Error('无效的跨显示器来源像素');
    sourcePixels += frame.width * frame.height;
  }
  if (sourcePixels > 80_000_000) throw new Error('跨显示器来源超过 8000 万像素');
  const output = new Uint8Array(layout.bounds.width * layout.bounds.height * 4);
  for (let i = 3; i < output.length; i += 4) output[i] = 255;
  for (const display of layout.displays) {
    const frame = frames.find(f => f.id === display.id);
    if (!frame) throw new Error('无法匹配跨显示器截图来源');
    const { x, y, width, height } = display.bounds;
    for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
      const from = (Math.floor((row + 0.5) * frame.height / height) * frame.width + Math.floor((col + 0.5) * frame.width / width)) * 4;
      const to = ((y - layout.bounds.y + row) * layout.bounds.width + x - layout.bounds.x + col) * 4;
      output.set(frame.data.subarray(from, from + 4), to);
    }
  }
  return output;
}
