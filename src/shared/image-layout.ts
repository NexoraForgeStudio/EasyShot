import type { Annotation, EditorDocument, ImageLayer, Point, Rect, StackedImage } from './model.js';
import { documentLayout } from './editor.ts';
import { resizeBounds, rotatedBounds, rotatePoint } from './annotations.ts';
import { transformAnnotationGroup } from './annotation-group.ts';

import type { TextMeasure as Measure } from './annotations.ts';
export type ImagePose = Partial<Pick<ImageLayer, 'x' | 'y' | 'scale' | 'rotation'>>;

export function imageLayerBounds(layer: ImageLayer): Rect {
  const width = layer.width * layer.scale, height = layer.height * layer.scale;
  const center = { x: layer.x + width / 2, y: layer.y + height / 2 };
  const corners = [{ x: layer.x, y: layer.y }, { x: layer.x + width, y: layer.y },
    { x: layer.x, y: layer.y + height }, { x: layer.x + width, y: layer.y + height }]
    .map(p => rotatePoint(p, center, layer.rotation));
  const x = Math.min(...corners.map(p => p.x)), y = Math.min(...corners.map(p => p.y));
  return { x, y, width: Math.max(...corners.map(p => p.x)) - x, height: Math.max(...corners.map(p => p.y)) - y };
}

// Compare outer edges (including adjacent edges) and like centres independently.
export function snapImagePosition(layers: readonly ImageLayer[], moving: ImageLayer, tolerance: number) {
  const box = imageLayerBounds(moving);
  const others = layers.filter(layer => layer.id !== moving.id).map(imageLayerBounds);
  function nearest(axis: 'x' | 'y', size: 'width' | 'height') {
    let offset = 0, guide: number | undefined;
    for (const other of others) {
      for (const [from, to] of [[0, 0], [1, 1], [0, 1], [1, 0], [0.5, 0.5]]) {
        const target = other[axis] + to * other[size];
        const delta = target - (box[axis] + from * box[size]);
        if (Math.abs(delta) <= tolerance && (guide === undefined || Math.abs(delta) < Math.abs(offset))) {
          offset = delta;
          guide = target;
        }
      }
    }
    return { offset, guide };
  }
  const x = nearest('x', 'width'), y = nearest('y', 'height');
  return { pose: { x: moving.x + x.offset, y: moving.y + y.offset }, guides: { x: x.guide, y: y.guide } };
}

export function hitTestImageLayers(layers: readonly ImageLayer[], point: Point): ImageLayer | undefined {
  return [...layers].reverse().find(layer => {
    const width = layer.width * layer.scale, height = layer.height * layer.scale;
    const p = rotatePoint(point, { x: layer.x + width / 2, y: layer.y + height / 2 }, -layer.rotation);
    return p.x >= layer.x && p.x <= layer.x + width && p.y >= layer.y && p.y <= layer.y + height;
  });
}

function offsetAnnotation(a: Annotation, dx: number, dy: number): Annotation {
  if (!dx && !dy) return a;
  return { ...a, x: a.x + dx, y: a.y + dy,
    ...(a.end ? { end: { x: a.end.x + dx, y: a.end.y + dy } } : {}),
    ...(a.control ? { control: { x: a.control.x + dx, y: a.control.y + dy } } : {}),
    ...(a.points ? { points: a.points.map(p => ({ x: p.x + dx, y: p.y + dy })) } : {}) };
}

