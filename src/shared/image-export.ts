import type { ResolvedImageExport } from './model.js';

export const maxImageExportBytes = 50 * 1024 * 1024;

export function parseImageExport(value: unknown, natural: { width: number; height: number }): ResolvedImageExport {
  if (![natural.width, natural.height].every(n => Number.isSafeInteger(n) && n > 0) || natural.width * natural.height > 80_000_000) throw new Error('原始导出尺寸无效');
  const input = value === undefined ? {} : value;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('导出设置格式无效');
  const o = input as Record<string, unknown>;
  const format = o.format === undefined ? 'png' : o.format;
  if (format !== 'png' && format !== 'jpeg') throw new Error('导出格式仅支持 PNG 和 JPEG');
  if ((o.width === undefined) !== (o.height === undefined)) throw new Error('导出宽高必须同时设置或同时使用原始尺寸');
  const width = o.width === undefined ? natural.width : o.width, height = o.height === undefined ? natural.height : o.height;
  if (typeof width !== 'number' || typeof height !== 'number' || ![width, height].every(n => Number.isInteger(n) && n >= 1 && n <= 30000)) throw new Error('导出尺寸每边必须为 1 至 30000 的整数像素');
  if (width * height > 80_000_000) throw new Error('导出尺寸最多支持 8000 万像素');
  const quality = o.quality === undefined ? 90 : o.quality, matte = o.matte === undefined ? '#ffffff' : o.matte;
  if (typeof quality !== 'number' || !Number.isInteger(quality) || quality < 1 || quality > 100) throw new Error('JPEG 导出质量必须为 1 至 100 的整数');
  if (typeof matte !== 'string' || !/^#[a-f0-9]{6}$/i.test(matte)) throw new Error('JPEG 导出底色必须为有效的六位颜色');
  return { format, width, height, quality, matte };
}
