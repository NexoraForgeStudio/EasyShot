import type { Annotation, ArrowStyle, EditorDocument, Point, Rect, TextVisual } from './model.js';
import { freehandBounds } from './editor.ts';
import { parseTextVisual, textVisualMetrics } from './text-style.ts';
import { parsePixelSeed } from './redaction.ts';

export type TextMeasure = (line: string, size: number, visual?: TextVisual) => number;
export type AnnotationProperties = Partial<Pick<Annotation, 'color' | 'stroke' | 'text' | 'textVisual' | 'counter' | 'opacity' | 'redaction' | 'strength' | 'pixelSeed' | 'filled' | 'cornerRadius' | 'lineStyle'>> & { fontSize?: number };
export const annotationFontSize = (stroke: number) => Math.max(16, stroke * 5);
export const annotationFont = (size: number, visual: TextVisual = 'plain') => `${visual === 'italic' ? 'italic ' : ''}${visual === 'bold' ? 800 : 600} ${size}px system-ui, sans-serif`;
export const defaultSpotlightOpacity = 0.6;

export function parseSpotlightOpacity(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.05 || value > 0.95) throw new Error('聚光区域外压暗程度必须为 5% 至 95%');
  return value;
}
export function setSpotlightOpacity(document: EditorDocument, value: number): EditorDocument {
  const opacity = parseSpotlightOpacity(value);
  return opacity === (document.spotlightOpacity ?? defaultSpotlightOpacity) ? document : { ...document, spotlightOpacity: opacity };
}

