import type { RecordingAnimationEffect, RecordingLayerAnimation } from './model.js';

export type RecordingElementCorner = 'nw' | 'ne' | 'sw' | 'se';
export interface RecordingCanvasPoint { x: number; y: number }
export interface RecordingCanvasRect { x: number; y: number; width: number; height: number }
export interface RecordingLayerVisualState {
  active: boolean;
  opacity: number;
  offsetX: number;
  offsetY: number;
  effect?: RecordingAnimationEffect;
  effectProgress: number;
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const roundPercent = (value: number) => Math.round(clamp01(value) * 100) / 100;

export function recordingLayerVisualState(
  layer: { start: number; end: number; animation?: RecordingLayerAnimation },
  time: number,
  size: { width: number; height: number },
): RecordingLayerVisualState {
  const animation = layer.animation;
  if (!animation) return { active: time >= layer.start && time <= layer.end, opacity: 1, offsetX: 0, offsetY: 0, effectProgress: 1 };
  const duration = Math.max(1, animation.duration);
  const enter = clamp01((time - layer.start) / duration);
  const exit = clamp01((time - (layer.end - duration)) / duration);
  const offset = (direction: RecordingLayerAnimation['enter'] | RecordingLayerAnimation['exit'], axis: 'x' | 'y', progress: number) => {
    const length = axis === 'x' ? size.width : size.height;
    if (axis === 'x' && direction === 'left' || axis === 'y' && direction === 'top') return -length * (1 - progress);
    if (axis === 'x' && direction === 'right' || axis === 'y' && direction === 'bottom') return length * (1 - progress);
    return 0;
  };
  const enterFade = animation.fadeIn ? enter : 1, exitFade = animation.fadeOut ? 1 - exit : 1;
  const effect = animation.enterEffect && enter < 1 ? animation.enterEffect : animation.exitEffect && exit > 0 ? animation.exitEffect : undefined;
  const enterOffsetX = offset(animation.enter, 'x', enter), enterOffsetY = offset(animation.enter, 'y', enter);
  const exitOffsetX = exit > 0 ? offset(animation.exit, 'x', exit) : 0, exitOffsetY = exit > 0 ? offset(animation.exit, 'y', exit) : 0;
  return {
    active: time >= layer.start && time <= layer.end,
    opacity: Math.min(enterFade, exitFade),
    offsetX: enterOffsetX + exitOffsetX,
    offsetY: enterOffsetY + exitOffsetY,
    ...(effect === undefined ? {} : { effect }),
    effectProgress: effect === animation.enterEffect && enter < 1 ? enter : effect === animation.exitEffect && exit > 0 ? 1 - exit : 1,
  };
}

export function moveRecordingCanvasLayer<T extends { x: number; y: number; width?: number; height?: number }>(layer: T, deltaX: number, deltaY: number): T {
  const halfWidth = layer.width === undefined ? 0 : layer.width / 2, halfHeight = layer.height === undefined ? 0 : layer.height / 2;
  return {
    ...layer,
    x: roundPercent(layer.x + deltaX),
    y: roundPercent(layer.y + deltaY),
    ...(layer.width === undefined ? {} : { x: Math.round(clamp(layer.x + deltaX, halfWidth, 1 - halfWidth) * 100) / 100 }),
    ...(layer.height === undefined ? {} : { y: Math.round(clamp(layer.y + deltaY, halfHeight, 1 - halfHeight) * 100) / 100 }),
  };
}

export function resizeRecordingElementFromCorner<T extends { x: number; y: number; width: number; height: number }>(
  layer: T, corner: RecordingElementCorner, pointer: RecordingCanvasPoint,
): T {
  const min = 0.02;
  let left = layer.x - layer.width / 2, right = layer.x + layer.width / 2;
  let top = layer.y - layer.height / 2, bottom = layer.y + layer.height / 2;
  if (corner.includes('w')) left = Math.min(clamp01(pointer.x), right - min);
  else right = Math.max(clamp01(pointer.x), left + min);
  if (corner.includes('n')) top = Math.min(clamp01(pointer.y), bottom - min);
  else bottom = Math.max(clamp01(pointer.y), top + min);
  return {
    ...layer,
    x: Math.round(((left + right) / 2) * 100) / 100,
    y: Math.round(((top + bottom) / 2) * 100) / 100,
    width: Math.round((right - left) * 100) / 100,
    height: Math.round((bottom - top) * 100) / 100,
  };
}

export function rotateRecordingElementFromPointers<T extends { x: number; y: number; rotation: number }>(
  layer: T, start: RecordingCanvasPoint, pointer: RecordingCanvasPoint,
): number {
  const angle = (point: RecordingCanvasPoint) => Math.atan2(point.y - layer.y, point.x - layer.x) * 180 / Math.PI;
  const raw = layer.rotation + angle(pointer) - angle(start);
  const normalized = ((raw + 180) % 360 + 360) % 360 - 180;
  return Math.round(normalized);
}


/** The rect a video overlay actually paints: contain-fit inside the nominal box, exactly as the FFmpeg stage pads it. */
export function recordingVideoOverlayBox(
  layer: { x: number; y: number; width: number; height: number },
  source: { videoWidth: number; videoHeight: number },
  video: { width: number; height: number },
): RecordingCanvasRect {
  const boxWidth = Math.max(2, Math.round(video.width * layer.width)), boxHeight = Math.max(2, Math.round(video.height * layer.height));
  const scale = Math.min(boxWidth / Math.max(1, source.videoWidth), boxHeight / Math.max(1, source.videoHeight));
  const width = source.videoWidth * scale, height = source.videoHeight * scale;
  return { x: layer.x * video.width - width / 2, y: layer.y * video.height - height / 2, width, height };
}