export function transformImageLayer(document: EditorDocument, id: string, pose: ImagePose, measure?: Measure, preview = false): EditorDocument {
  const old = document.imageLayers?.find(layer => layer.id === id);
  if (!old) throw new Error('未找到需要调整的图片');
  if (document.crop.x || document.crop.y || document.crop.width !== document.width || document.crop.height !== document.height) throw new Error('请先在裁剪工具中恢复原图范围，再调整图片布局');
  const proposed = { ...old, ...pose };
  if (![proposed.x, proposed.y, proposed.scale, proposed.rotation].every(Number.isFinite) || proposed.scale < 0.05 || proposed.scale > 20) throw new Error('图片位置、角度或缩放无效（缩放为 5% 至 2000%）');
  const next = { ...proposed, rotation: ((proposed.rotation % 360) + 360) % 360 };
  if (next.x === old.x && next.y === old.y && next.scale === old.scale && next.rotation === old.rotation) return document;
  const factor = next.scale / old.scale, degrees = next.rotation - old.rotation;
  const members = document.annotations.filter(a => a.imageId === id).map(a => a.id);
  const annotations = factor === 1 && !degrees
    ? document.annotations.map(a => a.imageId === id ? offsetAnnotation(a, next.x - old.x, next.y - old.y) : a)
    : members.length ? transformAnnotationGroup(document.annotations, members, { scale: factor, degrees }, document.width, document.height, measure, {
      center: { x: old.x + old.width * old.scale / 2, y: old.y + old.height * old.scale / 2 },
      target: { x: next.x + next.width * next.scale / 2, y: next.y + next.height * next.scale / 2 },
    }) : document.annotations;
  const layers = document.imageLayers!.map(layer => layer.id === id ? next : layer);
  return normalizeImageLayout(document, layers, annotations, measure, preview, layers.length > 1 || factor < 1);
}

export function insertImageLayer(document: EditorDocument, item: StackedImage & { source: string }, position: Point, measure?: Measure): EditorDocument {
  if (!document.imageLayers?.length) throw new Error('未启用自由图片布局');
  if (document.crop.x || document.crop.y || document.crop.width !== document.width || document.crop.height !== document.height) throw new Error('请先在裁剪工具中恢复原图范围，再拖入图片布局');
  if (document.imageLayers.length >= 20) throw new Error('自由布局最多支持 20 张图片');
  if (document.imageLayers.some(layer => layer.id === item.id)) throw new Error('图片标识已存在');
  if (![position.x, position.y].every(Number.isFinite) || ![item.width, item.height].every(value => Number.isInteger(value) && value > 0)) throw new Error('图片位置或尺寸无效');
  const layer: ImageLayer = { ...item, ...position, scale: 1, rotation: 0 };
  return normalizeImageLayout(document, [...document.imageLayers, layer], document.annotations, measure);
}

function normalizeImageLayout(document: EditorDocument, layers: ImageLayer[], annotations: Annotation[], measure?: Measure, preview = false, trim = false): EditorDocument {
  const boxes = [...layers.map(imageLayerBounds), ...annotations.flatMap(a => [resizeBounds(a, measure), rotatedBounds(a, measure)])];
  // During a gesture the preview keeps its original coordinate system. Rebase only on commit.
  if (!trim) boxes.push({ x: 0, y: 0, width: document.width, height: document.height });
  const dx = -Math.floor(Math.min(...boxes.map(b => b.x)) + 1e-8);
  const dy = -Math.floor(Math.min(...boxes.map(b => b.y)) + 1e-8);
  const width = Math.ceil(Math.max(...boxes.map(b => b.x + b.width)) + dx - 1e-8);
  const height = Math.ceil(Math.max(...boxes.map(b => b.y + b.height)) + dy - 1e-8);
  if (width > 30000 || height > 30000 || width * height > 80_000_000) throw new Error('图片布局尺寸每边最多 30000 像素，总计最多 8000 万像素');
  if (preview) return { ...document, imageLayers: layers, annotations };
  if (dx || dy) {
    layers = layers.map(layer => ({ ...layer, x: layer.x + dx, y: layer.y + dy }));
    annotations = annotations.map(a => offsetAnnotation(a, dx, dy));
  }
  const result = { ...document, width, height, crop: { x: 0, y: 0, width, height }, imageLayers: layers, annotations };
  documentLayout(result);
  return result;
}

export function reorderImageLayer(document: EditorDocument, id: string, action: 'front' | 'back'): EditorDocument {
  const layers = document.imageLayers, index = layers?.findIndex(layer => layer.id === id) ?? -1;
  if (!layers || index < 0) throw new Error('未找到需要调整层级的图片');
  if (action !== 'front' && action !== 'back') throw new Error('图片层级操作无效');
  const target = action === 'front' ? layers.length - 1 : 0;
  if (index === target) return document;
  const next = [...layers]; next.splice(target, 0, ...next.splice(index, 1));
  return { ...document, imageLayers: next };
}