export function createCounter(annotations: readonly Annotation[], point: Point, size: number, color: string, width: number, height: number): Annotation {
  const counter = Math.max(0, ...annotations.filter(a => a.type === 'counter').map(a => a.counter ?? 0)) + 1;
  if (![point.x, point.y, size, width, height].every(Number.isFinite) || size < 16 || size > 320 || size > width || size > height || !/^#[a-f0-9]{6}$/i.test(color)) throw new Error('计数标注尺寸或坐标无效（直径 16 至 320 像素，且不超过原图）');
  if (counter > 999) throw new Error('计数标注最大编号为 999，请修改或删除已有计数标注');
  return { id: crypto.randomUUID(), type: 'counter', counter, color, stroke: 4,
    x: Math.max(0, Math.min(width - size, point.x - size / 2)), y: Math.max(0, Math.min(height - size, point.y - size / 2)), width: size, height: size };
}

export function annotationPaintOrder(annotations: readonly Annotation[]): Annotation[] {
  return [...annotations.filter(a => a.type !== 'redact' && a.type !== 'spotlight'),
    ...annotations.filter(a => a.type === 'spotlight'),
    ...annotations.filter(a => a.type === 'redact' && a.redaction && a.redaction !== 'opaque'),
    ...annotations.filter(a => a.type === 'redact' && (!a.redaction || a.redaction === 'opaque'))];
}

export function rotateAnnotation(a: Annotation, degrees: number): Annotation {
  if (!Number.isFinite(degrees)) throw new Error('旋转角度必须为有限数值');
  const remainder = degrees % 360, rotation = remainder < 0 ? remainder + 360 : remainder;
  if (Math.abs(rotation - (a.rotation ?? 0)) < 1e-9) return a;
  if (rotation) return { ...a, rotation };
  const { rotation: _rotation, ...rest } = a;
  return rest;
}
export function rotatePoint(point: Point, center: Point, degrees: number): Point {
  if (![point.x, point.y, center.x, center.y, degrees].every(Number.isFinite)) throw new Error('旋转坐标或角度无效');
  const angle = degrees * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  return { x: center.x + (point.x - center.x) * cos - (point.y - center.y) * sin,
    y: center.y + (point.x - center.x) * sin + (point.y - center.y) * cos };
}
export function rotationCenter(a: Annotation, measure?: TextMeasure): Point {
  const b = resizeBounds(a, measure);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
export function rotatedBounds(a: Annotation, measure?: TextMeasure): Rect {
  const b = resizeBounds(a, measure);
  if (!a.rotation) return b;
  const center = rotationCenter(a, measure);
  return pointBounds([{ x: b.x, y: b.y }, { x: b.x + b.width, y: b.y },
    { x: b.x + b.width, y: b.y + b.height }, { x: b.x, y: b.y + b.height }]
    .map(p => rotatePoint(p, center, a.rotation!)));
}

export type AnnotationOrder = 'up' | 'down' | 'front' | 'back';
export function reorderAnnotation(annotations: Annotation[], id: string, action: AnnotationOrder): Annotation[] {
  if (!['up', 'down', 'front', 'back'].includes(action)) throw new Error('不支持的图层顺序操作');
  const index = annotations.findIndex(a => a.id === id);
  if (index < 0) throw new Error('未找到需要重排的标注');
  if (annotations[index].type === 'redact') throw new Error('打码固定在隐私层，不参与图层重排');
  if (annotations[index].type === 'spotlight') throw new Error('聚光区域固定在统一效果层，不参与图层重排');
  const slots = annotations.flatMap((a, i) => a.type === 'redact' || a.type === 'spotlight' ? [] : [i]);
  const from = slots.indexOf(index);
  const to = action === 'front' ? slots.length - 1 : action === 'back' ? 0
    : Math.max(0, Math.min(slots.length - 1, from + (action === 'up' ? 1 : -1)));
  if (from === to) return annotations;
  const ordinary = slots.map(i => annotations[i]), next = [...annotations];
  ordinary.splice(to, 0, ...ordinary.splice(from, 1));
  slots.forEach((slot, i) => { next[slot] = ordinary[i]; });
  return next;
}

function segmentEnd(a: Annotation): Point {
  if (!a.end) throw new Error('线段缺少终点坐标');
  return a.end;
}
export function arrowHead(a: Annotation): [Point, Point, Point] {
  const end = segmentEnd(a), control = a.arrowStyle === 'curve' ? curveControl(a) : a;
  const from = control.x === end.x && control.y === end.y ? a : control;
  const angle = Math.atan2(end.y - from.y, end.x - from.x), length = Math.max(10, a.stroke * 3.5);
  const wing = (direction: number) => ({
    x: end.x - length * Math.cos(angle + direction * Math.PI / 6),
    y: end.y - length * Math.sin(angle + direction * Math.PI / 6),
  });
  return [end, wing(-1), wing(1)];
}

function curveControl(a: Annotation): Point {
  if (!a.control || ![a.control.x, a.control.y].every(Number.isFinite)) throw new Error('曲线箭头缺少有效控制点');
  return a.control;
}

export function setArrowStyle(a: Annotation, style: ArrowStyle, width: number, height: number): Annotation {
  if (a.type !== 'arrow' || !['solid', 'open', 'double', 'curve'].includes(style)) throw new Error('箭头样式无效');
  const end = segmentEnd(a);
  if (![a.x, a.y, end.x, end.y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) throw new Error('箭头坐标或画布尺寸无效');
  if ((a.arrowStyle ?? 'solid') === style) {
    if (style === 'curve') curveControl(a);
    return a;
  }
  const { arrowStyle: _style, control: _control, ...base } = a;
  if (style === 'solid') return base;
  return { ...base, arrowStyle: style, ...(style === 'curve' ? { control: {
    x: Math.max(0, Math.min(width, (a.x + end.x) / 2 - (end.y - a.y) / 4)),
    y: Math.max(0, Math.min(height, (a.y + end.y) / 2 + (end.x - a.x) / 4)),
  } } : {}) };
}

export function arrowHeads(a: Annotation): [Point, Point, Point][] {
  const end = segmentEnd(a);
  return a.arrowStyle === 'double' ? [arrowHead(a), arrowHead({ ...a, x: end.x, y: end.y, end: { x: a.x, y: a.y } })] : [arrowHead(a)];
}

function quadratic(start: Point, control: Point, end: Point, t: number): Point {
  return { x: (1 - t) ** 2 * start.x + 2 * t * (1 - t) * control.x + t * t * end.x,
    y: (1 - t) ** 2 * start.y + 2 * t * (1 - t) * control.y + t * t * end.y };
}

export function arrowPath(a: Annotation): Point[] {
  const start = { x: a.x, y: a.y }, end = segmentEnd(a);
  if (a.arrowStyle !== 'curve') return [start, end];
  const points = [start];
  const split = (p: Point, control: Point, q: Point, depth: number) => {
    // Quadratic midpoint/chord error is at most 0.25 source pixels.
    if (depth === 10 || Math.hypot(p.x - 2 * control.x + q.x, p.y - 2 * control.y + q.y) <= 1) { points.push(q); return; }
    const left = { x: (p.x + control.x) / 2, y: (p.y + control.y) / 2 };
    const right = { x: (q.x + control.x) / 2, y: (q.y + control.y) / 2 };
    const middle = { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 };
    split(p, left, middle, depth + 1); split(middle, right, q, depth + 1);
  };
  split(start, curveControl(a), end, 0);
  return points;
}

function arrowExtrema(a: Annotation): Point[] {
  const end = segmentEnd(a), points: Point[] = [{ x: a.x, y: a.y }, end];
  if (a.arrowStyle === 'curve') {
    const control = curveControl(a);
    for (const axis of ['x', 'y'] as const) {
      const divisor = a[axis] - 2 * control[axis] + end[axis];
      const t = divisor ? (a[axis] - control[axis]) / divisor : 0;
      if (t > 0 && t < 1) points.push(quadratic(a, control, end, t));
    }
  }
  return points;
}

function pointBounds(points: readonly Point[]): Rect {
  const x = Math.min(...points.map(p => p.x)), y = Math.min(...points.map(p => p.y));
  return { x, y, width: Math.max(...points.map(p => p.x)) - x, height: Math.max(...points.map(p => p.y)) - y };
}

export function annotationBounds(a: Annotation, measure?: TextMeasure): Rect {
  if (a.type === 'line') return pointBounds([a, segmentEnd(a)]);
  if (a.type === 'arrow') return pointBounds([...arrowExtrema(a), ...arrowHeads(a).flat()]);
  if (a.type === 'text') {
    if (!measure) throw new Error('文字标注需要实际字体测量');
    const size = annotationFontSize(a.stroke), lines = (a.text ?? '').split('\n');
    const metrics = textVisualMetrics(size, a.textVisual);
    return { x: a.x, y: a.y, width: Math.max(...lines.map(line => measure(line, size, a.textVisual))) + metrics.extraWidth,
      height: size * (1 + (lines.length - 1) * 1.3) + metrics.extraHeight };
  }
  return { x: a.x, y: a.y, width: a.width, height: a.height };
}

function distance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
function contains(p: Point, r: Rect, margin: number): boolean {
  return p.x >= r.x - margin && p.x <= r.x + r.width + margin && p.y >= r.y - margin && p.y <= r.y + r.height + margin;
}
function hit(a: Annotation, p: Point, tolerance: number, measure?: TextMeasure): boolean {
  if (a.rotation) p = rotatePoint(p, rotationCenter(a, measure), -a.rotation);
  if (a.type === 'text') return contains(p, annotationBounds(a, measure), tolerance);
  if (a.type === 'highlight' || a.type === 'spotlight') return contains(p, a, tolerance);
  if (a.type === 'counter') return Math.hypot(p.x - a.x - a.width / 2, p.y - a.y - a.height / 2) <= a.width / 2 + tolerance;
  if (a.type === 'redact') return contains(p, { x: Math.floor(a.x), y: Math.floor(a.y), width: Math.ceil(a.width + 1), height: Math.ceil(a.height + 1) }, tolerance);
  const margin = tolerance + a.stroke / 2;
  if (a.type === 'line') return distance(p, a, segmentEnd(a)) <= margin;
  if (a.type === 'freehand') {
    if (!a.points?.length) throw new Error('画笔缺少有效坐标');
    return a.points.some((point, i, points) => distance(p, points[Math.max(0, i - 1)], point) <= margin);
  }
  if (a.type === 'arrow') {
    const path = arrowPath(a);
    if (path.some((point, i) => i > 0 && distance(p, path[i - 1], point) <= margin + (a.arrowStyle === 'curve' ? 0.25 : 0))) return true;
    return arrowHeads(a).some(([end, left, right]) => {
      if (a.arrowStyle === 'open') return distance(p, end, left) <= margin || distance(p, end, right) <= margin;
      const cross = (u: Point, v: Point) => (v.x - u.x) * (p.y - u.y) - (v.y - u.y) * (p.x - u.x);
      const signs = [cross(end, left), cross(left, right), cross(right, end)];
      return signs.every(n => n >= 0) || signs.every(n => n <= 0)
        || distance(p, end, left) <= tolerance || distance(p, left, right) <= tolerance || distance(p, right, end) <= tolerance;
    });
  }
  if (!contains(p, a, margin)) return false;
  if (a.filled && (a.type === 'rectangle' && contains(p, a, 0) || a.type === 'ellipse' && a.width > 0 && a.height > 0
    && ((p.x - a.x - a.width / 2) / (a.width / 2)) ** 2 + ((p.y - a.y - a.height / 2) / (a.height / 2)) ** 2 <= 1)) return true;
  const points = a.type === 'ellipse'
    ? Array.from({ length: 129 }, (_, i) => ({ x: a.x + a.width / 2 * (1 + Math.cos(i * Math.PI / 64)), y: a.y + a.height / 2 * (1 + Math.sin(i * Math.PI / 64)) }))
    : [{ x: a.x, y: a.y }, { x: a.x + a.width, y: a.y }, { x: a.x + a.width, y: a.y + a.height }, { x: a.x, y: a.y + a.height }, { x: a.x, y: a.y }];
  return points.some((point, i) => i > 0 && distance(p, points[i - 1], point) <= margin);
}

export function hitTestAnnotations(annotations: readonly Annotation[], point: Point, tolerance: number, measure?: TextMeasure): Annotation | undefined {
  if (![point.x, point.y, tolerance].every(Number.isFinite) || tolerance < 0) throw new Error('标注命中坐标无效');
  return annotationPaintOrder(annotations).reverse().find(a => hit(a, point, tolerance, measure));
}

function movementBounds(a: Annotation, measure?: TextMeasure): Rect {
  const base = a.type === 'arrow' || a.type === 'line' ? resizeBounds(a)
    : a.type === 'text' ? { x: a.x, y: a.y, width: 0, height: 0 } : a;
  if (!a.rotation) return base;
  const visual = rotatedBounds(a, measure);
  return pointBounds([base, visual, { x: base.x + base.width, y: base.y + base.height },
    { x: visual.x + visual.width, y: visual.y + visual.height }]);
}
export function translateAnnotation(a: Annotation, dx: number, dy: number, width: number, height: number, measure?: TextMeasure): Annotation {
  if (![dx, dy, width, height].every(Number.isFinite) || width <= 0 || height <= 0) throw new Error('标注移动坐标无效');
  const bounds = movementBounds(a, measure);
  dx = Math.max(Math.min(0, -bounds.x), Math.min(Math.max(0, width - bounds.x - bounds.width), dx));
  dy = Math.max(Math.min(0, -bounds.y), Math.min(Math.max(0, height - bounds.y - bounds.height), dy));
  if (!dx && !dy) return a;
  return { ...a, x: a.x + dx, y: a.y + dy,
    ...(a.end ? { end: { x: a.end.x + dx, y: a.end.y + dy } } : {}),
    ...(a.control ? { control: { x: a.control.x + dx, y: a.control.y + dy } } : {}),
    ...(a.points ? { points: a.points.map(p => ({ x: p.x + dx, y: p.y + dy })) } : {}) };
}

function selectionMembers(annotations: Annotation[], selectedIds: readonly string[]) {
  const ids = new Set(selectedIds), members = annotations.filter(a => ids.has(a.id));
  if (!ids.size || ids.size !== selectedIds.length || members.length !== ids.size) throw new Error('选择为空、重复或包含不存在的标注');
  return { ids, members };
}
export function translateAnnotations(annotations: Annotation[], selectedIds: readonly string[], dx: number, dy: number, width: number, height: number, measure?: TextMeasure): Annotation[] {
  if (![dx, dy, width, height].every(Number.isFinite) || width <= 0 || height <= 0) throw new Error('标注移动坐标无效');
  const { ids, members } = selectionMembers(annotations, selectedIds), bounds = members.map(a => movementBounds(a, measure));
  dx = Math.max(...bounds.map(b => Math.min(0, -b.x)), Math.min(dx, ...bounds.map(b => Math.max(0, width - b.x - b.width))));
  dy = Math.max(...bounds.map(b => Math.min(0, -b.y)), Math.min(dy, ...bounds.map(b => Math.max(0, height - b.y - b.height))));
  if (!dx && !dy) return annotations;
  return annotations.map(a => ids.has(a.id) ? translateAnnotation(a, dx, dy, width, height, measure) : a);
}
export function deleteAnnotations(annotations: Annotation[], selectedIds: readonly string[]): Annotation[] {
  const { ids } = selectionMembers(annotations, selectedIds);
  return annotations.filter(a => !ids.has(a.id));
}

export function applyTextEdit(document: EditorDocument, candidate: Annotation, value: string, existing: boolean): EditorDocument {
  if (candidate.type !== 'text') throw new Error('只有文字标注可直接编辑');
  if (value.length > 300) throw new Error('标注文字最多为 300 个字符');
  const current = document.annotations.find(a => a.id === candidate.id);
  if (existing && (!current || current.type !== 'text')) throw new Error('未找到需要编辑的文字标注');
  if (!existing && current) throw new Error('文字标注标识已存在');
  if (!value.trim()) return existing ? { ...document, annotations: document.annotations.filter(a => a.id !== candidate.id) } : document;
  if (!existing && document.annotations.length >= 2000) throw new Error('最多保留 2000 个标注，请删除部分标注后重试');
  const annotation = editAnnotation(current ?? candidate, { text: value });
  if (annotation === current) return document;
  return { ...document, annotations: existing ? document.annotations.map(a => a.id === annotation.id ? annotation : a) : [...document.annotations, annotation] };
}

export function editAnnotation(a: Annotation, patch: AnnotationProperties): Annotation {
  if (patch.textVisual !== undefined) {
    if (a.type !== 'text') throw new Error('只有文字标注可使用文字视觉样式');
    parseTextVisual(patch.textVisual);
  }
  if (a.type === 'spotlight' && Object.keys(patch).length) throw new Error('聚光区域仅编辑几何位置；请使用统一聚光设置调整压暗程度');
  if (a.type === 'redact' && Object.keys(patch).some(key => key !== 'redaction' && key !== 'strength' && key !== 'pixelSeed')) throw new Error('打码不支持修改颜色或普通样式');
  if (patch.filled !== undefined && (typeof patch.filled !== 'boolean' || a.type !== 'rectangle' && a.type !== 'ellipse')) throw new Error('实心填充仅支持矩形和椭圆，且必须为布尔值');
  if (patch.opacity !== undefined && (a.type !== 'highlight' || !Number.isFinite(patch.opacity) || patch.opacity < 0.05 || patch.opacity > 0.8)) throw new Error('荧光笔不透明度必须为 5% 至 80%');
  if (patch.counter !== undefined && (a.type !== 'counter' || !Number.isInteger(patch.counter) || patch.counter < 1 || patch.counter > 999)) throw new Error('计数编号必须为 1 至 999 的整数');
  if (patch.redaction !== undefined && (a.type !== 'redact' || !['opaque', 'blur', 'box-blur', 'pixelate', 'random-pixelate'].includes(patch.redaction))) throw new Error('打码类型无效');
  if (patch.strength !== undefined && (a.type !== 'redact' || !Number.isInteger(patch.strength) || patch.strength < 1 || patch.strength > 64)) throw new Error('打码强度必须为 1 至 64 的整数');
  if (patch.cornerRadius !== undefined && (a.type !== 'rectangle' || !Number.isFinite(patch.cornerRadius) || patch.cornerRadius < 0 || patch.cornerRadius > 64)) throw new Error('矩形圆角必须为 0 至 64 像素');
  if (patch.lineStyle !== undefined && (!['rectangle', 'ellipse', 'line', 'arrow'].includes(a.type) || !['solid', 'dashed', 'dotted'].includes(patch.lineStyle))) throw new Error('该标注不支持所选线型');
  const redaction = patch.redaction ?? a.redaction ?? 'opaque';
  if (patch.pixelSeed !== undefined) {
    parsePixelSeed(patch.pixelSeed);
    if (a.type !== 'redact' || redaction !== 'random-pixelate') throw new Error('随机种子只能用于随机像素化打码');
  }
  const pixelSeed = a.type === 'redact' && redaction === 'random-pixelate' ? parsePixelSeed(patch.pixelSeed ?? a.pixelSeed) : undefined;
  if (patch.fontSize !== undefined && (a.type !== 'text' || !Number.isFinite(patch.fontSize) || patch.fontSize < 16 || patch.fontSize > 320)) throw new Error('文字大小必须为 16 至 320 像素');
  const color = patch.color ?? a.color;
  const stroke = patch.fontSize !== undefined && patch.fontSize !== annotationFontSize(a.stroke) ? patch.fontSize / 5 : patch.stroke ?? a.stroke;
  if (!/^#[a-f0-9]{6}$/i.test(color) || !Number.isFinite(stroke) || stroke < 1 || stroke > 64) throw new Error('标注颜色或线条粗细无效（1 至 64 像素）');
  const text = a.type === 'text' ? patch.text ?? a.text : a.text;
  if (a.type === 'text' && (!text?.trim() || text.length > 300)) throw new Error('标注文字必须为 1 至 300 个字符，不能仅为空白');
  if (patch.text !== undefined && a.type !== 'text') throw new Error('只有文字标注可修改文字');
  const next = { ...a, color, stroke, ...(a.type === 'text' ? { text } : {}),
    ...(patch.opacity !== undefined ? { opacity: patch.opacity } : {}), ...(patch.counter !== undefined ? { counter: patch.counter } : {}),
    ...(patch.redaction !== undefined ? { redaction: patch.redaction } : {}), ...(patch.strength !== undefined ? { strength: patch.strength } : {}),
    ...(patch.filled !== undefined ? { filled: patch.filled } : {}),
    ...(patch.cornerRadius !== undefined ? { cornerRadius: patch.cornerRadius } : {}),
    ...(patch.lineStyle !== undefined ? { lineStyle: patch.lineStyle } : {}) };
  if (patch.textVisual === 'plain') delete next.textVisual;
  else if (patch.textVisual !== undefined) next.textVisual = patch.textVisual;
  if (pixelSeed !== undefined) next.pixelSeed = pixelSeed;
  else delete next.pixelSeed;
  return color === a.color && stroke === a.stroke && text === a.text && (next.textVisual ?? 'plain') === (a.textVisual ?? 'plain') && (next.opacity ?? 0.35) === (a.opacity ?? 0.35) && next.counter === a.counter && (next.redaction ?? 'opaque') === (a.redaction ?? 'opaque') && (next.strength ?? 12) === (a.strength ?? 12) && next.pixelSeed === a.pixelSeed && (next.filled ?? false) === (a.filled ?? false) && (next.cornerRadius ?? 0) === (a.cornerRadius ?? 0) && (next.lineStyle ?? 'solid') === (a.lineStyle ?? 'solid') ? a : next;
}

export type ResizeHandle = 'nw' | 'ne' | 'sw' | 'se';
export function resizeBounds(a: Annotation, measure?: TextMeasure): Rect {
  return a.type === 'arrow' ? pointBounds([a, segmentEnd(a), ...(a.arrowStyle === 'curve' ? [curveControl(a)] : [])]) : annotationBounds(a, measure);
}

export function resizeAnnotation(a: Annotation, target: Rect, width: number, height: number, measure?: TextMeasure): Annotation {
  if (![target.x, target.y, target.width, target.height, width, height].every(Number.isFinite) || width <= 0 || height <= 0) throw new Error('对象尺寸必须为有限数值');
  if (target.x < 0 || target.y < 0 || target.x + target.width > width || target.y + target.height > height) throw new Error('对象尺寸超出原图范围');
  const old = resizeBounds(a, measure), path = a.type === 'arrow' || a.type === 'line' || a.type === 'freehand';
  if (path && ((!old.width && target.width !== 0) || (!old.height && target.height !== 0))) throw new Error('水平或竖直线的零尺寸方向不能拉伸');
  if (target.width < (path && !old.width ? 0 : 1) || target.height < (path && !old.height ? 0 : 1)) throw new Error('对象非零方向的尺寸至少为 1 像素');
  if (a.type === 'counter' && (Math.abs(target.width - target.height) > 1e-6 || target.width < 16 || target.width > 320)) throw new Error('计数标注必须为直径 16 至 320 像素的圆形');
  if ((['x', 'y', 'width', 'height'] as const).every(key => Math.abs(target[key] - old[key]) < 1e-6)) return a;
  if (a.type === 'text') {
    const fontSize = annotationFontSize(a.stroke) * target.height / old.height;
    const next = editAnnotation(a, { fontSize }), actual = annotationBounds(next, measure);
    if (Math.abs(actual.width - target.width) > 1e-6) throw new Error('文字尺寸必须按实际字号等比缩放');
    return { ...next, x: target.x, y: target.y };
  }
  const map = (p: Point): Point => ({
    x: Math.max(0, Math.min(width, target.x + (old.width ? (p.x - old.x) / old.width * target.width : 0))),
    y: Math.max(0, Math.min(height, target.y + (old.height ? (p.y - old.y) / old.height * target.height : 0))),
  });
  if (a.type === 'arrow' || a.type === 'line') {
    const start = map(a), end = map(segmentEnd(a));
    return { ...a, ...start, width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y), end,
      ...(a.control ? { control: map(a.control) } : {}) };
  }
  if (a.type === 'freehand') {
    if (!a.points?.length) throw new Error('画笔缺少有效坐标');
    const points = a.points.map(map);
    return { ...a, ...freehandBounds(points), points };
  }
  return { ...a, ...target };
}

export function resizeFromHandle(a: Annotation, handle: ResizeHandle, point: Point, width: number, height: number, proportional = false, measure?: TextMeasure): Annotation {
  if (![point.x, point.y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) throw new Error('缩放控制点坐标无效');
  if (a.rotation) {
    const center = rotationCenter(a, measure), old = resizeBounds(a, measure);
    const { rotation, ...local } = a;
    const next = resizeFromHandle(local, handle, rotatePoint(point, center, -rotation), width, height, proportional, measure);
    if (next === local) return a;
    const bounds = resizeBounds(next, measure), east = handle.endsWith('e'), south = handle.startsWith('s');
    const anchor = (r: Rect) => ({ x: r.x + (east ? 0 : r.width), y: r.y + (south ? 0 : r.height) });
    const fixed = rotatePoint(anchor(old), center, rotation);
    const moved = rotatePoint(anchor(bounds), rotationCenter(next, measure), rotation);
    const dx = fixed.x - moved.x, dy = fixed.y - moved.y;
    const base = movementBounds(next);
    if (base.x + dx < -1e-6 || base.y + dy < -1e-6 || base.x + base.width + dx > width + 1e-6 || base.y + base.height + dy > height + 1e-6) {
      throw new Error('旋转后缩放超出原图坐标范围，请先移动标注');
    }
    return { ...translateAnnotation(next, dx, dy, width, height), rotation };
  }
  const old = resizeBounds(a, measure), left = handle.endsWith('w'), top = handle.startsWith('n');
  if (!old.width && !old.height) throw new Error('单点标注无法缩放，请调整线条粗细');
  if ((!old.width || !old.height) && a.type !== 'arrow' && a.type !== 'line' && a.type !== 'freehand') throw new Error('退化标注请使用尺寸输入调整大小');
  const anchor = { x: old.x + (left ? old.width : 0), y: old.y + (top ? old.height : 0) };
  if (anchor.x < 0 || anchor.x > width || anchor.y < 0 || anchor.y > height) throw new Error('固定控制点超出原图范围，请先移动标注');
  const available = { width: left ? anchor.x : width - anchor.x, height: top ? anchor.y : height - anchor.y };
  let w = old.width ? Math.max(1, Math.min(available.width, (left ? -1 : 1) * (point.x - anchor.x))) : 0;
  let h = old.height ? Math.max(1, Math.min(available.height, (top ? -1 : 1) * (point.y - anchor.y))) : 0;
  if (a.type === 'text' || a.type === 'counter' || proportional) {
    const scale = Math.min(Math.max(old.width ? w / old.width : 0, old.height ? h / old.height : 0),
      old.width ? available.width / old.width : Infinity, old.height ? available.height / old.height : Infinity);
    if (a.type === 'text') {
      const boundsAt = (size: number) => annotationBounds(editAnnotation(a, { fontSize: size }), measure);
      const fits = (size: number) => { const bounds = boundsAt(size); return bounds.width <= available.width && bounds.height <= available.height; };
      if (!fits(16)) throw new Error('剩余空间不足以容纳最小 16 像素文字，请先移动标注');
      let size = Math.max(16, Math.min(320, Math.round(annotationFontSize(a.stroke) * scale * 10) / 10));
      if (!fits(size)) {
        let low = 16, high = size;
        for (let i = 0; i < 24; i++) { const middle = (low + high) / 2; if (fits(middle)) low = middle; else high = middle; }
        size = Math.floor(low * 10) / 10;
      }
      const actual = boundsAt(size); w = actual.width; h = actual.height;
    } else if (a.type === 'counter') {
      w = h = Math.min(Math.max(16, old.width * scale), 320, available.width, available.height);
    } else { w = old.width * scale; h = old.height * scale; }
  }
  return resizeAnnotation(a, { x: anchor.x - (left ? w : 0), y: anchor.y - (top ? h : 0), width: w, height: h }, width, height, measure);
}
