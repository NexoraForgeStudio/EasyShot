import type { Annotation, BackgroundImage, BackgroundImport, EditorDocument, ImageExportOptions, ImageLayer, MockupStyle, Point, Rect, StackedImage } from './shared/model';
import { originalImageName } from './shared/model';
import { parseBackgroundImage } from './shared/frame';
import { maxImageExportBytes, parseImageExport } from './shared/image-export';
import { appendImageStack, defaultFrame, documentLayout, reorderImageStack } from './shared/editor';
import { annotationBounds, annotationFont, annotationFontSize, annotationPaintOrder, arrowHeads, defaultSpotlightOpacity, parseSpotlightOpacity, rotationCenter } from './shared/annotations';
import { contrastColor } from './shared/colors';
import { textVisualMetrics } from './shared/text-style';
import { meanBlur, parsePixelSeed, randomPixelationSamples } from './shared/redaction';
import { applyFrameShadow, drawBlurredBackground, drawFrameBackground } from './shared/frame-background';
import { insertImageLayer } from './shared/image-layout';

export async function loadImage(source: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = source;
  await image.decode();
  return image;
}

function encodedSource(canvas: HTMLCanvasElement): string {
  const source = canvas.toDataURL('image/png');
  if (!source.startsWith('data:image/png;base64,') || source.length > Math.ceil(maxImageExportBytes / 3) * 4 + 22) throw new Error('图片原图超过 50 MB 或编码失败，请减少图片数量或尺寸');
  return source;
}

function validateLayerAssets(layers: readonly ImageLayer[]) {
  if (!layers.length || layers.length > 20) throw new Error('自由布局最多支持 20 张图片');
  if (layers.reduce((sum, layer) => sum + layer.width * layer.height, 0) > 80_000_000 ||
    layers.reduce((sum, layer) => sum + layer.source.length, 0) > Math.ceil(maxImageExportBytes / 3) * 4 + 22) throw new Error('图片素材总计最多 8000 万像素、50 MB PNG');
}

export async function loadImageLayerAssets(document: EditorDocument): Promise<Map<string, HTMLImageElement>> {
  const layers = document.imageLayers ?? [];
  validateLayerAssets(layers);
  return new Map(await Promise.all(layers.map(async layer => {
    const image = await loadImage(layer.source);
    if (image.naturalWidth !== layer.width || image.naturalHeight !== layer.height) throw new Error('独立图片尺寸与项目声明不一致');
    return [layer.id, image] as const;
  })));
}

function drawImageLayers(context: CanvasRenderingContext2D, layers: readonly ImageLayer[], assets: ReadonlyMap<string, HTMLImageElement>) {
  for (const layer of layers) {
    const asset = assets.get(layer.id);
    if (!asset || asset.src !== layer.source) throw new Error('图片图层素材尚未就绪，请稍后重试');
    const width = layer.width * layer.scale, height = layer.height * layer.scale;
    context.save();
    context.translate(layer.x + width / 2, layer.y + height / 2);
    context.rotate(layer.rotation * Math.PI / 180);
    context.drawImage(asset, -width / 2, -height / 2, width, height);
    context.restore();
  }
}

export function composeImageLayout(document: EditorDocument, assets: ReadonlyMap<string, HTMLImageElement>): EditorDocument {
  if (!document.imageLayers) throw new Error('未启用自由图片布局');
  validateLayerAssets(document.imageLayers);
  const first = assets.get(document.imageLayers[0].id);
  if (!first) throw new Error('图片图层素材尚未就绪');
  const canvas = first.ownerDocument.createElement('canvas');
  canvas.width = document.width; canvas.height = document.height;
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('无法创建图片布局画布');
    drawImageLayers(context, document.imageLayers, assets);
    return { ...document, source: encodedSource(canvas) };
  } finally { canvas.width = 0; canvas.height = 0; }
}

