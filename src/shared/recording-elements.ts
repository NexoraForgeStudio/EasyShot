import { legacyCredit } from './legacy-media.ts';
import type { RecordingElementImage, RecordingElementKind, RecordingElementLayer } from './model.js';
import { MIN_RECORDING_TEXT_MS, recordingTextId, recordingTextSeconds } from './recording-text.ts';
import { parseRecordingLayerAnimation, recordingAnimatedOverlayPosition } from './recording-animation.ts';
import { t } from './messages/index.ts';

export const MAX_RECORDING_ELEMENT_LAYERS = 12;
export const MAX_RECORDING_ELEMENT_IMAGE_BYTES = 4 * 1024 * 1024;
export const RECORDING_ELEMENT_KINDS: readonly RecordingElementKind[] = ['rectangle', 'ellipse', 'triangle', 'line', 'arrow', 'speech', 'emoji', 'image'];

function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new Error(t('元素图层包含无效字段'));
  return value as Record<string, unknown>;
}
function integer(value: unknown, min: number, max: number, label = '元素图层数值'): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(t('{label}须为 {min} 至 {max} 的整数', { label: t(label), min, max }));
  return value;
}
function percentage(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) throw new Error(t('{label}须为 {min} 至 {max} 的整数百分比', { label: t(label), min: Math.round(min * 100), max: Math.round(max * 100) }));
  return Math.round(value * 100) / 100;
}
function color(value: unknown): string {
  if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) throw new Error(t('元素颜色须为 #rrggbb'));
  return value.toLowerCase();
}
function emoji(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || Array.from(value).length > 16 || /[\x00-\x1f\x7f]/.test(value)) throw new Error(t('Emoji 须为 1–16 个可见字符'));
  return value;
}
function image(value: unknown): RecordingElementImage {
  const v = object(value, ['dataUrl', 'width', 'height', 'name', 'stock']);
  if (typeof v.dataUrl !== 'string' || /^https?:/i.test(v.dataUrl)) throw new Error(t('图片元素须为本地 data:image URL'));
  const match = v.dataUrl.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw new Error(t('图片元素须为 PNG、JPEG 或 WebP'));
  const payload = match[2], padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  if (Math.floor(payload.length * 3 / 4) - padding > MAX_RECORDING_ELEMENT_IMAGE_BYTES) throw new Error(t('图片超过 {size} MB 上限', { size: MAX_RECORDING_ELEMENT_IMAGE_BYTES / 1024 / 1024 }));
  const width = integer(v.width, 1, 8192, '图片宽度'), height = integer(v.height, 1, 8192, '图片高度');
  if (width * height > 16_000_000) throw new Error(t('图片宽高超过 1600 万像素'));
  if (typeof v.name !== 'string' || !v.name.trim() || v.name.length > 120 || /[\/\\\x00-\x1f\x7f]/.test(v.name)) throw new Error(t('图片名称无效'));
  return { dataUrl: v.dataUrl, width, height, name: v.name.trim(), ...legacyCredit(v.stock, 'image') };
}

