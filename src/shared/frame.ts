import type { BackgroundImage, FrameStyle, ImageFrameLayout, Rect, Wallpaper } from './model.js';
import { parseBlurEffect } from './frame-blur.ts';

export const maxBackgroundBytes = 8 * 1024 * 1024;
export const maxBackgroundPixels = 16_000_000;
export function webpSize(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  const invalid = () => new Error('背景 WebP 格式无效、包含动画或超过 1600 万像素');
  if (bytes.length < 26 || bytes.length > maxBackgroundBytes || tag(0) !== 'RIFF' || tag(8) !== 'WEBP' || view.getUint32(4, true) + 8 !== bytes.length) throw invalid();
  let canvas: { width: number; height: number } | undefined, pixels: { width: number; height: number } | undefined;
  let offset = 12, chunks = 0;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length || ++chunks > 256) throw invalid();
    const type = tag(offset), size = view.getUint32(offset + 4, true), start = offset + 8;
    if (start + size + (size % 2) > bytes.length || type === 'ANIM' || type === 'ANMF') throw invalid();
    if (type === 'VP8X') {
      if (canvas || size !== 10 || bytes[start] & 2) throw invalid();
      const uint24 = (p: number) => bytes[p] + bytes[p + 1] * 256 + bytes[p + 2] * 65536;
      canvas = { width: uint24(start + 4) + 1, height: uint24(start + 7) + 1 };
    } else if (type === 'VP8 ' || type === 'VP8L') {
      if (pixels) throw invalid();
      if (type === 'VP8 ') {
        if (size < 10 || bytes[start] & 1 || bytes[start + 3] !== 0x9d || bytes[start + 4] !== 1 || bytes[start + 5] !== 0x2a) throw invalid();
        pixels = { width: view.getUint16(start + 6, true) & 0x3fff, height: view.getUint16(start + 8, true) & 0x3fff };
      } else {
        if (size < 5 || bytes[start] !== 0x2f) throw invalid();
        const bits = view.getUint32(start + 1, true);
        if (bits >>> 29) throw invalid();
        pixels = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
      }
    }
    offset = start + size + (size % 2);
  }
  if (!pixels || (canvas && (canvas.width !== pixels.width || canvas.height !== pixels.height)) ||
      !pixels.width || !pixels.height || pixels.width * pixels.height > maxBackgroundPixels) throw invalid();
  return pixels;
}
export const defaultFrame: FrameStyle = {
  background: 'transparent', color: '#ffffff', colorEnd: '#087f72', padding: 0, radius: 0, shadow: 'none',
};
export const wallpapers: readonly Wallpaper[] = ['aurora', 'dunes', 'blueprint', 'nebula', 'sunset', 'lagoon', 'forest', 'midnight', 'blossom'];
export const defaultImageFrameLayout: ImageFrameLayout = { aspect: 'native', horizontal: 'center', vertical: 'center' };
export const imageFrameAspects: readonly ImageFrameLayout['aspect'][] = ['native', '1:1', '4:3', '3:4', '16:9', '9:16'];

export function parseImageFrameLayout(value: unknown): ImageFrameLayout {
  const invalid = () => new Error('图片输出比例或内容对齐无效');
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => key !== 'aspect' && key !== 'horizontal' && key !== 'vertical')) throw invalid();
  const f = value as Record<string, unknown>;
  const aspect = imageFrameAspects.find(v => v === f.aspect);
  const horizontal = (['left', 'center', 'right'] as const).find(v => v === f.horizontal);
  const vertical = (['top', 'center', 'bottom'] as const).find(v => v === f.vertical);
  if (!aspect || !horizontal || !vertical) throw invalid();
  return { aspect, horizontal, vertical };
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('背景格式无效');
  return value as Record<string, unknown>;
}

export function parseBackgroundImage(value: unknown): BackgroundImage {
  const image = object(value), source = image.source;
  if (typeof source !== 'string' || source.length > Math.ceil(maxBackgroundBytes / 3) * 4 + 22 ||
      !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(source) || (source.length - 22) % 4) {
    throw new Error('背景必须内嵌有效 PNG，最多 8 MB；不允许外部地址');
  }
  if ((source.length - 22) / 4 * 3 - (source.endsWith('==') ? 2 : source.endsWith('=') ? 1 : 0) > maxBackgroundBytes) throw new Error('背景 PNG 超过 8 MB');
  const head = atob(source.slice(22, 66));
  const uint32 = (offset: number) => [...head.slice(offset, offset + 4)].reduce((n, c) => n * 256 + c.charCodeAt(0), 0);
  const width = uint32(16), height = uint32(20);
  if (head.length < 33 || uint32(8) !== 13 || head.slice(12, 16) !== 'IHDR' || !width || !height ||
      width > 30000 || height > 30000 || width * height > maxBackgroundPixels ||
      image.width !== width || image.height !== height) {
    throw new Error('背景 PNG 尺寸无效或与声明不符，最多 1600 万像素');
  }
  return { source, width, height };
}