export async function prepareImageLayout(document: EditorDocument): Promise<EditorDocument> {
  if (document.imageLayers) return document;
  if (document.crop.x || document.crop.y || document.crop.width !== document.width || document.crop.height !== document.height) throw new Error('请先在裁剪工具中恢复原图范围，再启用图片布局');
  const image = await loadImage(document.source);
  if (image.naturalWidth !== document.width || image.naturalHeight !== document.height) throw new Error('原图尺寸与项目声明不一致');
  const bands = document.imageStack ?? [{ id: crypto.randomUUID(), name: originalImageName, width: document.width, height: document.height }];
  const canvas = image.ownerDocument.createElement('canvas');
  let y = 0;
  const imageLayers: ImageLayer[] = [];
  try {
    for (const band of bands) {
      canvas.width = band.width; canvas.height = band.height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('无法创建独立图片画布');
      context.drawImage(image, 0, y, band.width, band.height, 0, 0, band.width, band.height);
      imageLayers.push({ ...band, source: encodedSource(canvas), x: 0, y, scale: 1, rotation: 0 });
      y += band.height;
    }
  } finally { canvas.width = 0; canvas.height = 0; }
  validateLayerAssets(imageLayers);
  const { imageStack: _stack, ...rest } = document;
  return { ...rest, imageLayers, annotations: document.annotations.map(a => ({ ...a, imageId: a.imageId ?? imageLayers[0].id })) };
}

export async function appendImageToLayout(document: EditorDocument, item: StackedImage, source: string, position?: Point, measure?: (line: string, size: number) => number): Promise<EditorDocument> {
  if (!document.imageLayers) throw new Error('未启用自由图片布局');
  const width = Math.max(document.width, item.width), height = document.height + item.height;
  const candidate = { ...document, width, height, crop: { x: 0, y: 0, width, height } };
  if (!position) {
    documentLayout(candidate);
    if (width > 30000 || height > 30000) throw new Error('图片布局每边最多 30000 像素');
  }
  const image = await loadImage(source), canvas = image.ownerDocument.createElement('canvas');
  if (image.naturalWidth !== item.width || image.naturalHeight !== item.height) throw new Error('追加图片尺寸与声明不一致');
  canvas.width = item.width; canvas.height = item.height;
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('无法创建追加图片画布');
    context.drawImage(image, 0, 0);
    const asset = { ...item, source: encodedSource(canvas) };
    const next = position ? insertImageLayer(document, asset, position, measure)
      : { ...candidate, imageLayers: [...document.imageLayers, { ...asset, x: 0, y: document.height, scale: 1, rotation: 0 }] };
    return composeImageLayout(next, await loadImageLayerAssets(next));
  } finally { canvas.width = 0; canvas.height = 0; }
}

export async function composeImageStack(document: EditorDocument, change: { append: StackedImage; source: string } | { id: string; direction: -1 | 1 }): Promise<EditorDocument> {
  const next = 'append' in change ? appendImageStack(document, change.append, crypto.randomUUID()) : reorderImageStack(document, change.id, change.direction);
  if (next === document) return document;
  const original = await loadImage(document.source);
  if (original.naturalWidth !== document.width || original.naturalHeight !== document.height) throw new Error('拼接原图尺寸与项目不一致');
  const extra = 'append' in change ? await loadImage(change.source) : undefined;
  if (extra && 'append' in change && (extra.naturalWidth !== change.append.width || extra.naturalHeight !== change.append.height)) throw new Error('追加图片尺寸与声明不一致');
  const canvas = original.ownerDocument.createElement('canvas');
  canvas.width = next.width; canvas.height = next.height;
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('无法创建拼接画布');
    context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
    if (extra) {
      context.clearRect(0, 0, document.width, document.height);
      context.drawImage(original, 0, 0);
      context.clearRect(0, document.height, extra.naturalWidth, extra.naturalHeight);
      context.drawImage(extra, 0, document.height);
    } else {
      const offsets = new Map<string, number>();
      let y = 0;
      for (const item of document.imageStack!) { offsets.set(item.id, y); y += item.height; }
      y = 0;
      for (const item of next.imageStack!) {
        context.clearRect(0, y, item.width, item.height);
        context.drawImage(original, 0, offsets.get(item.id)!, item.width, item.height, 0, y, item.width, item.height);
        y += item.height;
      }
    }
    const source = canvas.toDataURL('image/png');
    if (!source.startsWith('data:image/png;base64,') || source.length > Math.ceil(maxImageExportBytes / 3) * 4 + 22) throw new Error('拼接原图超过 50 MB 或编码失败，请减少图片数量或尺寸');
    return { ...next, source };
  } finally { canvas.width = 0; canvas.height = 0; }
}

