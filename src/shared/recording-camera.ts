import type { RecordingCameraShape, Rect } from './model.js';

export function parseRecordingCameraShape(value: unknown): RecordingCameraShape {
  if (value !== 'rectangle' && value !== 'rounded' && value !== 'circle') throw new Error('摄像头形状无效');
  return value;
}
export function recordingCameraLayout(box: Rect, source: { width: number; height: number }, shape: RecordingCameraShape): { box: Rect; crop: Rect } {
  parseRecordingCameraShape(shape);
  if (![box.x, box.y, box.width, box.height, source.width, source.height].every(Number.isFinite)
    || Math.min(box.width, box.height, source.width, source.height) <= 0) throw new Error('摄像头图层尺寸无效');
  if (shape === 'circle') {
    const size = Math.max(1, Math.round(Math.min(box.width, box.height))), crop = Math.min(source.width, source.height);
    return { box: { x: Math.round(box.x + (box.width - size) / 2), y: Math.round(box.y + (box.height - size) / 2), width: size, height: size },
      crop: { x: (source.width - crop) / 2, y: (source.height - crop) / 2, width: crop, height: crop } };
  }
  const scale = Math.min(box.width / source.width, box.height / source.height), width = Math.max(1, Math.round(source.width * scale)), height = Math.max(1, Math.round(source.height * scale));
  return { box: { x: Math.round(box.x + (box.width - width) / 2), y: Math.round(box.y + (box.height - height) / 2), width, height },
    crop: { x: 0, y: 0, width: source.width, height: source.height } };
}
export function recordingCameraMask(width: number, height: number, shape: RecordingCameraShape): Uint8Array {
  parseRecordingCameraShape(shape);
  if (![width, height].every(value => Number.isInteger(value) && value > 0 && value <= 8192) || width * height > 16_000_000) throw new Error('摄像头蒙版尺寸超出范围');
  const pixels = new Uint8Array(width * height * 4), radius = shape === 'circle' ? Math.min(width, height) / 2 : Math.min(16, width / 8, height / 2);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let coverage = 0;
    for (const dy of [.25, .75]) for (const dx of [.25, .75]) {
      const px = x + dx, py = y + dy;
      const distance = shape === 'circle' ? Math.hypot(px - width / 2, py - height / 2)
        : Math.hypot(Math.max(radius - px, 0, px - (width - radius)), Math.max(radius - py, 0, py - (height - radius)));
      if (shape === 'rectangle' || distance <= radius) coverage++;
    }
    const at = (y * width + x) * 4, value = Math.round(coverage * 255 / 4);
    pixels.set([value, value, value, 255], at);
  }
  return pixels;
}