export function parseRecordingElementLayer(value: unknown, duration: number): RecordingElementLayer {
  const v = object(value, ['id', 'kind', 'start', 'end', 'x', 'y', 'width', 'height', 'rotation', 'opacity', 'color', 'value', 'image', 'animation']);
  if (RECORDING_ELEMENT_KINDS.indexOf(v.kind as RecordingElementKind) < 0) throw new Error(t('元素类型无效'));
  const start = integer(v.start, 0, duration), end = integer(v.end, 0, duration);
  if (end - start < MIN_RECORDING_TEXT_MS) throw new Error(t('每个元素至少显示 {ms} 毫秒', { ms: MIN_RECORDING_TEXT_MS }));
  if (v.kind !== 'emoji' && v.value !== undefined) throw new Error(t('非 Emoji 元素不能包含 Emoji 文字'));
  if (v.kind === 'emoji' && v.value === undefined) throw new Error(t('Emoji 元素缺少 Emoji 文字'));
  if (v.kind === 'image' && v.image === undefined) throw new Error(t('图片元素缺少本地图片'));
  if (v.kind !== 'image' && v.image !== undefined) throw new Error(t('形状或 Emoji 元素不能包含本地图片'));
  return {
    id: recordingTextId(v.id), kind: v.kind as RecordingElementKind, start, end,
    x: percentage(v.x, 0, 1, '元素横坐标'), y: percentage(v.y, 0, 1, '元素纵坐标'),
    width: percentage(v.width, 0.02, 1, '元素宽度'), height: percentage(v.height, 0.02, 1, '元素高度'),
    rotation: integer(v.rotation, -180, 180, '元素旋转角度'), opacity: integer(v.opacity, 1, 100, '元素不透明度'),
    color: color(v.color), ...(v.kind === 'emoji' ? { value: emoji(v.value) } : {}),
    ...(v.kind === 'image' ? { image: image(v.image) } : {}),
    ...(v.animation === undefined ? {} : { animation: parseRecordingLayerAnimation(v.animation, end - start) }),
  };
}
export function parseRecordingElementLayers(value: unknown, duration: number): RecordingElementLayer[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_RECORDING_ELEMENT_LAYERS) throw new Error(t('最多保留 {count} 个元素', { count: MAX_RECORDING_ELEMENT_LAYERS }));
  const layers = value.map(entry => parseRecordingElementLayer(entry, duration));
  if (new Set(layers.map(layer => layer.id)).size !== layers.length) throw new Error(t('元素图层标识不能重复'));
  return layers;
}
export function defaultRecordingElementLayer(kind: RecordingElementKind, id: string, duration: number): RecordingElementLayer {
  if (RECORDING_ELEMENT_KINDS.indexOf(kind) < 0) throw new Error(t('元素类型无效'));
  if (kind === 'image') throw new Error(t('本地图片元素须通过文件导入'));
  const emojiLayer = kind === 'emoji', strokeLayer = kind === 'line' || kind === 'arrow';
  return {
    id: recordingTextId(id), kind, start: 0, end: duration,
    x: 0.5, y: 0.5, width: strokeLayer ? 0.3 : emojiLayer ? 0.15 : 0.2, height: strokeLayer ? 0.05 : emojiLayer ? 0.15 : 0.2,
    rotation: 0, opacity: 100, color: emojiLayer ? '#ffffff' : '#e56b5e', ...(emojiLayer ? { value: '😀' } : {}),
  };
}

/** The unrotated content box and the transparent sprite box that contains every rotated corner. */
export function recordingElementBox(layer: RecordingElementLayer, video: { width: number; height: number }): { contentWidth: number; contentHeight: number; width: number; height: number } {
  const contentWidth = Math.max(2, Math.round(layer.width * video.width)), contentHeight = Math.max(2, Math.round(layer.height * video.height));
  const radians = Math.abs(layer.rotation) * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
  return { contentWidth, contentHeight, width: Math.max(2, Math.round(contentWidth * cos + contentHeight * sin)), height: Math.max(2, Math.round(contentWidth * sin + contentHeight * cos)) };
}
export function recordingElementOverlayStage(layer: RecordingElementLayer, index: number, input: number | string, source: string, duration: number): string {
  const parsed = parseRecordingElementLayer(layer, duration);
  const x = Math.round(parsed.x * 100), y = Math.round(parsed.y * 100);
  const position = recordingAnimatedOverlayPosition({ x: `main_w*${x}/100-w/2`, y: `main_h*${y}/100-h/2` }, parsed.animation, parsed.start, parsed.end);
  const sprite = typeof input === 'number' ? `${input}:v:0` : input;
  return `[${source}][${sprite}]overlay=x='${position.x}':y='${position.y}':eval=frame:format=auto:eof_action=pass:enable='between(t,${recordingTextSeconds(parsed.start)},${recordingTextSeconds(parsed.end)})'[element${index}]`;
}
/**
 * Draws one element into a transparent, tightly rotated sprite. This body is stringified for the
 * sandboxed canvas, so it must stay free of module-scope references.
 */