export async function readStackImage(file: File): Promise<{ source: string; width: number; height: number }> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('追加图片仅支持 PNG、JPEG 和 WebP 文件');
  if (!file.size || file.size > 50 * 1024 * 1024) throw new Error('每张追加图片必须为 1 字节至 50 MB');
  const source = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`无法读取图片：${file.name}`));
    reader.onabort = () => reject(new Error('图片读取已取消'));
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('图片读取结果无效'));
    reader.readAsDataURL(file);
  });
  const image = await loadImage(source);
  return { source, width: image.naturalWidth, height: image.naturalHeight };
}

export async function normalizeBackground(imported: BackgroundImport): Promise<BackgroundImage> {
  if (imported.encoding === 'png') return parseBackgroundImage(imported);
  const image = await loadImage(imported.source);
  if (image.naturalWidth !== imported.width || image.naturalHeight !== imported.height) throw new Error('背景 WebP 解码尺寸与声明不符');
  const canvas = document.createElement('canvas');
  canvas.width = imported.width; canvas.height = imported.height;
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('无法创建背景转换画布');
    context.drawImage(image, 0, 0);
    return parseBackgroundImage({ source: canvas.toDataURL(), width: imported.width, height: imported.height });
  } finally { canvas.width = 0; canvas.height = 0; }
}

export function renderImageExport(image: HTMLImageElement, document: EditorDocument, options: ImageExportOptions, background?: HTMLImageElement) {
  const output = parseImageExport(options, documentLayout(document));
  const full = image.ownerDocument.createElement('canvas'), target = image.ownerDocument.createElement('canvas');
  try {
    renderDocument(full, image, document, undefined, background);
    let encoded: string;
    if (output.format === 'png' && full.width === output.width && full.height === output.height) encoded = full.toDataURL('image/png');
    else {
      target.width = output.width; target.height = output.height;
      const context = target.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('无法创建文件导出画布');
      if (output.format === 'jpeg') { context.fillStyle = output.matte; context.fillRect(0, 0, target.width, target.height); }
      context.imageSmoothingQuality = 'high';
      context.drawImage(full, 0, 0, target.width, target.height);
      encoded = target.toDataURL(output.format === 'png' ? 'image/png' : 'image/jpeg', output.quality / 100);
    }
    if (!encoded.startsWith(`data:image/${output.format};base64,`)) throw new Error('当前图像引擎无法编码所选导出格式，请缩小尺寸后重试');
    const payload = encoded.slice(encoded.indexOf(',') + 1);
    if (payload.length / 4 * 3 - (payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0) > maxImageExportBytes) throw new Error('导出图片超过 50 MB，请缩小导出尺寸或降低 JPEG 质量');
    return { dataUrl: encoded, options: output };
  } finally { full.width = 0; full.height = 0; target.width = 0; target.height = 0; }
}

