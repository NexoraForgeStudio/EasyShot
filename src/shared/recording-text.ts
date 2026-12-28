import type { RecordingTextAlign, RecordingTextFont, RecordingTextLayer, RecordingTextWeight } from './model.js';
import { parseRecordingLayerAnimation, recordingAnimatedOverlayPosition } from './recording-animation.ts';
import { t } from './messages/index.ts';

export const MAX_RECORDING_TEXT_LAYERS = 64;
export const MIN_RECORDING_TEXT_MS = 100;
export const MAX_RECORDING_TEXT_CHARS = 200;
export const MAX_RECORDING_TEXT_LINES = 8;
/** A caption wraps at nine tenths of the picture, which keeps the box inside the frame on every anchor. */
export const RECORDING_TEXT_WRAP_RATIO = 0.9;
export const RECORDING_TEXT_FONTS: readonly RecordingTextFont[] = ['sans', 'serif', 'mono', 'kai', 'rounded'];
export const RECORDING_TEXT_WEIGHTS: readonly RecordingTextWeight[] = ['regular', 'bold'];
export const RECORDING_TEXT_ALIGNS: readonly RecordingTextAlign[] = ['left', 'center', 'right'];

const FONT_STACKS: Record<RecordingTextFont, string> = {
  sans: 'system-ui, "PingFang SC", "Helvetica Neue", Arial, sans-serif',
  serif: '"Songti SC", "Noto Serif CJK SC", Georgia, "Times New Roman", serif',
  kai: '"Kaiti SC", "STKaiti", "KaiTi", serif',
  rounded: '"Yuanti SC", "Hiragino Maru Gothic ProN", "Arial Rounded MT Bold", sans-serif',
  mono: '"SF Mono", Menlo, Consolas, "Courier New", monospace',
};
export function recordingTextFontStack(font: RecordingTextFont): string { return FONT_STACKS[font]; }

