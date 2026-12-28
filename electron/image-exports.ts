import { extname } from 'node:path';
import { maxImageExportBytes } from '../src/shared/image-export.ts';
import type { ImageExportOptions } from '../src/shared/model.js';

export function readExportImage(value: unknown): { bytes: Buffer; format: ImageExportOptions['format'] } {
  if (typeof value !== 'string') throw new Error('导出图片格式无效');
  const format = value.startsWith('data:image/png;base64,') ? 'png' : value.startsWith('data:image/jpeg;base64,') ? 'jpeg' : undefined;
  if (!format) throw new Error('导出图片仅支持 PNG 或 JPEG');
  const payload = value.slice(format === 'png' ? 22 : 23);
  const size = payload.length / 4 * 3 - (payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0);
  if (size > maxImageExportBytes) throw new Error('导出图片超过 50 MB，请缩小导出尺寸或降低 JPEG 质量');
  if (!payload.length || payload.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) throw new Error('导出图片编码格式无效');
  const bytes = Buffer.from(payload, 'base64');
  if (format === 'png' ? !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) :
    bytes.length < 5 || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255 || bytes[bytes.length - 2] !== 255 || bytes[bytes.length - 1] !== 217) {
    throw new Error('导出图片内容与 PNG / JPEG 格式不符');
  }
  return { bytes, format };
}

export function imageExportPath(path: string, format: ImageExportOptions['format']): string {
  const suffix = extname(path), normalized = suffix.toLowerCase(), extension = format === 'png' ? '.png' : '.jpg';
  if (normalized === extension || (format === 'jpeg' && normalized === '.jpeg')) return path;
  return `${['.png', '.jpg', '.jpeg'].includes(normalized) ? path.slice(0, -suffix.length) : path}${extension}`;
}