function drawRasterRedaction(context: CanvasRenderingContext2D, a: Annotation): void {
  const x = Math.floor(a.x), y = Math.floor(a.y), w = Math.ceil(a.width + 1), h = Math.ceil(a.height + 1);
  const transform = context.getTransform(), strength = a.strength ?? 12, blur = a.redaction === 'blur', box = a.redaction === 'box-blur';
  if (a.redaction === 'random-pixelate' && strength === 1) { parsePixelSeed(a.pixelSeed); return; }
  const corners = [{ x, y }, { x: x + w, y }, { x, y: y + h }, { x: x + w, y: y + h }].map(p => transform.transformPoint(p));
  const padding = blur ? strength * 3 : box ? strength : 0;
  const left = Math.max(0, Math.floor(Math.min(...corners.map(p => p.x))) - padding);
  const top = Math.max(0, Math.floor(Math.min(...corners.map(p => p.y))) - padding);
  const right = Math.min(context.canvas.width, Math.ceil(Math.max(...corners.map(p => p.x))) + padding);
  const bottom = Math.min(context.canvas.height, Math.ceil(Math.max(...corners.map(p => p.y))) + padding);
  if (right <= left || bottom <= top) return;
  const sample = context.canvas.ownerDocument.createElement('canvas');
  sample.width = blur || box ? right - left : Math.max(1, Math.ceil((right - left) / strength));
  sample.height = blur || box ? bottom - top : Math.max(1, Math.ceil((bottom - top) / strength));
  try {
    const pixels = sample.getContext('2d', { willReadFrequently: true });
    if (!pixels) throw new Error('无法创建打码采样画布');
    if (a.redaction === 'random-pixelate' || box) {
      const source = context.getImageData(left, top, right - left, bottom - top);
      const raster = box ? meanBlur(source, strength) : randomPixelationSamples(source, strength, parsePixelSeed(a.pixelSeed));
      pixels.putImageData(new ImageData(raster.data, raster.width, raster.height), 0, 0);
    } else {
      pixels.imageSmoothingQuality = 'high';
      pixels.drawImage(context.canvas, left, top, right - left, bottom - top, 0, 0, sample.width, sample.height);
    }
    context.beginPath(); context.rect(x, y, w, h); context.clip();
    context.resetTransform();
    // Clear only the clipped mask so filtered alpha cannot reveal the old pixels below.
    context.clearRect(0, 0, context.canvas.width, context.canvas.height);
    if (blur) {
      context.filter = `blur(${strength}px)`;
      if (context.filter === 'none') throw new Error('当前图像引擎不支持模糊，请使用实心遮盖');
    } else context.imageSmoothingEnabled = false;
    context.drawImage(sample, left, top, right - left, bottom - top);
  } finally { sample.width = 0; sample.height = 0; }
}

export function drawSpotlights(context: CanvasRenderingContext2D, annotations: readonly Annotation[], crop: Rect, opacity = defaultSpotlightOpacity): void {
  parseSpotlightOpacity(opacity);
  const regions = annotations.filter(a => a.type === 'spotlight' && a.width > 0 && a.height > 0);
  if (!regions.length) return;
  const mask = context.canvas.ownerDocument.createElement('canvas');
  mask.width = crop.width; mask.height = crop.height;
  try {
    const overlay = mask.getContext('2d');
    if (!overlay) throw new Error('无法创建聚光效果画布');
    overlay.fillStyle = '#000000'; overlay.fillRect(0, 0, mask.width, mask.height);
    overlay.globalCompositeOperation = 'destination-out';
    overlay.translate(-crop.x, -crop.y);
    for (const region of regions) {
      overlay.save();
      if (region.rotation) {
        const center = rotationCenter(region);
        overlay.translate(center.x, center.y); overlay.rotate(region.rotation * Math.PI / 180); overlay.translate(-center.x, -center.y);
      }
      overlay.fillRect(region.x, region.y, region.width, region.height);
      overlay.restore();
    }
    context.save();
    try {
      // Erase holes only in the overlay; source-atop preserves the content alpha.
      context.globalCompositeOperation = 'source-atop'; context.globalAlpha *= opacity;
      context.drawImage(mask, crop.x, crop.y);
    } finally { context.restore(); }
  } finally { mask.width = 0; mask.height = 0; }
}

