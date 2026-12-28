import jsQR from 'jsqr';

export function validateQrSize(width: number, height: number): void {
  if (![width, height].every(value => Number.isInteger(value) && value > 0 && value <= 30000)
    || width * height > 20_000_000) throw new Error('二维码图片尺寸超过上限：每边最多 30000 像素，总计最多 2000 万像素');
}

export function decodeQr(pixels: Uint8ClampedArray, width: number, height: number): string | null {
  validateQrSize(width, height);
  if (!(pixels instanceof Uint8ClampedArray) || pixels.length !== width * height * 4) throw new Error('二维码像素数据无效');
  const decoder: unknown = jsQR;
  if (typeof decoder !== 'function') throw new Error('无法加载本地二维码引擎');
  const result: unknown = decoder(pixels, width, height, { inversionAttempts: 'attemptBoth' });
  if (result === null) return null;
  if (!result || typeof result !== 'object' || !('data' in result) || typeof result.data !== 'string') throw new Error('本地二维码引擎返回无效内容');
  return result.data;
}
