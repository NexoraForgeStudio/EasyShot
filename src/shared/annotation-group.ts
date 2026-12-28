import type { Annotation, Point, Rect } from './model.js';
import { annotationFontSize, editAnnotation, resizeBounds, rotateAnnotation, rotatedBounds, rotatePoint, rotationCenter } from './annotations.ts';
import { freehandBounds, maxFreehandPoints } from './editor.ts';

import type { TextMeasure as Measure } from './annotations.ts';
export function annotationGroupBounds(annotations: readonly Annotation[], measure?: Measure): Rect {
  if (!annotations.length) throw new Error('请选择需要变换的标注');
  const boxes = annotations.map(a => rotatedBounds(a, measure));
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
  return { x, y, width: Math.max(...boxes.map(b => b.x + b.width)) - x, height: Math.max(...boxes.map(b => b.y + b.height)) - y };
}
function inside(points: readonly Point[], width: number, height: number) {
  if (![width, height].every(n => Number.isFinite(n) && n > 0) ||
    points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < -1e-6 || p.y < -1e-6 || p.x > width + 1e-6 || p.y > height + 1e-6)) {
    throw new Error('变换或节点坐标超出原图范围；请移动对象或减小变换后重试');
  }
}
export function transformAnnotationGroup(annotations: Annotation[], ids: readonly string[], transform: { scale: number; degrees: number }, width: number, height: number, measure?: Measure, frame?: { center: Point; target: Point }): Annotation[] {
  const selected = new Set(ids), members = annotations.filter(a => selected.has(a.id));
  const { scale, degrees } = transform;
  if (ids.length < (frame ? 1 : 2) || selected.size !== ids.length || selected.size !== members.length) throw new Error('整体变换需要有效且不同的标注');
  if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite(degrees)) throw new Error('整体变换比例或角度无效');
  if (scale === 1 && degrees % 360 === 0 && !frame) return annotations;
  const box = frame ? undefined : annotationGroupBounds(members, measure);
  const center = frame?.center ?? { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
  return annotations.map(a => {
    if (!selected.has(a.id)) return a;
    const oldCenter = rotationCenter(a, measure), scaledCenter = { x: center.x + (oldCenter.x - center.x) * scale, y: center.y + (oldCenter.y - center.y) * scale };
    const rotated = rotatePoint(scaledCenter, center, degrees);
    const target = { x: rotated.x + (frame ? frame.target.x - center.x : 0), y: rotated.y + (frame ? frame.target.y - center.y : 0) };
    const map = (p: Point) => ({ x: target.x + (p.x - oldCenter.x) * scale, y: target.y + (p.y - oldCenter.y) * scale });
    const size = resizeBounds(a, measure);
    let next: Annotation = { ...a, ...map(a), width: a.width * scale, height: a.height * scale, stroke: a.type === 'spotlight' ? a.stroke : a.stroke * scale,
      ...(a.end ? { end: map(a.end) } : {}), ...(a.points ? { points: a.points.map(map) } : {}) };
    if (a.control) next.control = map(a.control);
    if (a.type === 'text') {
      const styled = editAnnotation(a, { fontSize: annotationFontSize(a.stroke) * scale });
      next.stroke = styled.stroke;
    }
    if (!Number.isFinite(next.stroke) || next.stroke < 1 || next.stroke > 64) throw new Error('整体缩放后的线宽须为 1 至 64 像素');
    if (a.type === 'counter' && (next.width < 16 || next.width > 320)) throw new Error('整体缩放后的计数直径须为 16 至 320 像素');
    if (a.type !== 'text' && a.type !== 'arrow' && a.type !== 'line' && a.type !== 'freehand' && (next.width < 1 || next.height < 1)) throw new Error('整体缩放后的非零尺寸至少为 1 像素');
    if (a.type === 'freehand') next = { ...next, ...freehandBounds(next.points!) };
    next = rotateAnnotation(next, (a.rotation ?? 0) + degrees);
    const bounds = resizeBounds(next, measure), visual = rotatedBounds(next, measure);
    if (!frame) inside([next, ...(next.end ? [next.end] : []), ...(next.control ? [next.control] : []), ...(next.points ?? []),
      { x: bounds.x + bounds.width, y: bounds.y + bounds.height }, visual,
      { x: visual.x + visual.width, y: visual.y + visual.height }], width, height);
    if (!size.width && !size.height && a.type === 'text') throw new Error('无法测量文字标注');
    return next;
  });
}
export function annotationNodes(annotation: Annotation): Point[] {
  const points = (annotation.type === 'arrow' || annotation.type === 'line') && annotation.end ? [{ x: annotation.x, y: annotation.y }, annotation.end, ...(annotation.arrowStyle === 'curve' && annotation.control ? [annotation.control] : [])]
    : annotation.type === 'freehand' && annotation.points?.length ? annotation.points : undefined;
  if (!points) throw new Error('请选择直线、箭头或画笔路径');
  const center = rotationCenter(annotation);
  return points.map(p => annotation.rotation ? rotatePoint(p, center, annotation.rotation) : { ...p });
}
function withNodes(a: Annotation, points: Point[], width: number, height: number): Annotation {
  inside(points, width, height);
  const { rotation: _rotation, ...base } = a;
  if (a.type === 'arrow' || a.type === 'line') return { ...base, ...points[0], width: Math.abs(points[1].x - points[0].x), height: Math.abs(points[1].y - points[0].y), end: points[1],
    ...(a.arrowStyle === 'curve' ? { control: points[2] } : {}) };
  return { ...base, ...freehandBounds(points), points };
}
function nodeIndex(points: readonly Point[], index: number) {
  if (!Number.isSafeInteger(index) || index < 0 || index >= points.length) throw new Error('路径节点序号无效');
}
export function editAnnotationNode(a: Annotation, index: number, point: Point, width: number, height: number): Annotation {
  const points = annotationNodes(a);nodeIndex(points, index);
  if (points[index].x === point.x && points[index].y === point.y) return a;
  points[index] = { ...point };return withNodes(a, points, width, height);
}
export function insertAnnotationNode(a: Annotation, index: number, width: number, height: number): Annotation {
  const points = annotationNodes(a);nodeIndex(points, index);
  if (a.type !== 'freehand' || points.length >= maxFreehandPoints) throw new Error('仅画笔可插入节点，每笔最多 4096 个点');
  const from = points[index], to = points[Math.min(index + 1, points.length - 1)];
  points.splice(index + 1, 0, { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });return withNodes(a, points, width, height);
}
export function removeAnnotationNode(a: Annotation, index: number, width: number, height: number): Annotation {
  const points = annotationNodes(a);nodeIndex(points, index);
  if (a.type !== 'freehand' || points.length <= 1) throw new Error('直线和箭头端点不能删除，画笔至少保留一个节点');
  points.splice(index, 1);return withNodes(a, points, width, height);
}