export function drawAnnotation(context: CanvasRenderingContext2D, annotation: Annotation): void {
  const a = annotation;
  if (a.type === 'spotlight') throw new Error('聚光区域必须通过统一聚光效果渲染');
  context.save();
  try {
    if (a.rotation) {
      const center = rotationCenter(a, (line, size, visual) => { context.font = annotationFont(size, visual); return context.measureText(line).width; });
      context.translate(center.x, center.y); context.rotate(a.rotation * Math.PI / 180); context.translate(-center.x, -center.y);
    }
    context.strokeStyle = a.color;
    context.fillStyle = a.type === 'redact' ? '#171717' : a.color;
    context.lineWidth = a.stroke;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    if (a.lineStyle === 'dashed') context.setLineDash([a.stroke * 3, a.stroke * 2]);
    else if (a.lineStyle === 'dotted') context.setLineDash([0, a.stroke * 2]);
    if (a.type === 'redact') {
      if (a.redaction && a.redaction !== 'opaque') drawRasterRedaction(context, a);
      else context.fillRect(Math.floor(a.x), Math.floor(a.y), Math.ceil(a.width + 1), Math.ceil(a.height + 1));
    } else if (a.type === 'highlight') {
      context.globalAlpha = a.opacity ?? 0.35;
      context.fillRect(a.x, a.y, a.width, a.height);
    } else if (a.type === 'counter') {
      context.beginPath(); context.arc(a.x + a.width / 2, a.y + a.height / 2, a.width / 2, 0, Math.PI * 2); context.fill();
      context.fillStyle = contrastColor(a.color);
      const label = String(a.counter), size = a.width * 0.5;
      context.font = annotationFont(size);
      context.font = annotationFont(size * Math.min(1, a.width * 0.75 / context.measureText(label).width));
      context.textAlign = 'center'; context.textBaseline = 'middle';
      context.fillText(label, a.x + a.width / 2, a.y + a.height / 2);
    } else if (a.type === 'rectangle') {
      if (a.cornerRadius) {
        context.beginPath();
        context.roundRect(a.x, a.y, a.width, a.height, Math.min(a.cornerRadius, a.width / 2, a.height / 2));
        if (a.filled) context.fill();
        context.stroke();
      } else {
        if (a.filled) context.fillRect(a.x, a.y, a.width, a.height);
        context.strokeRect(a.x, a.y, a.width, a.height);
      }
    } else if (a.type === 'ellipse') {
      context.beginPath();
      context.ellipse(a.x + a.width / 2, a.y + a.height / 2, a.width / 2, a.height / 2, 0, 0, Math.PI * 2);
      if (a.filled) context.fill();
      context.stroke();
    } else if (a.type === 'line') {
      if (!a.end) throw new Error('直线缺少终点坐标');
      context.beginPath(); context.moveTo(a.x, a.y); context.lineTo(a.end.x, a.end.y); context.stroke();
    } else if (a.type === 'freehand') {
      if (!a.points?.length) throw new Error('画笔缺少有效的坐标点');
      context.beginPath();
      if (a.points.length === 1) {
        context.arc(a.points[0].x, a.points[0].y, a.stroke / 2, 0, Math.PI * 2); context.fill();
      } else {
        context.moveTo(a.points[0].x, a.points[0].y);
        for (const point of a.points.slice(1)) context.lineTo(point.x, point.y);
        context.stroke();
      }
    } else if (a.type === 'text') {
      const fontSize = annotationFontSize(a.stroke);
      context.font = annotationFont(fontSize, a.textVisual);
      context.textBaseline = 'top';
      const { inset } = textVisualMetrics(fontSize, a.textVisual);
      if (a.textVisual === 'label') {
        const box = annotationBounds(a, line => context.measureText(line).width);
        context.fillStyle = contrastColor(a.color);
        context.fillRect(box.x, box.y, box.width, box.height);
      }
      for (const [index, line] of (a.text ?? '').split('\n').entries()) {
        const x = a.x + inset, y = a.y + inset + index * fontSize * 1.3;
        if (a.textVisual === 'shadow') {
          context.fillStyle = contrastColor(a.color);
          context.fillText(line, x + fontSize * 0.12, y + fontSize * 0.12);
        } else if (a.textVisual === 'outline') {
          context.strokeStyle = contrastColor(a.color); context.lineWidth = fontSize * 0.12;
          context.strokeText(line, x, y);
        }
        context.fillStyle = a.color; context.fillText(line, x, y);
        if (a.textVisual === 'underline' && line.length) {
          context.strokeStyle = a.color; context.lineWidth = fontSize * 0.06;
          context.lineCap = 'butt';
          context.beginPath(); context.moveTo(x, y + fontSize * 1.1);
          context.lineTo(x + context.measureText(line).width, y + fontSize * 1.1); context.stroke();
        }
      }
    } else if (a.end) {
      context.beginPath();
      context.moveTo(a.x, a.y);
      if (a.arrowStyle === 'curve') {
        if (!a.control) throw new Error('曲线箭头缺少弯曲控制点');
        context.quadraticCurveTo(a.control.x, a.control.y, a.end.x, a.end.y);
      } else context.lineTo(a.end.x, a.end.y);
      context.stroke();
      context.setLineDash([]);
      for (const [end, left, right] of arrowHeads(a)) {
        context.beginPath();
        if (a.arrowStyle === 'open') {
          context.moveTo(left.x, left.y); context.lineTo(end.x, end.y); context.lineTo(right.x, right.y); context.stroke();
        } else {
          context.moveTo(end.x, end.y); context.lineTo(left.x, left.y); context.lineTo(right.x, right.y); context.closePath(); context.fill();
        }
      }
    }
  } finally { context.restore(); }
}

