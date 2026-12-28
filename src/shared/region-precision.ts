import type { Point, Rect } from './model.js';

export const magnifierCell = 12;
export const magnifierPixels = 9;
export const magnifierSide = magnifierCell * magnifierPixels;
export const magnifierPanel = { width: 176, height: 190 };
export interface MagnifierSample { pixel: Point; source: Rect; destination: Rect }

function size(value: { width: number; height: number }): void {
  if (![value.width, value.height].every(n => Number.isFinite(n) && n > 0)) throw new Error('放大镜视口或快照尺寸无效');
}
function point(value: Point): void {
  if (![value.x, value.y].every(Number.isFinite)) throw new Error('放大镜指针坐标无效');
}
const clamp = (value: number, maximum: number) => Math.max(0, Math.min(maximum, value));

export function regionPointerPoint(client: Point, bounds: Rect, viewport: { width: number; height: number }): Point {
  point(client); point(bounds); size(bounds); size(viewport);
  return { x: clamp((client.x - bounds.x) / bounds.width * viewport.width, viewport.width),
    y: clamp((client.y - bounds.y) / bounds.height * viewport.height, viewport.height) };
}

export function regionMagnifierSample(cursor: Point, viewport: { width: number; height: number }, image: { width: number; height: number }): MagnifierSample {
  point(cursor); size(viewport); size(image);
  if (![image.width, image.height].every(Number.isInteger)) throw new Error('放大镜快照尺寸必须是整数像素');
  const pixel = { x: clamp(Math.floor(cursor.x / viewport.width * image.width), image.width - 1),
    y: clamp(Math.floor(cursor.y / viewport.height * image.height), image.height - 1) };
  const half = Math.floor(magnifierPixels / 2), left = pixel.x - half, top = pixel.y - half;
  const x = Math.max(0, left), y = Math.max(0, top);
  const width = Math.min(image.width, left + magnifierPixels) - x, height = Math.min(image.height, top + magnifierPixels) - y;
  return { pixel, source: { x, y, width, height },
    destination: { x: (x - left) * magnifierCell, y: (y - top) * magnifierCell, width: width * magnifierCell, height: height * magnifierCell } };
}

export function regionMagnifierPosition(cursor: Point, viewport: { width: number; height: number }): Point {
  point(cursor); size(viewport);
  const x = cursor.x + 20 + magnifierPanel.width <= viewport.width ? cursor.x + 20 : cursor.x - magnifierPanel.width - 20;
  const y = cursor.y + 20 + magnifierPanel.height <= viewport.height ? cursor.y + 20 : cursor.y - magnifierPanel.height - 20;
  return { x: clamp(x, Math.max(0, viewport.width - magnifierPanel.width)), y: clamp(y, Math.max(0, viewport.height - magnifierPanel.height)) };
}
