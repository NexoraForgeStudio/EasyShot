import { magnifierSide } from './shared/region-precision';
import type { MagnifierSample } from './shared/region-precision';

export function drawRegionMagnifier(canvas: HTMLCanvasElement, snapshot: CanvasImageSource, sample: MagnifierSample): void {
  canvas.width = magnifierSide; canvas.height = magnifierSide;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('无法创建选区放大镜画布，请取消后重试');
  context.imageSmoothingEnabled = false;
  const s = sample.source, d = sample.destination;
  context.drawImage(snapshot, s.x, s.y, s.width, s.height, d.x, d.y, d.width, d.height);
}