function renderFlatContent(document: EditorDocument, image: CanvasImageSource, draft: Annotation | undefined, radius: number, layerAssets?: ReadonlyMap<string, HTMLImageElement>): HTMLCanvasElement {
  const canvas = globalThis.document.createElement('canvas');
  canvas.width = document.crop.width;
  canvas.height = document.crop.height;
  const detached = canvas.ownerDocument.body && !canvas.isConnected;
  const wasHidden = canvas.hidden;
  if (detached) { canvas.hidden = true; canvas.ownerDocument.body.append(canvas); }
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('无法创建图片画布，请重启应用');
    context.save();
    if (radius > 0) { context.beginPath(); context.roundRect(0, 0, canvas.width, canvas.height, radius); context.clip(); }
    if (document.imageLayers && layerAssets) {
      context.save(); context.translate(-document.crop.x, -document.crop.y);
      drawImageLayers(context, document.imageLayers, layerAssets);
      context.restore();
    } else context.drawImage(image, document.crop.x, document.crop.y, document.crop.width, document.crop.height, 0, 0, canvas.width, canvas.height);
    context.translate(-document.crop.x, -document.crop.y);
    const annotations = draft ? [...document.annotations, draft] : document.annotations;
    let spotlightPainted = false;
    for (const annotation of annotationPaintOrder(annotations)) {
      if (annotation.type === 'spotlight') {
        if (!spotlightPainted) drawSpotlights(context, annotations, document.crop, document.spotlightOpacity ?? defaultSpotlightOpacity);
        spotlightPainted = true;
      } else drawAnnotation(context, annotation);
    }
    context.restore();
  } finally {
    if (detached) { canvas.remove(); canvas.hidden = wasHidden; }
  }
  return canvas;
}