function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new Error(t('文字图层包含无效字段'));
  return value as Record<string, unknown>;
}
function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(t('文字图层数值须为 {min} 至 {max} 的整数', { min, max }));
  return value;
}
/** Anchors are whole percents so the stored project, the slider and the ffmpeg expression agree exactly. */
function anchor(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1 || Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) throw new Error(t('文字位置须为 0–100 的整数百分比'));
  return Math.round(value * 100) / 100;
}
function color(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) throw new Error(t('{label}须为 #rrggbb 颜色', { label: t(label) }));
  return value.toLowerCase();
}
export function recordingTextId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) throw new Error(t('文字图层标识无效'));
  return value;
}
function textValue(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_RECORDING_TEXT_CHARS) throw new Error(t('文字内容须为 1–{max} 个字符', { max: MAX_RECORDING_TEXT_CHARS }));
  // Only the newline survives as markup; everything else the canvas cannot draw is refused at the door.
  if (/[\x00-\x09\x0b-\x1f\x7f]/.test(value)) throw new Error(t('文字内容不能包含换行以外的控制字符'));
  if (value.split('\n').length > MAX_RECORDING_TEXT_LINES) throw new Error(t('文字内容最多 {max} 行', { max: MAX_RECORDING_TEXT_LINES }));
  return value;
}
export function parseRecordingTextLayer(value: unknown, duration: number): RecordingTextLayer {
  const v = object(value, ['id', 'text', 'start', 'end', 'x', 'y', 'size', 'opacity', 'font', 'weight', 'italic', 'align', 'color', 'background', 'backgroundOpacity', 'outline', 'animation']);
  const outline = v.outline === undefined ? undefined : object(v.outline, ['color','width']);
  const start = integer(v.start, 0, duration), end = integer(v.end, 0, duration);
  if (end - start < MIN_RECORDING_TEXT_MS) throw new Error(t('每段文字至少显示 {ms} 毫秒', { ms: MIN_RECORDING_TEXT_MS }));
  if (RECORDING_TEXT_FONTS.indexOf(v.font as RecordingTextFont) < 0
    || RECORDING_TEXT_WEIGHTS.indexOf(v.weight as RecordingTextWeight) < 0
    || RECORDING_TEXT_ALIGNS.indexOf(v.align as RecordingTextAlign) < 0) throw new Error(t('文字字体、粗细或对齐方式无效'));
  if (typeof v.italic !== 'boolean') throw new Error(t('文字斜体开关须为布尔值'));
  return {
    id: recordingTextId(v.id), text: textValue(v.text), start, end,
    x: anchor(v.x), y: anchor(v.y), size: integer(v.size, 8, 512), opacity: integer(v.opacity, 1, 100),
    font: v.font as RecordingTextFont, weight: v.weight as RecordingTextWeight, italic: v.italic, align: v.align as RecordingTextAlign,
    color: color(v.color, '文字颜色'), ...(v.background === undefined ? {} : { background: color(v.background, '文字背景色') }),
    ...(v.backgroundOpacity === undefined ? {} : { backgroundOpacity: integer(v.backgroundOpacity, 0, 100) }),
    ...(outline ? { outline: { color: color(outline.color, '描边颜色'), width: integer(outline.width, 1, 24) } } : {}),
    ...(v.animation === undefined ? {} : { animation: parseRecordingLayerAnimation(v.animation, end - start) }),
  };
}
export function parseRecordingTextLayers(value: unknown, duration: number): RecordingTextLayer[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_RECORDING_TEXT_LAYERS) throw new Error(t('最多保留 {count} 段文字', { count: MAX_RECORDING_TEXT_LAYERS }));
  const layers = value.map(entry => parseRecordingTextLayer(entry, duration));
  if (new Set(layers.map(layer => layer.id)).size !== layers.length) throw new Error(t('文字图层标识不能重复'));
  return layers;
}
export function defaultRecordingTextLayer(id: string, duration: number): RecordingTextLayer {
  return { id, text: t('在此输入文字'), start: 0, end: Math.max(MIN_RECORDING_TEXT_MS, Math.min(duration, 3000)),
    x: 0.5, y: 0.85, size: 48, opacity: 100, font: 'sans', weight: 'bold', italic: false, align: 'center', color: '#ffffff', background: '#000000' };
}
/** The nine placements the studio offers, each fixing the anchor and the alignment that reads correctly there. */
export function recordingTextPlacement(align: RecordingTextAlign, vertical: 'top' | 'middle' | 'bottom'): { x: number; y: number; align: RecordingTextAlign } {
  return { x: align === 'left' ? 0.05 : align === 'right' ? 0.95 : 0.5, y: vertical === 'top' ? 0.1 : vertical === 'bottom' ? 0.9 : 0.5, align };
}
export function recordingTextSeconds(ms: number): string { return (ms / 1000).toFixed(3); }
/** Where the sprite's top-left corner sits, expressed against the picture the overlay runs on. */
export function recordingTextPosition(layer: RecordingTextLayer): { x: string; y: string } {
  const x = Math.round(layer.x * 100), y = Math.round(layer.y * 100);
  const offsetX = layer.align === 'left' ? `main_w*${x}/100` : layer.align === 'right' ? `main_w*${x}/100-w` : `main_w*${x}/100-w/2`;
  return { x: offsetX, y: `main_h*${y}/100-h/2` };
}
/**
 * Text is burned into the joined picture on the output clock, so a caption keeps its place through
 * trimming, looping and reversal, and the same stage works on a merged project.
 */
export function recordingTextOverlayStage(layer: RecordingTextLayer, index: number, input: number | string, source: string, duration: number): string {
  const parsed = parseRecordingTextLayer(layer, duration), position = recordingAnimatedOverlayPosition(recordingTextPosition(parsed), parsed.animation, parsed.start, parsed.end);
  const sprite = typeof input === 'number' ? `${input}:v:0` : input;
  return `[${source}][${sprite}]overlay=x='${position.x}':y='${position.y}':eval=frame:format=auto:eof_action=pass:enable='gte(t,${recordingTextSeconds(parsed.start)})*lt(t,${recordingTextSeconds(parsed.end)})'[text${index}]`;
}
/** Greedy wrap that breaks over-long runs one character at a time, which is what CJK text needs. */
export function recordingTextLines(text: string, maxWidth: number, measure: (line: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const piece of paragraph.split(/(?<= )/)) {
      let rest = piece;
      while (rest && measure(line + rest) > maxWidth) {
        let cut = 1;
        while (cut < rest.length && measure(line + rest.slice(0, cut + 1)) <= maxWidth) cut++;
        line += rest.slice(0, cut);rest = rest.slice(cut);
        lines.push(line);line = '';
      }
      line += rest;
    }
    lines.push(line);
  }
  return lines;
}
export interface RecordingTextSprite { png: Uint8Array; width: number; height: number; frames?: number; holdFrame?: number }
export interface RecordingTextSpriteSpec extends Omit<RecordingTextLayer, 'id' | 'start' | 'end' | 'x' | 'y' | 'font'> { fontStack: string }
export function recordingTextSpriteSpec(layer: RecordingTextLayer): RecordingTextSpriteSpec {
  const parsed = parseRecordingTextLayer(layer, layer.end);
  return { text: parsed.text, size: parsed.size, opacity: parsed.opacity, weight: parsed.weight, italic: parsed.italic,
    align: parsed.align, color: parsed.color, ...(parsed.background === undefined ? {} : { background: parsed.background }),
    ...(parsed.outline ? { outline: parsed.outline } : {}),
    ...(parsed.backgroundOpacity === undefined ? {} : {backgroundOpacity:parsed.backgroundOpacity}),
    fontStack: recordingTextFontStack(parsed.font) };
}
/**
 * Draws one layer into `context`, resizing its canvas to the tight box, and reports that box.
 * The wrapping helper and line ceiling arrive as arguments because this body is stringified into the
 * sandboxed video canvas, which has no module scope to reach.
 */