export function parseFrameStyle(value: unknown): FrameStyle {
  const f = object(value);
  const background = (['transparent', 'solid', 'gradient', 'image', 'wallpaper', 'blurred'] as const).find(v => v === f.background);
  if (!background || typeof f.color !== 'string' || !/^#[a-f0-9]{6}$/i.test(f.color) ||
      typeof f.colorEnd !== 'string' || !/^#[a-f0-9]{6}$/i.test(f.colorEnd)) throw new Error('背景类型或颜色无效');
  if (typeof f.padding !== 'number' || !Number.isInteger(f.padding) || f.padding < 0 || f.padding > 512) throw new Error('背景留白必须为 0 至 512 的整数像素');
  if (typeof f.radius !== 'number' || !Number.isInteger(f.radius) || f.radius < 0 || f.radius > 128) throw new Error('背景圆角必须为 0 至 128 的整数像素');
  const shadow = (['none', 'soft', 'strong'] as const).find(v => v === f.shadow);
  if (!shadow) throw new Error('背景阴影类型无效');
  if (background !== 'image' && f.image !== undefined) throw new Error('非图片背景不能保留隐藏图片');
  if (background !== 'wallpaper' && f.wallpaper !== undefined) throw new Error('非壁纸背景不能保留壁纸属性');
  if (background !== 'blurred' && f.blur !== undefined) throw new Error('非模糊背景不能保留模糊设置');
  const frame: FrameStyle = {
    background, color: f.color, colorEnd: f.colorEnd,
    padding: f.padding, radius: f.radius, shadow,
  };
  if (background === 'blurred') frame.blur = parseBlurEffect(f.blur);
  if (f.layout !== undefined) frame.layout = parseImageFrameLayout(f.layout);
  if (background === 'image') frame.image = parseBackgroundImage(f.image);
  if (background === 'wallpaper') {
    const wallpaper = wallpapers.find(v => v === f.wallpaper);
    if (!wallpaper) throw new Error('背景壁纸类型无效');
    frame.wallpaper = wallpaper;
  }
  return frame;
}

export const builtinFrames: readonly { name: string; frame: FrameStyle }[] = [
  { name: '柔和青绿', frame: { ...defaultFrame, background: 'gradient', color: '#e4f5ef', colorEnd: '#c8d9f0', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '海盐蓝紫', frame: { ...defaultFrame, background: 'gradient', color: '#d7edfa', colorEnd: '#a4bdf4', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '薄荷青', frame: { ...defaultFrame, background: 'gradient', color: '#c6f0e6', colorEnd: '#69cdbf', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '晨曦珊瑚', frame: { ...defaultFrame, background: 'gradient', color: '#f9d8c6', colorEnd: '#f2a06f', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '玫瑰粉', frame: { ...defaultFrame, background: 'gradient', color: '#f7d3e5', colorEnd: '#e987c2', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '青空', frame: { ...defaultFrame, background: 'gradient', color: '#d8f4f1', colorEnd: '#7bc7d8', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '柠檬汽水', frame: { ...defaultFrame, background: 'gradient', color: '#ffedaa', colorEnd: '#f5c84d', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '暮色蓝橙', frame: { ...defaultFrame, background: 'gradient', color: '#85b5ee', colorEnd: '#f5a066', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '午夜蓝紫', frame: { ...defaultFrame, background: 'gradient', color: '#1e2a4a', colorEnd: '#6c5ce7', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '蜜桃日落', frame: { ...defaultFrame, background: 'gradient', color: '#ffb199', colorEnd: '#ff6a88', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '深海青', frame: { ...defaultFrame, background: 'gradient', color: '#134e4a', colorEnd: '#2dd4bf', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '樱花粉紫', frame: { ...defaultFrame, background: 'gradient', color: '#ffd6e8', colorEnd: '#c084fc', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '简洁浅灰', frame: { ...defaultFrame, background: 'solid', color: '#f2f3f5', padding: 48, shadow: 'strong' } },
  { name: '极光流线', frame: { ...defaultFrame, background: 'wallpaper', wallpaper: 'aurora', color: '#163c54', colorEnd: '#6dd5b3', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '暖日沙丘', frame: { ...defaultFrame, background: 'wallpaper', wallpaper: 'dunes', color: '#fbe6c5', colorEnd: '#d47962', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '蓝图网格', frame: { ...defaultFrame, background: 'wallpaper', wallpaper: 'blueprint', color: '#183b5b', colorEnd: '#9bd4ed', padding: 48, radius: 12, shadow: 'soft' } },
  { name: '星云紫夜', frame: { ...defaultFrame, background: 'wallpaper', wallpaper: 'nebula', color: '#2b1055', colorEnd: '#7597de', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '落日熔金', frame: { ...defaultFrame, background: 'wallpaper', wallpaper: 'sunset', color: '#f7b267', colorEnd: '#f25c54', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '碧波粼粼', frame: { ...defaultFrame, background: 'wallpaper', wallpaper: 'lagoon', color: '#dff6f0', colorEnd: '#2a9d8f', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '森野晨雾', frame: { ...defaultFrame, background: 'wallpaper', wallpaper: 'forest', color: '#1b4332', colorEnd: '#95d5b2', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '午夜霓虹', frame: { ...defaultFrame, background: 'wallpaper', wallpaper: 'midnight', color: '#0f1021', colorEnd: '#3a0ca3', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '樱粉流光', frame: { ...defaultFrame, background: 'wallpaper', wallpaper: 'blossom', color: '#fbc2eb', colorEnd: '#9d7bd8', padding: 48, radius: 16, shadow: 'soft' } },
  { name: '无效果', frame: { ...defaultFrame } },
];

function frameSize(crop: Pick<Rect, 'width' | 'height'>, frame: FrameStyle) {
  const width = crop.width + frame.padding * 2, height = crop.height + frame.padding * 2;
  if (!frame.layout || frame.layout.aspect === 'native') return { width, height };
  const [a, b] = frame.layout.aspect.split(':').map(Number);
  const units = Math.ceil(Math.max(width / a, height / b));
  return { width: a * units, height: b * units };
}

export function imageFrameLayout(crop: Pick<Rect, 'width' | 'height'>, frame?: FrameStyle) {
  const f = parseFrameStyle(frame ?? defaultFrame), { width, height } = frameSize(crop, f);
  if (![crop.width, crop.height, width, height].every(n => Number.isInteger(n) && n > 0) ||
      width * height > 80_000_000 || (frame && (width > 30000 || height > 30000))) {
    throw new Error('背景效果输出每边最多 30000 像素，总计最多 8000 万像素，内容尺寸必须为正整数');
  }
  const { horizontal, vertical } = f.layout ?? defaultImageFrameLayout;
  const extraX = width - crop.width - f.padding * 2, extraY = height - crop.height - f.padding * 2;
  return {
    width, height,
    insetX: f.padding + (horizontal === 'left' ? 0 : horizontal === 'right' ? extraX : Math.floor(extraX / 2)),
    insetY: f.padding + (vertical === 'top' ? 0 : vertical === 'bottom' ? extraY : Math.floor(extraY / 2)),
    radius: Math.min(f.radius, crop.width / 2, crop.height / 2),
  };
}

export function autoBalanceFrame(crop: Pick<Rect, 'width' | 'height'>, frame: FrameStyle): FrameStyle {
  const { width, height } = crop;
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 30000) || width * height > 80_000_000) throw new Error('裁剪尺寸超出背景输出限制');
  const parsed = parseFrameStyle(frame);
  imageFrameLayout(crop, { ...parsed, padding: 0 });
  const short = Math.min(width, height);
  let padding = Math.min(512, Math.max(24, Math.round(short * 0.08)), Math.floor((30000 - width) / 2), Math.floor((30000 - height) / 2));
  while (padding > 0) {
    const size = frameSize(crop, { ...parsed, padding });
    if (size.width <= 30000 && size.height <= 30000 && size.width * size.height <= 80_000_000) break;
    padding--;
  }
  return { ...parsed, padding, radius: Math.min(128, Math.round(short * 0.03)), shadow: padding >= 24 ? 'soft' : 'none' };
}