function drawMockupContent(context: CanvasRenderingContext2D, source: HTMLCanvasElement, mockup: MockupStyle, width: number, height: number): void {
  const sourceWidth = source.width, sourceHeight = source.height;
  const baseScale = Math.min(width * 0.78 / sourceWidth, height * 0.72 / sourceHeight);
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const cosX = Math.cos(radians(mockup.rotationX)), sinX = Math.sin(radians(mockup.rotationX));
  const cosY = Math.cos(radians(mockup.rotationY)), sinY = Math.sin(radians(mockup.rotationY));
  const cosZ = Math.cos(radians(mockup.rotationZ)), sinZ = Math.sin(radians(mockup.rotationZ));
  const focal = Math.max(width, height) * (0.9 + mockup.perspective * 1.7);
  const project = (x: number, y: number): Point => {
    const x1 = x * cosY;
    const z1 = -x * sinY;
    const y2 = y * cosX - z1 * sinX;
    const z2 = y * sinX + z1 * cosX;
    const x3 = x1 * cosZ - y2 * sinZ;
    const y3 = x1 * sinZ + y2 * cosZ;
    const factor = focal / Math.max(1, focal + z2);
    return { x: x3 * factor, y: y3 * factor };
  };
  const divisions = 18;
  const points: Point[][] = [];
  for (let row = 0; row <= divisions; row++) {
    points[row] = [];
    for (let column = 0; column <= divisions; column++) {
      points[row][column] = project(column / divisions * sourceWidth * baseScale - sourceWidth * baseScale / 2,
        row / divisions * sourceHeight * baseScale - sourceHeight * baseScale / 2);
    }
  }
  const all = points.flat();
  const minX = Math.min(...all.map(point => point.x)), maxX = Math.max(...all.map(point => point.x));
  const minY = Math.min(...all.map(point => point.y)), maxY = Math.max(...all.map(point => point.y));
  const fit = Math.min(width * 0.88 / Math.max(1, maxX - minX), height * 0.82 / Math.max(1, maxY - minY));
  const centerX = width / 2, centerY = height / 2;
  const destination = points.map(row => row.map(point => ({ x: centerX + point.x * fit, y: centerY + point.y * fit })));
  const corners = [destination[0][0], destination[0][divisions], destination[divisions][divisions], destination[divisions][0]];
  context.save();
  context.filter = `blur(${Math.max(6, Math.min(width, height) * 0.018)}px)`;
  context.globalAlpha = 0.28;
  context.fillStyle = '#000';
  context.beginPath();
  context.moveTo(corners[0].x + mockup.rotationY * 0.35, corners[0].y + 8 + mockup.rotationX * 0.25);
  corners.slice(1).forEach(point => context.lineTo(point.x + mockup.rotationY * 0.35, point.y + 8 + mockup.rotationX * 0.25));
  context.closePath(); context.fill(); context.restore();
  const drawTriangle = (s0: Point, s1: Point, s2: Point, d0: Point, d1: Point, d2: Point) => {
    const determinant = s0.x * (s1.y - s2.y) + s1.x * (s2.y - s0.y) + s2.x * (s0.y - s1.y);
    if (!determinant) return;
    const a = (d0.x * (s1.y - s2.y) + d1.x * (s2.y - s0.y) + d2.x * (s0.y - s1.y)) / determinant;
    const c = (d0.x * (s2.x - s1.x) + d1.x * (s0.x - s2.x) + d2.x * (s1.x - s0.x)) / determinant;
    const e = d0.x - a * s0.x - c * s0.y;
    const b = (d0.y * (s1.y - s2.y) + d1.y * (s2.y - s0.y) + d2.y * (s0.y - s1.y)) / determinant;
    const d = (d0.y * (s2.x - s1.x) + d1.y * (s0.x - s2.x) + d2.y * (s1.x - s0.x)) / determinant;
    const f = d0.y - b * s0.x - d * s0.y;
    // Adjacent antialiased clips otherwise leave one-pixel mesh seams through the screenshot.
    // Clip slightly beyond each triangle while preserving its exact texture transform.
    const center = { x: (d0.x + d1.x + d2.x) / 3, y: (d0.y + d1.y + d2.y) / 3 };
    const overlap = (point: Point): Point => {
      const dx = point.x - center.x, dy = point.y - center.y, length = Math.hypot(dx, dy);
      return length < 0.001 ? point : { x: point.x + dx / length * 0.75, y: point.y + dy / length * 0.75 };
    };
    const c0 = overlap(d0), c1 = overlap(d1), c2 = overlap(d2);
    context.save();
    context.beginPath(); context.moveTo(c0.x, c0.y); context.lineTo(c1.x, c1.y); context.lineTo(c2.x, c2.y); context.closePath(); context.clip();
    context.setTransform(a, b, c, d, e, f);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, 0, 0);
    context.restore();
  };
  for (let row = 0; row < divisions; row++) {
    for (let column = 0; column < divisions; column++) {
      const sx0 = column / divisions * sourceWidth, sx1 = (column + 1) / divisions * sourceWidth;
      const sy0 = row / divisions * sourceHeight, sy1 = (row + 1) / divisions * sourceHeight;
      const s00 = { x: sx0, y: sy0 }, s10 = { x: sx1, y: sy0 }, s01 = { x: sx0, y: sy1 }, s11 = { x: sx1, y: sy1 };
      const d00 = destination[row][column], d10 = destination[row][column + 1];
      const d01 = destination[row + 1][column], d11 = destination[row + 1][column + 1];
      drawTriangle(s00, s10, s11, d00, d10, d11);
      drawTriangle(s00, s11, s01, d00, d11, d01);
    }
  }
}

