import { validateQrSize } from './qr.ts';
import type { Point } from './model.js';

export const codeFormats = ['QRCode', 'Code128', 'Code39', 'EAN13', 'EAN8', 'UPCA', 'UPCE', 'ITF', 'Codabar', 'PDF417', 'DataMatrix', 'Aztec'] as const;
export interface CodeResult {
  format: string; text: string;
  position: { topLeft: Point; topRight: Point; bottomRight: Point; bottomLeft: Point };
}
export type CodeRequest = { type: 'scan'; pixels: Uint8ClampedArray; width: number; height: number } | { type: 'generate'; text: string; size: number };
export type CodeResponse = { type: 'scan'; codes: CodeResult[] } | { type: 'generate'; pixels: Uint8ClampedArray; size: number };
export function validateCodeBatch(files: readonly { size: number; name: string }[]) {
  if (!files.length || files.length > 20) throw new Error('每批请选择 1–20 张图片');
  if (files.some(f => !Number.isSafeInteger(f.size) || f.size <= 0 || f.size > 50 * 1024 * 1024) || files.reduce((sum, f) => sum + f.size, 0) > 100 * 1024 * 1024) throw new Error('扫码图片每张最多 50 MB，每批合计最多 100 MB');
}
export function validateQrGeneration(text: string, size: number) {
  if (typeof text !== 'string' || !text.length || new TextEncoder().encode(text).length > 2000) throw new Error('二维码内容须为 1–2000 个 UTF-8 字节，中文通常占 3 字节');
  if (!Number.isSafeInteger(size) || size < 128 || size > 2048) throw new Error('二维码边长须为 128–2048 的整数像素');
}
export function qrRaster(symbol: { data: Uint8ClampedArray; width: number; height: number }, size: number) {
  validateQrGeneration('x', size);
  const { width, height, data } = symbol;
  if (!Number.isInteger(width) || width < 21 || width > 200 || height !== width || !(data instanceof Uint8ClampedArray) || data.length !== width * height) throw new Error('二维码生成引擎返回无效模块');
  const scale = Math.floor(size / (width + 8)), inset = Math.floor((size - width * scale) / 2);
  if (scale < 2) throw new Error('二维码边长不足，请增大边长或减少内容（每模块至少 2 像素）');
  const output = new Uint8ClampedArray(size * size * 4);output.fill(255);
  for (let y = 0; y < width * scale; y++) for (let x = 0; x < width * scale; x++) {
    const value = data[Math.floor(y / scale) * width + Math.floor(x / scale)], at = ((y + inset) * size + x + inset) * 4;
    output[at] = output[at + 1] = output[at + 2] = value;
  }
  return output;
}
export function normalizeCodeResults(value: unknown, width: number, height: number): CodeResult[] {
  validateQrSize(width, height);
  if (!Array.isArray(value) || value.length > 64) throw new Error('单图最多读取 64 个码，请分区后重试');
  let bytes = 0;
  return value.map((v: unknown) => {
    if (!v || typeof v !== 'object' || !('format' in v) || typeof v.format !== 'string' || v.format.length > 100
      || !('text' in v) || typeof v.text !== 'string' || !('isValid' in v) || v.isValid !== true || !('position' in v) || !v.position || typeof v.position !== 'object') throw new Error('本地条码引擎返回无效结果');
    const length = new TextEncoder().encode(v.text).length;bytes += length;
    if (length > 65536 || bytes > 1024 * 1024) throw new Error('识别内容超过单码 64 KB 或单图 1 MB 上限');
    const position = v.position;
    const corner = (key: string): Point => {
      const point = Reflect.get(position, key);
      if (!point || typeof point !== 'object' || !('x' in point) || !('y' in point) || typeof point.x !== 'number' || typeof point.y !== 'number'
        || !Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.y < 0 || point.x > width || point.y > height) throw new Error('条码位置超出图片范围');
      return { x: point.x, y: point.y };
    };
    return { format: v.format, text: v.text, position: { topLeft: corner('topLeft'), topRight: corner('topRight'), bottomRight: corner('bottomRight'), bottomLeft: corner('bottomLeft') } };
  }).sort((a, b) => a.position.topLeft.y - b.position.topLeft.y || a.position.topLeft.x - b.position.topLeft.x);
}