export function drawRecordingTextSprite(context: CanvasRenderingContext2D, layer: RecordingTextSpriteSpec, video: { width: number; height: number },
  wrap: (text: string, maxWidth: number, measure: (line: string) => number) => string[] = recordingTextLines, maxLines = MAX_RECORDING_TEXT_LINES): { width: number; height: number } {
  const border = layer.outline?.width ?? 0;
  const maxWidth = Math.max(2, Math.round(video.width * RECORDING_TEXT_WRAP_RATIO) - border * 2);
  const font = `${layer.italic ? 'italic ' : ''}${layer.weight === 'bold' ? 700 : 400} ${layer.size}px ${layer.fontStack}`;
  context.font = font;
  const lines = wrap(layer.text, maxWidth, line => context.measureText(line).width);
  if (lines.length > maxLines) throw new Error(t('文字在画面内折成 {lines} 行，最多 {maxLines} 行，请缩短文字或减小字号', { lines: lines.length, maxLines }));
  const lineHeight = Math.max(1, Math.round(layer.size * 1.25)), pad = Math.max(4, border + 2, Math.round(layer.size * 0.4));
  const width = Math.max(2, Math.min(video.width, Math.ceil(Math.max(...lines.map(line => context.measureText(line).width))) + pad * 2));
  const height = Math.max(2, lineHeight * lines.length + pad * 2);
  if (width > 8192 || height > 8192 || width * height > 4_000_000) throw new Error(t('文字图层超过 8192 像素边长或 400 万像素上限，请减小字号'));
  context.canvas.width = width;context.canvas.height = height;
  context.font = font;context.textBaseline = 'middle';context.globalAlpha = layer.opacity / 100;
  if (layer.background) {
    context.globalAlpha = layer.opacity * (layer.backgroundOpacity ?? 100) / 10000;
    context.fillStyle = layer.background;context.beginPath();
    context.roundRect(0, 0, width, height, Math.min(Math.round(layer.size * 0.3), width / 2, height / 2));context.fill();
  }
  context.globalAlpha = layer.opacity / 100;
  context.fillStyle = layer.color;context.textAlign = layer.align;
  const anchorX = layer.align === 'left' ? pad : layer.align === 'right' ? width - pad : width / 2;
  if (layer.outline) {
    context.lineJoin = 'round';
    context.lineWidth = 2 * border;
    context.strokeStyle = layer.outline.color;
    lines.forEach((line, index) => context.strokeText(line, anchorX, pad + lineHeight * (index + 0.5)));
  }
  lines.forEach((line, index) => context.fillText(line, anchorX, pad + lineHeight * (index + 0.5)));
  return { width, height };
}

// ASR captions and manually authored titles share a track, but remain independent style groups.
export function isSpeechCaption(layer:RecordingTextLayer) { return layer.id.startsWith('asr_'); }
export function applyRecordingTextStyle(layers:RecordingTextLayer[], source:RecordingTextLayer) {
  const { x,y,size,opacity,font,weight,italic,align,color,background,backgroundOpacity,outline } = source;
  return layers.map(layer=>isSpeechCaption(layer) !== isSpeechCaption(source) ? layer : {
    ...layer, x,y,size,opacity,font,weight,italic,align,color,background,backgroundOpacity,outline,
  });
}
