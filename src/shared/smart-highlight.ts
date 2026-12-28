import type { Annotation, EditorDocument, OcrTextLine, Rect } from './model.js';

const maxLines = 10000;
const maxPixels = 4_000_000;

function object(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('文字识别布局数据无效');
}
function finite(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('文字识别坐标无效');
  return value;
}
function line(value: unknown): OcrTextLine {
  object(value);
  const x = finite(value.x), y = finite(value.y), width = finite(value.width), height = finite(value.height);
  const confidence = finite(value.confidence), angle = finite(value.angle);
  if (x < 0 || y < 0 || width <= 0 || height <= 0 || confidence < 0 || confidence > 100 || Math.abs(angle) > 90) {
    throw new Error('文字识别范围、置信度或方向无效');
  }
  return { x, y, width, height, confidence, angle };
}

export function ocrTextLines(blocks: unknown): OcrTextLine[] {
  if (!Array.isArray(blocks) || blocks.length > maxLines) throw new Error('文字识别引擎未返回有效布局');
  const result: OcrTextLine[] = [];
  for (const block of blocks) {
    object(block);
    if (!Array.isArray(block.paragraphs) || block.paragraphs.length > maxLines) throw new Error('文字识别段落无效');
    for (const paragraph of block.paragraphs) {
      object(paragraph);
      if (!Array.isArray(paragraph.lines)) throw new Error('文字识别行布局无效');
      for (const entry of paragraph.lines) {
        object(entry); object(entry.bbox); object(entry.baseline);
        const x = finite(entry.bbox.x0), y = finite(entry.bbox.y0);
        const dx = finite(entry.baseline.x1) - finite(entry.baseline.x0);
        const dy = finite(entry.baseline.y1) - finite(entry.baseline.y0);
        result.push(line({ x, y, width: finite(entry.bbox.x1) - x, height: finite(entry.bbox.y1) - y,
          confidence: entry.confidence, angle: dx === 0 ? 90 : Math.atan(dy / dx) * 180 / Math.PI }));
        if (result.length > maxLines) throw new Error('文字识别行数过多，请缩小标记范围');
      }
    }
  }
  return result;
}

function target(document: EditorDocument, id: string): Annotation {
  const annotation = document.annotations.find(a => a.id === id);
  if (!annotation || annotation.type !== 'highlight') throw new Error('请先选择一个荧光标记');
  if ((annotation.rotation ?? 0) % 360 !== 0) throw new Error('旋转荧光标记暂不支持智能匹配，请手动调整');
  const crop = document.crop;
  if (![annotation.x, annotation.y, annotation.width, annotation.height].every(Number.isFinite) ||
      annotation.width <= 0 || annotation.height <= 0 || annotation.x < crop.x || annotation.y < crop.y ||
      annotation.x + annotation.width > crop.x + crop.width || annotation.y + annotation.height > crop.y + crop.height) {
    throw new Error('请将荧光标记完整移入当前裁剪区域，并保留有效尺寸');
  }
  return annotation;
}

export function highlightRecognitionDocument(document: EditorDocument, id: string): EditorDocument {
  const annotation = target(document, id), crop = document.crop;
  const padding = Math.max(32, Math.min(256, annotation.height * 2));
  const x = Math.max(Math.ceil(crop.x), Math.floor(annotation.x - 32));
  const y = Math.max(Math.ceil(crop.y), Math.floor(annotation.y - padding));
  const right = Math.min(Math.floor(crop.x + crop.width), Math.ceil(annotation.x + annotation.width + 32));
  const bottom = Math.min(Math.floor(crop.y + crop.height), Math.ceil(annotation.y + annotation.height + padding));
  if ((right - x) * (bottom - y) > maxPixels) throw new Error('匹配范围过大，最多识别 400 万像素，请缩小荧光标记');
  const { frame: _frame, flip: _flip, ...rest } = document;
  return { ...rest, crop: { x, y, width: right - x, height: bottom - y },
    annotations: document.annotations.filter(a => a.id !== id) };
}

export function matchHighlightHeight(document: EditorDocument, id: string, context: Rect, layout: unknown): Annotation {
  const annotation = target(document, id);
  if (!Array.isArray(layout) || layout.length > maxLines) throw new Error('文字识别引擎未返回有效行布局');
  if (![context.x, context.y, context.width, context.height].every(Number.isFinite) ||
      context.width <= 0 || context.height <= 0 || context.width * context.height > maxPixels ||
      context.x < document.crop.x || context.y < document.crop.y ||
      context.x + context.width > document.crop.x + document.crop.width ||
      context.y + context.height > document.crop.y + document.crop.height) throw new Error('文字识别采样范围无效');
  const lines = layout.map(value => {
    const result = line(value);
    if (result.x + result.width > context.width || result.y + result.height > context.height) throw new Error('文字识别坐标超出采样范围');
    return result;
  }).filter(line => context.x + line.x < annotation.x + annotation.width && context.x + line.x + line.width > annotation.x &&
    context.y + line.y < annotation.y + annotation.height && context.y + line.y + line.height > annotation.y);
  if (!lines.length) throw new Error('没有识别到与标记重叠的文字，请手动调整或重新绘制');
  if (lines.length !== 1) throw new Error('标记与多行文字重叠，匹配不确定，请缩小到单行或手动调整');
  const selected = lines[0];
  if (selected.confidence < 60) throw new Error('文字识别置信度低于 60%，未修改标记，请手动调整');
  if (Math.abs(selected.angle) > 5) throw new Error('仅支持水平文字，倾斜文字请手动调整');
  if (selected.y === 0 || selected.y + selected.height === context.height) throw new Error('文字触及识别边界，可能被截断，请手动调整');
  const padding = Math.max(1, Math.round(selected.height * 0.1));
  const y = Math.max(document.crop.y, context.y + selected.y - padding);
  const height = Math.min(document.crop.y + document.crop.height, context.y + selected.y + selected.height + padding) - y;
  return y === annotation.y && height === annotation.height ? annotation : { ...annotation, y, height };
}
