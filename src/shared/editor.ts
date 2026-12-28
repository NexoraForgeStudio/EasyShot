import type { CaptureAspect, DocumentFlip, EditorDocument, Point, Rect, StackedImage } from './model.js';
import { originalImageName } from './model.ts';
import { imageFrameLayout } from './frame.ts';
import { captureAspects } from './desktop.ts';
export { defaultFrame, builtinFrames, autoBalanceFrame } from './frame.ts';
export { parseImageExport } from './image-export.ts';

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export function parseDocumentFlip(value: unknown): DocumentFlip | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !('horizontal' in value) || !('vertical' in value) ||
      typeof value.horizontal !== 'boolean' || typeof value.vertical !== 'boolean' ||
      Object.keys(value).some(key => key !== 'horizontal' && key !== 'vertical')) throw new Error('成图翻转设置无效');
  return { horizontal: value.horizontal, vertical: value.vertical };
}

export function flipDocument(document: EditorDocument, axis: keyof DocumentFlip): EditorDocument {
  if (axis !== 'horizontal' && axis !== 'vertical') throw new Error('成图翻转方向无效');
  documentLayout(document);
  const flip = { horizontal: false, vertical: false, ...document.flip };
  flip[axis] = !flip[axis];
  const { flip: _previous, ...original } = document;
  return flip.horizontal || flip.vertical ? { ...original, flip } : original;
}

export function documentVector(delta: Point, document: EditorDocument): Point {
  return { x: document.flip?.horizontal ? -delta.x : delta.x, y: document.flip?.vertical ? -delta.y : delta.y };
}

function canvasPoint(point: Point, bounds: { left: number; top: number; width: number; height: number }, document: EditorDocument): Point {
  return {
    x: document.flip?.horizontal ? bounds.left + bounds.width - (point.x - bounds.left) : point.x,
    y: document.flip?.vertical ? bounds.top + bounds.height - (point.y - bounds.top) : point.y,
  };
}

// Chromium reports element boxes and injected pointer positions on the display's device-pixel grid, so on a
// scaled Windows screen (150% ⇒ 1 CSS px = 1.5 device px) the same gesture answers with 100.00001525878906
// where a 100% display gives 100. Geometry is committed to the document and written to project files, so it
// is quantized to 0.001 px: far below a pixel, but identical on every host and scale factor.
function quantizePoint(point: Point): Point {
  return { x: Math.round(point.x * 1000) / 1000, y: Math.round(point.y * 1000) / 1000 };
}

export function documentLayoutPoint(point: Point, bounds: { left: number; top: number; width: number; height: number }, document: EditorDocument): Point {
  const layout = documentLayout(document), logical = canvasPoint(point, bounds, document);
  return quantizePoint({
    x: document.crop.x + (logical.x - bounds.left) * layout.width / bounds.width - layout.insetX,
    y: document.crop.y + (logical.y - bounds.top) * layout.height / bounds.height - layout.insetY,
  });
}

export function documentLayout(document: EditorDocument) {
  parseDocumentFlip(document.flip);
  return imageFrameLayout(document.crop, document.frame);
}

export function documentPoint(point: Point, bounds: { left: number; top: number; width: number; height: number }, document: EditorDocument, clampOutside = false): Point | null {
  const layout = documentLayout(document);
  point = canvasPoint(point, bounds, document);
  const content = {
    left: bounds.left + layout.insetX * bounds.width / layout.width,
    top: bounds.top + layout.insetY * bounds.height / layout.height,
    width: document.crop.width * bounds.width / layout.width,
    height: document.crop.height * bounds.height / layout.height,
  };
  if (!clampOutside && (point.x < content.left || point.y < content.top || point.x > content.left + content.width || point.y > content.top + content.height)) return null;
  return quantizePoint(toImagePoint(point, content, document.crop));
}

