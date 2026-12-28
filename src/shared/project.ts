import { documentLayout, freehandBounds, maxDrawingPoints, maxFreehandPoints, parseDocumentFlip } from './editor.ts';
import type { Annotation, EditorDocument, FrameStyle, ImageLayer, ProjectFile, Rect, StackedImage } from './model.js';
import { parseFrameStyle } from './frame.ts';
import { imageLayerBounds } from './image-layout.ts';
import { parseSpotlightOpacity } from './annotations.ts';
import { parseTextVisual } from './text-style.ts';
import { parsePixelSeed } from './redaction.ts';
import { parseMockupStyle } from './mockup.ts';

export const maxProjectBytes = 75 * 1024 * 1024;
const maxSourceLength = Math.ceil(50 * 1024 * 1024 / 3) * 4 + 22;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('项目对象格式无效');
  return value as Record<string, unknown>;
}
function number(value: unknown, min: number, max: number, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error('项目数值或坐标超出允许范围');
  }
  return value;
}
function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.length || value.length > max) throw new Error('项目文字格式或长度无效');
  return value;
}
function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  const found = choices.find(item => item === value);
  if (!found) throw new Error('项目选项类型无效');
  return found;
}
function color(value: unknown): string {
  if (typeof value !== 'string' || !/^#[a-f0-9]{6}$/i.test(value)) throw new Error('项目颜色格式无效');
  return value;
}
function rect(value: unknown, width: number, height: number, integer: boolean): Rect {
  const r = object(value);
  return { x: number(r.x, 0, width, integer), y: number(r.y, 0, height, integer),
    width: number(r.width, integer ? 1 : 0, width, integer), height: number(r.height, integer ? 1 : 0, height, integer) };
}
function pngSource(value: unknown): string {
  const source = text(value, maxSourceLength);
  if (!/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(source) || (source.length - 22) % 4 !== 0) throw new Error('项目必须内嵌有效 PNG 原图，不允许外部地址');
  return source;
}

export function projectVersion(document: EditorDocument): ProjectFile['version'] {
  return document.frame?.background === 'blurred' ? 18
    : document.mockup !== undefined ? 17
    : document.annotations.some(a => a.cornerRadius !== undefined || a.lineStyle !== undefined) ? 16
    : document.frame?.layout !== undefined ? 15
    : document.annotations.some(a => a.redaction === 'box-blur') ? 14
    : document.annotations.some(a => a.redaction === 'random-pixelate' || a.pixelSeed !== undefined) ? 13
    : document.annotations.some(a => a.textVisual !== undefined) ? 12
    : document.annotations.some(a => a.arrowStyle !== undefined || a.control !== undefined) ? 11
    : document.flip !== undefined ? 10 : document.annotations.some(a => a.type === 'line' || a.filled !== undefined) ? 9
    : document.spotlightOpacity !== undefined || document.annotations.some(a => a.type === 'spotlight') ? 8
    : document.imageLayers ? 7 : document.imageStack ? 6
    : document.frame?.background === 'image' || document.frame?.background === 'wallpaper' ? 5
    : document.annotations.some(a => a.type === 'counter' || a.type === 'highlight' || a.redaction !== undefined || a.strength !== undefined) ? 4
    : document.annotations.some(a => a.rotation !== undefined) ? 3
    : document.annotations.some(a => a.type === 'ellipse' || a.type === 'freehand') ? 2 : 1;
}

export function parseProject(value: unknown): ProjectFile {
  const p = object(value);
  if (p.format !== 'easyshot') throw new Error('不是有效的 EasyShot 项目');
  if (p.version !== 1 && p.version !== 2 && p.version !== 3 && p.version !== 4 && p.version !== 5 && p.version !== 6 && p.version !== 7 && p.version !== 8 && p.version !== 9 && p.version !== 10 && p.version !== 11 && p.version !== 12 && p.version !== 13 && p.version !== 14 && p.version !== 15 && p.version !== 16 && p.version !== 17 && p.version !== 18) throw new Error('不支持此项目版本，请使用兼容版本的 EasyShot');
  const version = p.version;
  const d = object(p.document), width = number(d.width, 1, 30000, true), height = number(d.height, 1, 30000, true);
  if (width * height > 80_000_000) throw new Error('项目原图最多支持 8000 万像素');
  const source = pngSource(d.source);
  const crop = rect(d.crop, width, height, true);
  if (crop.x + crop.width > width || crop.y + crop.height > height) throw new Error('项目裁剪超出原图范围');
  if (d.flip !== undefined && version < 10) throw new Error('成图翻转需要项目版本 10');
  const flip = parseDocumentFlip(d.flip);
  let imageStack: StackedImage[] | undefined;
  if (d.imageStack !== undefined) {
    if (version < 6) throw new Error('多图拼接需要项目版本 6');
    if (!Array.isArray(d.imageStack) || d.imageStack.length < 2 || d.imageStack.length > 20) throw new Error('拼接图片数量必须为 2 至 20 张');
    const imageIds = new Set<string>();
    imageStack = d.imageStack.map(value => {
      const item = object(value), id = text(item.id, 100);
      if (imageIds.has(id)) throw new Error('拼接图片标识重复');
      imageIds.add(id);
      return { id, name: text(item.name, 300), width: number(item.width, 1, width, true), height: number(item.height, 1, height, true) };
    });
    if (imageStack.reduce((sum, item) => sum + item.height, 0) !== height || Math.max(...imageStack.map(item => item.width)) !== width) throw new Error('拼接图片尺寸与画布不匹配');
  }
  let imageLayers: ImageLayer[] | undefined;
  if (d.imageLayers !== undefined) {
    if (version < 7) throw new Error('自由图片布局需要项目版本 7');
    if (imageStack || !Array.isArray(d.imageLayers) || !d.imageLayers.length || d.imageLayers.length > 20) throw new Error('自由布局图片必须为 1 至 20 张，不能同时包含纵向拼接');
    const layerIds = new Set<string>();
    let pixels = 0, bytes = 0;
    imageLayers = d.imageLayers.map(value => {
      const item = object(value), id = text(item.id, 100);
      if (layerIds.has(id)) throw new Error('图片图层标识重复');
      layerIds.add(id);
      const layer: ImageLayer = { id, name: text(item.name, 300), source: pngSource(item.source),
        width: number(item.width, 1, 30000, true), height: number(item.height, 1, 30000, true),
        x: number(item.x, -30000, 30000), y: number(item.y, -30000, 30000), scale: number(item.scale, 0.05, 20), rotation: number(item.rotation, 0, 360) };
      if (layer.rotation === 360) throw new Error('图片旋转角度必须小于 360 度');
      pixels += layer.width * layer.height; bytes += layer.source.length;
      if (pixels > 80_000_000 || bytes > maxSourceLength) throw new Error('图片素材总计最多 8000 万像素、50 MB PNG');
      const bounds = imageLayerBounds(layer);
      if (bounds.x < -1e-6 || bounds.y < -1e-6 || bounds.x + bounds.width > width + 1e-6 || bounds.y + bounds.height > height + 1e-6) throw new Error('图片图层超出画布范围');
      return layer;
    });
  }
  if (!Array.isArray(d.annotations) || d.annotations.length > 2000) throw new Error('项目最多支持 2000 个标注');
  let spotlightOpacity: number | undefined;
  if (d.spotlightOpacity !== undefined) {
    if (version < 8) throw new Error('聚光设置需要项目版本 8');
    spotlightOpacity = parseSpotlightOpacity(d.spotlightOpacity);
  }
  const ids = new Set<string>();
  let pointCount = 0;
  const annotations: Annotation[] = d.annotations.map(value => {
    const a = object(value), type = choice(a.type, ['arrow', 'line', 'rectangle', 'ellipse', 'freehand', 'text', 'redact', 'highlight', 'counter', 'spotlight'] as const);
    if (version < 9 && (type === 'line' || a.filled !== undefined)) throw new Error('直线和形状填充需要项目版本 9');
    if (type === 'spotlight' && version < 8) throw new Error('聚光区域需要项目版本 8');
    if (version < 14 && a.redaction === 'box-blur') throw new Error('均值模糊需要项目版本 14');
    if (version < 13 && (a.redaction === 'random-pixelate' || a.pixelSeed !== undefined)) throw new Error('随机像素化需要项目版本 13');
    if (version < 4 && (type === 'highlight' || type === 'counter' || a.opacity !== undefined || a.counter !== undefined || a.redaction !== undefined || a.strength !== undefined)) throw new Error('新标注工具需要项目版本 4');
    if (p.version === 1 && (type === 'ellipse' || type === 'freehand')) throw new Error('圆形和画笔需要项目版本 2');
    const bounds = rect(a, width, height, false), id = text(a.id, 100);
    if (type === 'spotlight' && (bounds.width < 1 || bounds.height < 1)) throw new Error('项目聚光区域尺寸至少为 1 像素');
    if (ids.has(id)) throw new Error('项目标注标识重复');
    ids.add(id);
    if (type !== 'text' && type !== 'arrow' && type !== 'line' && (bounds.x + bounds.width > width + 0.000001 || bounds.y + bounds.height > height + 0.000001)) {
      throw new Error('项目标注超出原图范围');
    }
    const annotation: Annotation = { ...bounds, id, type, color: color(a.color), stroke: number(a.stroke, 1, 64) };
    if (a.filled !== undefined) {
      if (typeof a.filled !== 'boolean' || type !== 'rectangle' && type !== 'ellipse') throw new Error('项目实心填充仅支持矩形和椭圆，且必须为布尔值');
      annotation.filled = a.filled;
    }
    if (a.cornerRadius !== undefined || a.lineStyle !== undefined) {
      if (version < 16) throw new Error('圆角和线型需要项目版本 16');
    }
    if (a.cornerRadius !== undefined) {
      if (type !== 'rectangle') throw new Error('项目圆角只能用于矩形');
      annotation.cornerRadius = number(a.cornerRadius, 0, 64);
    }
    if (a.lineStyle !== undefined) {
      if (!['rectangle', 'ellipse', 'line', 'arrow'].includes(type)) throw new Error('项目线型不适用于该标注');
      annotation.lineStyle = choice(a.lineStyle, ['solid', 'dashed', 'dotted'] as const);
    }
    if (a.imageId !== undefined) {
      if (version < 6) throw new Error('标注所属图片需要项目版本 6');
      annotation.imageId = text(a.imageId, 100);
      if (!(imageLayers ?? imageStack)?.some(item => item.id === annotation.imageId)) throw new Error('标注所属图片不存在');
    } else if (imageStack || imageLayers) throw new Error('图片标注缺少所属图片');
    if (a.rotation !== undefined) {
      if (version < 3) throw new Error('旋转标注需要项目版本 3 或更新版本');
      annotation.rotation = number(a.rotation, 0, 360);
      if (annotation.rotation === 360) throw new Error('项目旋转角度必须小于 360 度');
    }
    if (type === 'text') annotation.text = text(a.text, 300);
    if (a.textVisual !== undefined) {
      if (version < 12) throw new Error('文字视觉样式需要项目版本 12');
      if (type !== 'text') throw new Error('项目文字视觉样式只能用于文字标注');
      annotation.textVisual = parseTextVisual(a.textVisual);
    }
    if (type === 'counter') {
      annotation.counter = number(a.counter, 1, 999, true);
      if (bounds.width < 16 || bounds.width > 320 || Math.abs(bounds.width - bounds.height) > 1e-6) throw new Error('项目计数标注必须为直径 16 至 320 像素的圆形');
    } else if (a.counter !== undefined) throw new Error('项目计数编号只能用于计数标注');
    if (a.opacity !== undefined) {
      if (type !== 'highlight') throw new Error('项目不透明度只能用于荧光笔');
      annotation.opacity = number(a.opacity, 0.05, 0.8);
    }
    if (a.redaction !== undefined || a.strength !== undefined || a.pixelSeed !== undefined) {
      if (type !== 'redact') throw new Error('项目打码属性类型不匹配');
      if (a.redaction !== undefined) annotation.redaction = choice(a.redaction, ['opaque', 'blur', 'box-blur', 'pixelate', 'random-pixelate'] as const);
      if (a.strength !== undefined) annotation.strength = number(a.strength, 1, 64, true);
      if (annotation.redaction === 'random-pixelate') annotation.pixelSeed = parsePixelSeed(a.pixelSeed);
      else if (a.pixelSeed !== undefined) throw new Error('种子只能用于随机像素化打码');
    }
    if (type === 'arrow' || type === 'line') {
      const end = object(a.end);
      annotation.end = { x: number(end.x, 0, width), y: number(end.y, 0, height) };
      if (type === 'line' && (Math.abs(Math.abs(annotation.end.x - bounds.x) - bounds.width) > 1e-6 || Math.abs(Math.abs(annotation.end.y - bounds.y) - bounds.height) > 1e-6)) throw new Error('项目直线边界与实际端点坐标不匹配');
    }
    if (a.arrowStyle !== undefined || a.control !== undefined) {
      if (version < 11) throw new Error('箭头变体需要项目版本 11');
      if (type !== 'arrow') throw new Error('箭头样式和控制点只能用于箭头');
      annotation.arrowStyle = choice(a.arrowStyle, ['solid', 'open', 'double', 'curve'] as const);
      if (annotation.arrowStyle === 'curve') {
        const control = object(a.control);
        annotation.control = { x: number(control.x, 0, width), y: number(control.y, 0, height) };
      } else if (a.control !== undefined) throw new Error('只有曲线箭头可包含弯曲控制点');
    }
    if (type === 'freehand') {
      if (!Array.isArray(a.points) || !a.points.length || a.points.length > maxFreehandPoints) throw new Error('每笔画笔必须包含 1 至 4096 个点');
      pointCount += a.points.length;
      if (pointCount > maxDrawingPoints) throw new Error('项目画笔最多包含 100000 个点（10 万）');
      annotation.points = a.points.map(value => {
        const point = object(value);
        return { x: number(point.x, 0, width), y: number(point.y, 0, height) };
      });
      const actual = freehandBounds(annotation.points);
      if ((['x', 'y', 'width', 'height'] as const).some(key => Math.abs(actual[key] - bounds[key]) > 0.000001)) throw new Error('项目画笔边界与实际点坐标不匹配');
    }
    return annotation;
  });
  let frame: FrameStyle | undefined;
  if (d.frame !== undefined) {
    const f = object(d.frame);
    if (version < 18 && (f.background === 'blurred' || f.blur !== undefined)) throw new Error('模糊背景需要项目版本 18');
    if (version < 15 && f.layout !== undefined) throw new Error('图片输出比例与内容对齐需要项目版本 15');
    if (version < 5 && (f.background === 'image' || f.background === 'wallpaper' || f.image !== undefined || f.wallpaper !== undefined)) throw new Error('图片和壁纸背景需要项目版本 5');
    frame = parseFrameStyle(f);
  }
  let mockup;
  if (d.mockup !== undefined) {
    if (version < 17) throw new Error('样机展示需要项目版本 17');
    mockup = parseMockupStyle(d.mockup);
  }
  const document: EditorDocument = { source, width, height, crop, annotations, ...(frame ? { frame } : {}), ...(imageStack ? { imageStack } : {}), ...(imageLayers ? { imageLayers } : {}), ...(spotlightOpacity !== undefined ? { spotlightOpacity } : {}), ...(flip ? { flip } : {}), ...(mockup ? { mockup } : {}) };
  documentLayout(document);
  return { format: 'easyshot', version: p.version, name: text(p.name, 300), document };
}
