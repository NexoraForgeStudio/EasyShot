import type { Annotation, EditorDocument, ImageLayer, Point, Rect } from './model.ts';
import type { TextMeasure } from './annotations.ts';
import { resizeBounds } from './annotations.ts';

export interface RotatedRaster {
  source: string;
  width: number;
  height: number;
}

const normalizeRotation = (degrees: number) => ((degrees % 360) + 360) % 360;

function rotatePoint(point: Point, width: number, height: number, clockwise: boolean): Point {
  return clockwise
    ? { x: height - point.y, y: point.x }
    : { x: point.y, y: width - point.x };
}

function pointBounds(points: readonly Point[]): Rect {
  const x = Math.min(...points.map(point => point.x));
  const y = Math.min(...points.map(point => point.y));
  return {
    x,
    y,
    width: Math.max(...points.map(point => point.x)) - x,
    height: Math.max(...points.map(point => point.y)) - y,
  };
}

function rotateBounds(bounds: Rect, width: number, height: number, clockwise: boolean): Rect {
  return pointBounds([
    rotatePoint({ x: bounds.x, y: bounds.y }, width, height, clockwise),
    rotatePoint({ x: bounds.x + bounds.width, y: bounds.y }, width, height, clockwise),
    rotatePoint({ x: bounds.x + bounds.width, y: bounds.y + bounds.height }, width, height, clockwise),
    rotatePoint({ x: bounds.x, y: bounds.y + bounds.height }, width, height, clockwise),
  ]);
}

function translatePoint(point: Point, dx: number, dy: number): Point {
  return { x: point.x + dx, y: point.y + dy };
}

export function rotateAnnotationForDocument(annotation: Annotation, width: number, height: number, clockwise: boolean, measure?: TextMeasure): Annotation {
  const localBounds = resizeBounds(annotation, measure);
  const center = { x: localBounds.x + localBounds.width / 2, y: localBounds.y + localBounds.height / 2 };
  const rotatedCenter = rotatePoint(center, width, height, clockwise);
  const dx = rotatedCenter.x - center.x;
  const dy = rotatedCenter.y - center.y;
  const rotation = normalizeRotation((annotation.rotation ?? 0) + (clockwise ? 90 : -90));
  if (annotation.type === 'arrow' || annotation.type === 'line' || annotation.type === 'freehand') {
    return {
      ...annotation,
      x: annotation.x + dx,
      y: annotation.y + dy,
      rotation,
      ...(annotation.end ? { end: translatePoint(annotation.end, dx, dy) } : {}),
      ...(annotation.control ? { control: translatePoint(annotation.control, dx, dy) } : {}),
      ...(annotation.points ? { points: annotation.points.map(point => translatePoint(point, dx, dy)) } : {}),
    };
  }
  if (annotation.type === 'text') {
    return {
      ...annotation,
      x: rotatedCenter.x - localBounds.width / 2,
      y: rotatedCenter.y - localBounds.height / 2,
      rotation,
    };
  }
  return {
    ...annotation,
    x: rotatedCenter.x - localBounds.height / 2,
    y: rotatedCenter.y - localBounds.width / 2,
    width: localBounds.height,
    height: localBounds.width,
    rotation,
  };
}

function rotateLayer(layer: ImageLayer, width: number, height: number, clockwise: boolean): ImageLayer {
  const layerWidth = layer.width * layer.scale;
  const layerHeight = layer.height * layer.scale;
  const center = { x: layer.x + layerWidth / 2, y: layer.y + layerHeight / 2 };
  const rotatedCenter = rotatePoint(center, width, height, clockwise);
  return {
    ...layer,
    x: rotatedCenter.x - layerWidth / 2,
    y: rotatedCenter.y - layerHeight / 2,
    rotation: normalizeRotation(layer.rotation + (clockwise ? 90 : -90)),
  };
}

export function rotateDocumentGeometry(document: EditorDocument, raster: RotatedRaster, clockwise: boolean, measure?: TextMeasure): EditorDocument {
  if (document.imageStack?.length) {
    throw new Error('多图纵向拼接暂不支持整图旋转；请切换到自由图片布局后重试');
  }
  if (document.flip?.horizontal || document.flip?.vertical) {
    throw new Error('请先关闭成图翻转，再旋转图片');
  }
  if (!Number.isInteger(raster.width) || !Number.isInteger(raster.height) ||
      raster.width !== document.height || raster.height !== document.width ||
      !raster.source.startsWith('data:image/png;base64,')) {
    throw new Error('旋转后的原图尺寸无效');
  }
  const crop = rotateBounds(document.crop, document.width, document.height, clockwise);
  return {
    ...document,
    source: raster.source,
    width: raster.width,
    height: raster.height,
    crop: {
      x: Math.round(crop.x),
      y: Math.round(crop.y),
      width: Math.round(crop.width),
      height: Math.round(crop.height),
    },
    annotations: document.annotations.map(annotation => rotateAnnotationForDocument(annotation, document.width, document.height, clockwise, measure)),
    ...(document.imageLayers ? { imageLayers: document.imageLayers.map(layer => rotateLayer(layer, document.width, document.height, clockwise)) } : {}),
  };
}