export function normalizeRect(start: Point, end: Point, width: number, height: number): Rect {
  const left = clamp(Math.min(start.x, end.x), 0, width);
  const top = clamp(Math.min(start.y, end.y), 0, height);
  const right = clamp(Math.max(start.x, end.x), 0, width);
  const bottom = clamp(Math.max(start.y, end.y), 0, height);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function ellipseRect(start: Point, end: Point, width: number, height: number, circular = false): Rect {
  if (!circular) return normalizeRect(start, end, width, height);
  const a = { x: clamp(start.x, 0, width), y: clamp(start.y, 0, height) };
  const b = { x: clamp(end.x, 0, width), y: clamp(end.y, 0, height) };
  const size = Math.min(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  return { x: b.x < a.x ? a.x - size : a.x, y: b.y < a.y ? a.y - size : a.y, width: size, height: size };
}

export const maxFreehandPoints = 4096;
export const maxDrawingPoints = 100000;
export function freehandBounds(points: readonly Point[]): Rect {
  if (!points.length || points.length > maxFreehandPoints) throw new Error('每笔画笔必须包含 1 至 4096 个点');
  if (!points.every(point => Number.isFinite(point.x) && Number.isFinite(point.y))) throw new Error('画笔坐标必须为有限数值');
  const xs = points.map(point => point.x), ys = points.map(point => point.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

export function smoothFreehandPoints(points: readonly Point[]): Point[] {
  freehandBounds(points);
  return points.map((point, index) => {
    if (!index || index === points.length - 1) return { ...point };
    const previous = points[index - 1], next = points[index + 1];
    return { x: previous.x / 4 + point.x / 2 + next.x / 4, y: previous.y / 4 + point.y / 2 + next.y / 4 };
  });
}

export function toImagePoint(point: Point, bounds: { left: number; top: number; width: number; height: number }, crop: Rect): Point {
  return {
    x: crop.x + clamp((point.x - bounds.left) / bounds.width, 0, 1) * crop.width,
    y: crop.y + clamp((point.y - bounds.top) / bounds.height, 0, 1) * crop.height,
  };
}

export function cropDocument(document: EditorDocument, selection: Rect): EditorDocument {
  const x = Math.max(document.crop.x, Math.round(selection.x));
  const y = Math.max(document.crop.y, Math.round(selection.y));
  const right = Math.min(document.crop.x + document.crop.width, Math.round(selection.x + selection.width));
  const bottom = Math.min(document.crop.y + document.crop.height, Math.round(selection.y + selection.height));
  if (![x, y, right, bottom].every(Number.isFinite) || right - x < 1 || bottom - y < 1) {
    throw new Error('裁剪区域至少为 1 × 1 像素');
  }
  if (x === document.crop.x && y === document.crop.y && right - x === document.crop.width && bottom - y === document.crop.height) return document;
  return { ...document, crop: { x, y, width: right - x, height: bottom - y } };
}

export type CropAspect = CaptureAspect | 'original';

export function cropRatio(aspect: CropAspect, bounds: Rect): { width: number; height: number } | undefined {
  if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isInteger) || bounds.x < 0 || bounds.y < 0 || bounds.width < 1 || bounds.height < 1) throw new Error('裁剪范围无效');
  if (aspect === 'free') return undefined;
  if (aspect === 'original') {
    let a = bounds.width, b = bounds.height;
    while (b) { const remainder = a % b; a = b; b = remainder; }
    return { width: bounds.width / a, height: bounds.height / a };
  }
  if (!captureAspects.some(item => item.value === aspect)) throw new Error('裁剪比例无效');
  const [width, height] = aspect.split(':').map(Number);
  return { width, height };
}

export function cropSelection(start: Point, end: Point, bounds: Rect, aspect: CropAspect, snap?: Point): Rect {
  const ratio = cropRatio(aspect, bounds);
  if (![start.x, start.y, end.x, end.y].every(Number.isFinite)) throw new Error('裁剪坐标必须为有限数值');
  if (snap && (![snap.x, snap.y].every(Number.isFinite) || snap.x < 0 || snap.y < 0)) throw new Error('裁剪吸附距离无效');
  const axis = (value: number, min: number, size: number, tolerance = 0) => {
    value = clamp(value, min, min + size);
    const left = value - min, right = min + size - value;
    if (left <= tolerance && left <= right) return min;
    if (right <= tolerance) return min + size;
    return Math.round(value);
  };
  const a = { x: axis(start.x, bounds.x, bounds.width, snap?.x), y: axis(start.y, bounds.y, bounds.height, snap?.y) };
  const b = { x: axis(end.x, bounds.x, bounds.width, snap?.x), y: axis(end.y, bounds.y, bounds.height, snap?.y) };
  let width = Math.abs(b.x - a.x), height = Math.abs(b.y - a.y);
  if (ratio) {
    const multiple = Math.floor(Math.min(width / ratio.width, height / ratio.height));
    width = multiple * ratio.width; height = multiple * ratio.height;
  }
  return { x: b.x < a.x ? a.x - width : a.x, y: b.y < a.y ? a.y - height : a.y, width, height };
}

export function cropInputRect(value: Rect, bounds: Rect, aspect: CropAspect): Rect {
  if (![value.x, value.y, value.width, value.height].every(Number.isFinite) || value.width < 1 || value.height < 1) throw new Error('裁剪区域至少为 1 × 1 像素，坐标必须为有限数值');
  const selection = cropSelection(value, { x: value.x + value.width, y: value.y + value.height }, bounds, aspect);
  if (selection.width < 1 || selection.height < 1) throw new Error('裁剪区域太小或超出范围，无法满足所选比例');
  return selection;
}

export interface Timeline<T> { past: T[]; present: T; future: T[] }
export function createTimeline<T>(present: T): Timeline<T> {
  return { past: [], present, future: [] };
}
export function commit<T>(state: Timeline<T>, present: T): Timeline<T> {
  if (state.present === present) return state;
  return { past: [...state.past, state.present].slice(-100), present, future: [] };
}
export function undo<T>(state: Timeline<T>): Timeline<T> {
  if (!state.past.length) return state;
  return { past: state.past.slice(0, -1), present: state.past[state.past.length - 1], future: [state.present, ...state.future] };
}
export function redo<T>(state: Timeline<T>): Timeline<T> {
  if (!state.future.length) return state;
  return { past: [...state.past, state.present], present: state.future[0], future: state.future.slice(1) };
}

export function imageAtPoint(document: EditorDocument, point: Point): string | undefined {
  let y = 0;
  for (const item of document.imageStack ?? []) {
    y += item.height;
    if (point.y < y || y === document.height && point.y === y) return item.id;
  }
  return undefined;
}

export function appendImageStack(document: EditorDocument, item: StackedImage, originalId: string): EditorDocument {
  if (!item.id || !item.name || item.name.length > 300 || ![item.width, item.height].every(n => Number.isInteger(n) && n > 0 && n <= 30000)) throw new Error('追加图片名称或尺寸无效');
  const stack = document.imageStack ?? [{ id: originalId, name: originalImageName, width: document.width, height: document.height }];
  if (stack.length >= 20) throw new Error('最多拼接 20 张图片');
  if (!originalId || stack.some(image => image.id === item.id)) throw new Error('拼接图片标识重复或无效');
  const width = Math.max(document.width, item.width), height = document.height + item.height;
  if (height > 30000 || width * height > 80_000_000) throw new Error('拼接尺寸每边最多 30000 像素，总计最多 8000 万像素');
  const next = { ...document, width, height, crop: { x: 0, y: 0, width, height }, imageStack: [...stack, item],
    annotations: document.annotations.map(a => a.imageId ? a : { ...a, imageId: document.imageStack ? imageAtPoint(document, a) : originalId }) };
  documentLayout(next);
  return next;
}

export function reorderImageStack(document: EditorDocument, id: string, direction: -1 | 1): EditorDocument {
  const stack = document.imageStack;
  const index = stack?.findIndex(image => image.id === id) ?? -1;
  if (!stack || index < 0) throw new Error('未找到拼接图片');
  if (direction !== -1 && direction !== 1) throw new Error('图片排序方向无效');
  const target = index + direction;
  if (target < 0 || target >= stack.length) return document;
  if (document.crop.x || document.crop.y || document.crop.width !== document.width || document.crop.height !== document.height) throw new Error('请先在裁剪工具中恢复原图范围，再调整图片顺序');
  const offsets = new Map<string, number>();
  let y = 0;
  for (const image of stack) { offsets.set(image.id, y); y += image.height; }
  const reordered = [...stack];
  [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
  const deltas = new Map<string, number>();
  y = 0;
  for (const image of reordered) { deltas.set(image.id, y - offsets.get(image.id)!); y += image.height; }
  const annotations = document.annotations.map(a => {
    const owner = a.imageId ?? imageAtPoint(document, a);
    const dy = owner ? deltas.get(owner) : undefined;
    if (dy === undefined) throw new Error('标注缺少有效的所属图片');
    const next = { ...a, imageId: owner, y: a.y + dy,
      ...(a.end ? { end: { ...a.end, y: a.end.y + dy } } : {}),
      ...(a.control ? { control: { ...a.control, y: a.control.y + dy } } : {}),
      ...(a.points ? { points: a.points.map(p => ({ ...p, y: p.y + dy })) } : {}) };
    const ys = [next.y, ...(next.end ? [next.end.y] : []), ...(next.control ? [next.control.y] : []), ...(next.points?.map(p => p.y) ?? []),
      ...(a.type !== 'text' && a.type !== 'arrow' && a.type !== 'line' ? [next.y + next.height] : [])];
    if (ys.some(value => value < -1e-6 || value > document.height + 1e-6)) throw new Error('跨图片标注重排后会超出画布，请先调整该标注');
    return next;
  });
  return { ...document, imageStack: reordered, annotations };
}