export function renderDocument(canvas: HTMLCanvasElement, image: CanvasImageSource, document: EditorDocument, draft?: Annotation, backgroundImage?: HTMLImageElement, layerAssets?: ReadonlyMap<string, HTMLImageElement>, showMockup = true): void {
  const layout = documentLayout(document), frame = document.frame ?? defaultFrame;
  if (frame.background === 'image' && (!backgroundImage || backgroundImage.src !== frame.image?.source ||
      backgroundImage.naturalWidth !== frame.image.width || backgroundImage.naturalHeight !== frame.image.height)) throw new Error('背景图片尚未加载或尺寸不匹配，无法导出');
  canvas.width = layout.width;
  canvas.height = layout.height;
  // Fix the raster backend before readbacks can change alpha/edge rounding.
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('无法创建图片画布，请重启应用');
  if (showMockup && document.mockup && (document.mockup.rotationX || document.mockup.rotationY || document.mockup.rotationZ)) {
    const content = renderFlatContent(document, image, draft, layout.radius, layerAssets);
    drawFrameBackground(context, frame, backgroundImage);
    if (frame.background === 'blurred') drawBlurredBackground(context, frame, content, content.width, content.height);
    drawMockupContent(context, content, document.mockup, canvas.width, canvas.height);
    if (document.flip?.horizontal || document.flip?.vertical) {
      context.save();
      context.setTransform(document.flip.horizontal ? -1 : 1, 0, 0, document.flip.vertical ? -1 : 1,
        document.flip.horizontal ? canvas.width : 0, document.flip.vertical ? canvas.height : 0);
      context.globalCompositeOperation = 'copy';
      context.imageSmoothingEnabled = false;
      context.drawImage(canvas, 0, 0);
      context.restore();
    }
    return;
  }
  drawFrameBackground(context, frame, backgroundImage);
  const decorated = layout.width !== document.crop.width || layout.height !== document.crop.height ||
    layout.radius > 0 || frame.shadow !== 'none' || frame.background !== 'transparent';
  const layer = decorated ? canvas.ownerDocument.createElement('canvas') : canvas;
  if (decorated) { layer.width = document.crop.width; layer.height = document.crop.height; }
  // Canvas text also inherits language and font synthesis from its DOM context.
  const detached = !layer.isConnected, wasHidden = layer.hidden;
  if (detached) { layer.hidden = true; layer.ownerDocument.body.append(layer); }
  try {
    const content = layer.getContext('2d', { willReadFrequently: true });
    if (!content) throw new Error('无法创建图片画布，请重启应用');
    content.save();
    if (layout.radius > 0) { content.beginPath(); content.roundRect(0, 0, layer.width, layer.height, layout.radius); content.clip(); }
    if (document.imageLayers && layerAssets) {
      content.save(); content.translate(-document.crop.x, -document.crop.y);
      drawImageLayers(content, document.imageLayers, layerAssets);
      content.restore();
    } else content.drawImage(image, document.crop.x, document.crop.y, document.crop.width, document.crop.height, 0, 0, layer.width, layer.height);
    content.translate(-document.crop.x, -document.crop.y);
    const annotations = draft ? [...document.annotations, draft] : document.annotations;
    let spotlightPainted = false;
    // Opaque redactions remain above the shared spotlight and all lossy effects.
    for (const annotation of annotationPaintOrder(annotations)) {
      if (annotation.type === 'spotlight') {
        if (!spotlightPainted) drawSpotlights(content, annotations, document.crop, document.spotlightOpacity ?? defaultSpotlightOpacity);
        spotlightPainted = true;
      } else drawAnnotation(content, annotation);
    }
    content.restore();
  } finally {
    if (detached) { layer.remove(); layer.hidden = wasHidden; }
  }
  if (decorated) {
    if (frame.background === 'blurred') drawBlurredBackground(context, frame, layer, layer.width, layer.height);
    context.save();
    applyFrameShadow(context, frame);
    context.drawImage(layer, layout.insetX, layout.insetY); context.restore();
  }
  if (document.flip?.horizontal || document.flip?.vertical) {
    context.save();
    context.setTransform(document.flip.horizontal ? -1 : 1, 0, 0, document.flip.vertical ? -1 : 1,
      document.flip.horizontal ? canvas.width : 0, document.flip.vertical ? canvas.height : 0);
    context.globalCompositeOperation = 'copy';
    context.imageSmoothingEnabled = false;
    context.drawImage(canvas, 0, 0);
    context.restore();
  }
}