export function drawRecordingElementSprite(context: CanvasRenderingContext2D, layer: RecordingElementLayer, video: { width: number; height: number },
  box: (layer: RecordingElementLayer, video: { width: number; height: number }) => ReturnType<typeof recordingElementBox> = recordingElementBox,
  image?: CanvasImageSource): { width: number; height: number } {
  // An unrotated full-frame still needs no transparent gutter or animation atlas.
  const still = layer.kind === 'image' && layer.width === 1 && layer.height === 1 && !layer.rotation && !layer.animation;
  const size = box(layer, video), pad = still ? 0 : Math.max(2, Math.round(Math.min(size.contentWidth, size.contentHeight) * 0.04));
  const width = size.width + pad * 2, height = size.height + pad * 2;
  if (width > 8192 || height > 8192 || width * height > (still ? 16_000_000 : 4_000_000)) throw new Error(t('元素图层超过 8192 像素边长或 400 万像素上限'));
  context.canvas.width = width;context.canvas.height = height;context.clearRect(0, 0, width, height);
  context.save();context.translate(width / 2, height / 2);context.rotate(layer.rotation * Math.PI / 180);
  context.globalAlpha = layer.opacity / 100;context.fillStyle = layer.color;
  const w = size.contentWidth, h = size.contentHeight, left = -w / 2, top = -h / 2;
  if (layer.kind === 'line' || layer.kind === 'arrow') {
    const thickness = Math.max(2, h * 0.55), head = Math.max(thickness * 2.2, Math.min(w * 0.4, h * 3));
    context.strokeStyle = layer.color;context.fillStyle = layer.color;
    context.lineWidth = thickness;context.lineCap = 'round';
    context.beginPath();
    context.moveTo(left + thickness / 2, 0);
    context.lineTo(left + w - (layer.kind === 'arrow' ? head : thickness / 2), 0);
    context.stroke();
    if (layer.kind === 'arrow') {
      context.beginPath();
      context.moveTo(left + w, 0);
      context.lineTo(left + w - head, -head * 0.55);
      context.lineTo(left + w - head, head * 0.55);
      context.closePath();context.fill();
    }
  } else {
    context.beginPath();
    if (layer.kind === 'rectangle') {
      context.roundRect(left, top, w, h, Math.min(w, h) * 0.08);
    } else if (layer.kind === 'ellipse') {
      context.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
    } else if (layer.kind === 'triangle') {
      context.moveTo(0, top);context.lineTo(left + w, top + h);context.lineTo(left, top + h);context.closePath();
    } else if (layer.kind === 'speech') {
      const radius = Math.min(w, h) * 0.12, tail = Math.min(w, h) * 0.18;
      context.roundRect(left, top, w, h - tail, radius);
      context.moveTo(left + w * 0.18, top + h - tail);
      context.lineTo(left + w * 0.12, top + h);
      context.lineTo(left + w * 0.42, top + h - tail);
      context.closePath();
    }
    if (layer.kind === 'emoji') {
      context.textAlign = 'center';context.textBaseline = 'middle';
      context.font = `${Math.max(2, Math.round(h * 0.9))}px "Apple Color Emoji", "Segoe UI Emoji", sans-serif`;
      context.fillText(layer.value ?? '😀', 0, 0, w);
    } else if (layer.kind === 'image') {
      if (!image) throw new Error(t('图片元素尚未加载'));
      const sourceWidth = Number((image as CanvasImageSource & { naturalWidth?: number }).naturalWidth) || w;
      const sourceHeight = Number((image as CanvasImageSource & { naturalHeight?: number }).naturalHeight) || h;
      const scale = Math.min(w / sourceWidth, h / sourceHeight), drawWidth = sourceWidth * scale, drawHeight = sourceHeight * scale;
      context.drawImage(image, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
    } else context.fill();
  }
  context.restore();
  return { width, height };
}
