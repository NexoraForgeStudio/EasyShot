import type { RecordingBeauty, RecordingKeying, RecordingMask, RecordingMaskShape, RecordingPicture, RecordingPictureTransform } from './model.js';
import { t } from './messages/index.ts';

export const defaultRecordingPictureTransform: RecordingPictureTransform = { x: 0, y: 0, scale: 100, rotation: 0 };
export const defaultRecordingMask: RecordingMask = { shape: 'ellipse', x: 50, y: 50, width: 60, height: 60, rotation: 0, feather: 10, invert: false };
export const MASK_SHAPES: readonly { id: RecordingMaskShape; label: string }[] = [
  { id: 'linear', label: '线性' },
  { id: 'mirror', label: '镜面' },
  { id: 'rectangle', label: '矩形' },
  { id: 'ellipse', label: '圆形' },
];

function object(value: unknown, keys: string[], message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new Error(message);
  return value as Record<string, unknown>;
}
function integer(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(t('{label}须为 {min} 至 {max} 的整数', { label: t(label), min, max }));
  return value;
}
export function parseRecordingPictureTransform(value: unknown): RecordingPictureTransform {
  const v = object(value, ['x', 'y', 'scale', 'rotation'], t('画面位置包含无效字段'));
  return {
    x: integer(v.x, -200, 200, '画面位置 X'), y: integer(v.y, -200, 200, '画面位置 Y'),
    scale: integer(v.scale, 10, 400, '画面缩放'), rotation: integer(v.rotation, -180, 180, '画面角度'),
  };
}
export function parseRecordingMask(value: unknown): RecordingMask {
  const v = object(value, ['shape', 'x', 'y', 'width', 'height', 'rotation', 'feather', 'invert'], t('蒙版包含无效字段'));
  if (!MASK_SHAPES.some(shape => shape.id === v.shape)) throw new Error(t('蒙版形状无效'));
  if (typeof v.invert !== 'boolean') throw new Error(t('蒙版反转须为布尔开关'));
  return {
    shape: v.shape as RecordingMaskShape, x: integer(v.x, 0, 100, '蒙版位置 X'), y: integer(v.y, 0, 100, '蒙版位置 Y'),
    width: integer(v.width, 1, 100, '蒙版宽度'), height: integer(v.height, 1, 100, '蒙版高度'),
    rotation: integer(v.rotation, -180, 180, '蒙版角度'), feather: integer(v.feather, 0, 100, '蒙版羽化'), invert: v.invert,
  };
}
export function parseRecordingKeying(value: unknown): RecordingKeying {
  const v = object(value, ['color', 'similarity', 'smoothness'], t('色度抠图包含无效字段'));
  if (typeof v.color !== 'string' || !/^#[a-fA-F0-9]{6}$/.test(v.color)) throw new Error(t('抠图颜色须为 #RRGGBB'));
  return {
    color: v.color.toLowerCase(), similarity: integer(v.similarity, 1, 100, '抠图强度'),
    smoothness: integer(v.smoothness, 0, 100, '抠图平滑'),
  };
}
export function parseRecordingBeauty(value: unknown): RecordingBeauty {
  const v = object(value, ['smooth', 'whiten'], t('美颜包含无效字段'));
  return { smooth: integer(v.smooth, 0, 100, '磨皮'), whiten: integer(v.whiten, 0, 100, '美白') };
}
export function parseRecordingPicture(value: unknown): RecordingPicture {
  const v = object(value, ['transform', 'mask', 'keying', 'beauty'], t('画面效果包含无效字段'));
  return {
    ...(v.transform === undefined ? {} : { transform: parseRecordingPictureTransform(v.transform) }),
    ...(v.mask === undefined ? {} : { mask: parseRecordingMask(v.mask) }),
    ...(v.keying === undefined ? {} : { keying: parseRecordingKeying(v.keying) }),
    ...(v.beauty === undefined ? {} : { beauty: parseRecordingBeauty(v.beauty) }),
  };
}
/** Neutral parts are dropped so clearing a control removes the field instead of pinning a default. */
export function normalizeRecordingPicture(value: RecordingPicture | undefined): RecordingPicture | undefined {
  if (!value) return undefined;
  const picture: RecordingPicture = {};
  if (value.transform) {
    const transform = parseRecordingPictureTransform(value.transform);
    if (transform.x || transform.y || transform.scale !== defaultRecordingPictureTransform.scale || transform.rotation) picture.transform = transform;
  }
  if (value.mask) picture.mask = parseRecordingMask(value.mask);
  if (value.keying) picture.keying = parseRecordingKeying(value.keying);
  if (value.beauty) {
    const beauty = parseRecordingBeauty(value.beauty);
    if (beauty.smooth || beauty.whiten) picture.beauty = beauty;
  }
  return Object.keys(picture).length ? picture : undefined;
}
export function activeRecordingPicture(value: RecordingPicture | undefined): RecordingPicture | undefined {
  return normalizeRecordingPicture(value);
}
export function recordingTransformPlacement(transform: RecordingPictureTransform | undefined, size: { width: number; height: number }) {
  const t = transform === undefined ? defaultRecordingPictureTransform : parseRecordingPictureTransform(transform);
  return {
    scale: t.scale / 100, rotation: t.rotation,
    offsetX: Math.round(t.x / 100 * size.width), offsetY: Math.round(t.y / 100 * size.height),
  };
}
/** Content stages run before the transparent canvas placement in both the preview and the export. */
export function recordingTransformContentFilters(transform: RecordingPictureTransform | undefined, size: { width: number; height: number }): string[] {
  if (transform === undefined) return [];
  const t = parseRecordingPictureTransform(transform), stages: string[] = [];
  let width = size.width, height = size.height;
  if (t.scale !== 100) {
    width = Math.max(2, Math.round(size.width * t.scale / 100)); height = Math.max(2, Math.round(size.height * t.scale / 100));
    stages.push(`scale=w=${width}:h=${height}:flags=bicubic`, 'format=rgba');
  }
  if (t.rotation !== 0) {
    if (!stages.length) stages.push('format=rgba');
    // Rotating into the content's own bounding box avoids clipping the corners before placement.
    const radians = Math.abs(t.rotation) * Math.PI / 180, cos = Math.abs(Math.cos(radians)), sin = Math.abs(Math.sin(radians));
    const rotatedWidth = Math.max(2, Math.ceil(width * cos + height * sin)), rotatedHeight = Math.max(2, Math.ceil(width * sin + height * cos));
    stages.push(`rotate=a=${t.rotation}*PI/180:ow=${rotatedWidth}:oh=${rotatedHeight}:c=black@0`, 'format=rgba');
  }
  return stages;
}
export interface RecordingKeyingSettings { color: readonly [number, number, number]; similarity: number; blend: number }
function decimal(value: number): string { return Number(value.toFixed(4)).toString(); }
/** One mapping feeds the live pixel loop and the colorkey filter, so preview and export key the same colours. */
export function recordingKeyingSettings(keying: RecordingKeying | undefined): RecordingKeyingSettings | undefined {
  if (keying === undefined) return undefined;
  const k = parseRecordingKeying(keying), color = k.color.slice(1);
  return {
    color: [parseInt(color.slice(0, 2), 16), parseInt(color.slice(2, 4), 16), parseInt(color.slice(4, 6), 16)],
    similarity: Number((0.001 + k.similarity / 100 * 0.499).toFixed(4)),
    blend: k.smoothness === 0 ? 0 : Number(Math.max(0.001, k.smoothness / 100 * 0.5).toFixed(4)),
  };
}
export function recordingKeyingStage(keying: RecordingKeying | undefined): string | undefined {
  const settings = recordingKeyingSettings(keying);
  if (!settings) return undefined;
  const color = settings.color.map(value => value.toString(16).padStart(2, '0')).join('');
  return `format=rgba,colorkey=color=0x${color}:similarity=${decimal(settings.similarity)}:blend=${decimal(settings.blend)}`;
}
export interface RecordingBeautySettings { sigma: number; opacity: number; gain: number }
/** Smoothing rides an RGBA overlay of a blurred copy; whitening is a per-channel gain, both LGPL. */
export function recordingBeautySettings(beauty: RecordingBeauty | undefined): RecordingBeautySettings | undefined {
  if (beauty === undefined) return undefined;
  const b = parseRecordingBeauty(beauty);
  if (!b.smooth && !b.whiten) return undefined;
  return {
    sigma: Number((1 + b.smooth / 100 * 7).toFixed(2)), opacity: Number((b.smooth / 100 * 0.75).toFixed(3)),
    gain: Number((1 + b.whiten / 100 * 0.35).toFixed(3)),
  };
}
function clamp(value: number): number { return Math.max(0, Math.min(255, value)); }
/**
 * Rasterizes the mask with 2×2 supersampling. RGB stays white so multiplying it into the
 * keyed picture only changes alpha, which is what both `blend` and the preview use.
 */
export function recordingPictureMaskRgba(width: number, height: number, value: RecordingMask): Uint8Array {
  const mask = parseRecordingMask(value), rgba = new Uint8Array(width * height * 4);
  const centerX = mask.x / 100 * width, centerY = mask.y / 100 * height;
  const halfWidth = Math.max(0.5, mask.width / 100 * width / 2), halfHeight = Math.max(0.5, mask.height / 100 * height / 2);
  const radians = mask.rotation * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
  const feather = Math.max(0.5, mask.feather / 100 * Math.min(halfWidth, halfHeight));
  const samples = [0.25, 0.75];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let total = 0;
    for (const sy of samples) for (const sx of samples) {
      const dx = x + sx - centerX, dy = y + sy - centerY;
      const u = cos * dx + sin * dy, v = -sin * dx + cos * dy;
      let distance: number;
      if (mask.shape === 'rectangle') distance = Math.min(halfWidth - Math.abs(u), halfHeight - Math.abs(v));
      else if (mask.shape === 'ellipse') distance = (1 - Math.sqrt((u / halfWidth) ** 2 + (v / halfHeight) ** 2)) * Math.min(halfWidth, halfHeight);
      else if (mask.shape === 'linear') distance = -v;
      else distance = halfHeight - Math.abs(v);
      total += Math.max(0, Math.min(1, distance / feather + 0.5));
    }
    const alpha = Math.round(total / 4 * 255);
    const index = (y * width + x) * 4;
    rgba[index] = 255; rgba[index + 1] = 255; rgba[index + 2] = 255;
    rgba[index + 3] = mask.invert ? 255 - clamp(alpha) : clamp(alpha);
  }
  return rgba;
}
