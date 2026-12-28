import type { RecordingAnimationDirection, RecordingAnimationEffect, RecordingLayerAnimation } from './model.js';
import { t } from './messages/index.ts';

export const MIN_RECORDING_ANIMATION_MS = 100;
export const MAX_RECORDING_ANIMATION_MS = 2000;
export const RECORDING_ANIMATION_DIRECTIONS: readonly RecordingAnimationDirection[] = ['left', 'right', 'top', 'bottom'];
export const RECORDING_ANIMATION_EFFECTS: readonly RecordingAnimationEffect[] = ['blur', 'zoom-in', 'zoom-out', 'soft-reveal', 'circle'];
export const RECORDING_ANIMATION_FRAME_COUNT = 8;

function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new Error(t('动画设置包含无效字段'));
  return value as Record<string, unknown>;
}

export function parseRecordingLayerAnimation(value: unknown, layerDuration: number): RecordingLayerAnimation {
  const v = object(value, ['enter', 'exit', 'duration', 'fadeIn', 'fadeOut', 'enterEffect', 'exitEffect']);
  if (v.enter !== 'none' && RECORDING_ANIMATION_DIRECTIONS.indexOf(v.enter as RecordingAnimationDirection) < 0) throw new Error(t('入场动画方向无效'));
  if (v.exit !== 'none' && RECORDING_ANIMATION_DIRECTIONS.indexOf(v.exit as RecordingAnimationDirection) < 0) throw new Error(t('出场动画方向无效'));
  if (typeof v.duration !== 'number' || !Number.isSafeInteger(v.duration) || v.duration < MIN_RECORDING_ANIMATION_MS || v.duration > MAX_RECORDING_ANIMATION_MS) throw new Error(t('动画时长须为 {min} 至 {max} 的整数毫秒', { min: MIN_RECORDING_ANIMATION_MS, max: MAX_RECORDING_ANIMATION_MS }));
  if (v.fadeIn !== undefined && typeof v.fadeIn !== 'boolean' || v.fadeOut !== undefined && typeof v.fadeOut !== 'boolean') throw new Error(t('淡入淡出开关须为布尔值'));
  if (v.enterEffect !== undefined && RECORDING_ANIMATION_EFFECTS.indexOf(v.enterEffect as RecordingAnimationEffect) < 0) throw new Error(t('入场动画特效无效'));
  if (v.exitEffect !== undefined && RECORDING_ANIMATION_EFFECTS.indexOf(v.exitEffect as RecordingAnimationEffect) < 0) throw new Error(t('出场动画特效无效'));
  const used = (v.enter === 'none' && v.fadeIn !== true && v.enterEffect === undefined ? 0 : 1) + (v.exit === 'none' && v.fadeOut !== true && v.exitEffect === undefined ? 0 : 1);
  if (used && v.duration * used > layerDuration) throw new Error(t('图层至少需要 {ms} 毫秒动画，并保留可见停留时间', { ms: v.duration * used }));
  return { enter: v.enter as RecordingLayerAnimation['enter'], exit: v.exit as RecordingLayerAnimation['exit'], duration: v.duration,
    ...(v.fadeIn === undefined ? {} : { fadeIn: v.fadeIn }), ...(v.fadeOut === undefined ? {} : { fadeOut: v.fadeOut }),
    ...(v.enterEffect === undefined ? {} : { enterEffect: v.enterEffect as RecordingAnimationEffect }),
    ...(v.exitEffect === undefined ? {} : { exitEffect: v.exitEffect as RecordingAnimationEffect }) };
}

function slide(direction: RecordingAnimationDirection | 'none', axis: 'x' | 'y', phase: 'enter' | 'exit', start: number, end: number, duration: number): string {
  if (direction === 'none') return '';
  const size = axis === 'x' ? 'w' : 'h';
  const positive = direction === 'right' || direction === 'bottom';
  const sign = positive ? '+' : '-';
  if (phase === 'enter') return `${sign}${size}*(1-min(1\\,(t-${(start / 1000).toFixed(3)})/${(duration / 1000).toFixed(3)}))`;
  return `${sign}${size}*min(1\\,(t-${((end - duration) / 1000).toFixed(3)})/${(duration / 1000).toFixed(3)})`;
}

/** Adds bounded slide-in/out offsets to an ffmpeg overlay's final position expression. */
export function recordingAnimatedOverlayPosition(base: { x: string; y: string }, animation: RecordingLayerAnimation | undefined, start: number, end: number): { x: string; y: string } {
  if (!animation || (animation.enter === 'none' && animation.exit === 'none')) return base;
  const parsed = parseRecordingLayerAnimation(animation, end - start);
  const xEnter = parsed.enter === 'left' || parsed.enter === 'right' ? slide(parsed.enter, 'x', 'enter', start, end, parsed.duration) : '';
  const xExit = parsed.exit === 'left' || parsed.exit === 'right' ? slide(parsed.exit, 'x', 'exit', start, end, parsed.duration) : '';
  const yEnter = parsed.enter === 'top' || parsed.enter === 'bottom' ? slide(parsed.enter, 'y', 'enter', start, end, parsed.duration) : '';
  const yExit = parsed.exit === 'top' || parsed.exit === 'bottom' ? slide(parsed.exit, 'y', 'exit', start, end, parsed.duration) : '';
  return { x: `${base.x}${xEnter}${xExit}`, y: `${base.y}${yEnter}${yExit}` };
}

export function recordingAnimationFadeStage(animation: RecordingLayerAnimation | undefined, start: number, end: number): string {
  if (!animation || (!animation.fadeIn && !animation.fadeOut)) return '';
  const length = Number((animation.duration / 1000).toFixed(3)).toString(), seconds = (value: number) => Number((value / 1000).toFixed(3)).toString();
  return `format=rgba${animation.fadeIn ? `,fade=t=in:st=${seconds(start)}:d=${length}:alpha=1` : ''}${animation.fadeOut ? `,fade=t=out:st=${seconds(end - animation.duration)}:d=${length}:alpha=1` : ''}`;
}

export interface RecordingAnimationAtlasInfo { entranceFrames: number; exitFrames: number; holdFrame: number; frames: number }
export function recordingAnimationAtlasInfo(animation: RecordingLayerAnimation | undefined): RecordingAnimationAtlasInfo {
  const entranceFrames = animation?.enterEffect ? RECORDING_ANIMATION_FRAME_COUNT : 0;
  const exitFrames = animation?.exitEffect ? RECORDING_ANIMATION_FRAME_COUNT : 0;
  return { entranceFrames, exitFrames, holdFrame: entranceFrames, frames: entranceFrames + 1 + exitFrames };
}
export function recordingAnimationFrameIndex(animation: RecordingLayerAnimation | undefined, start: number, end: number, time: number): number {
  const info = recordingAnimationAtlasInfo(animation);
  if (!animation || (!animation.enterEffect && !animation.exitEffect)) return 0;
  const local = time - start, duration = animation.duration;
  if (local < 0) return info.holdFrame;
  if (animation.enterEffect && local < duration) return Math.min(info.entranceFrames - 1, Math.floor(local / duration * info.entranceFrames));
  if (animation.exitEffect && time >= end - duration) return info.holdFrame + 1 + Math.min(info.exitFrames - 1, Math.floor((time - (end - duration)) / duration * info.exitFrames));
  return info.holdFrame;
}
export function recordingAnimationPhasePlan(animation: RecordingLayerAnimation | undefined, start: number, end: number, fps: number, tileHeight: number, label: string): { offset: number; commands: string } {
  if (!animation || (!animation.enterEffect && !animation.exitEffect)) return { offset: 0, commands: '' };
  const initial = recordingAnimationFrameIndex(animation, start, end, 0);
  const frames = new Set<number>();
  const addRange = (from: number, to: number) => { for (let frame = Math.max(1, Math.floor(from)); frame <= Math.ceil(to); frame++) frames.add(frame); };
  if (animation.enterEffect) addRange(start * fps / 1000, (start + animation.duration) * fps / 1000 + 1);
  if (animation.exitEffect) addRange((end - animation.duration) * fps / 1000, end * fps / 1000 + 1);
  const lines: string[] = [];
  for (const frame of [...frames].sort((a, b) => a - b)) {
    const before = recordingAnimationFrameIndex(animation, start, end, (frame - 1) * 1000 / fps);
    const after = recordingAnimationFrameIndex(animation, start, end, frame * 1000 / fps);
    if (after !== before) lines.push(`${Number(((frame - 1) / fps).toFixed(3))} ${label} y ${after * tileHeight};`);
  }
  return { offset: initial * tileHeight, commands: lines.join('\n') };
}
/**
 * Draws one atlas tile from the already-rendered base sprite. Every value used here is injected into
 * the sandboxed canvas, so the function remains safe to serialize independently of module scope.
 */
export function drawRecordingAnimationFrame(context: CanvasRenderingContext2D, base: CanvasImageSource, width: number, height: number,
  tileWidth: number, tileHeight: number, effect: RecordingAnimationEffect | undefined, progress: number): void {
  context.save();context.globalAlpha = Math.max(0, Math.min(1, progress));
  let scale = 1, blur = 0;
  if (effect === 'blur' || effect === 'soft-reveal') blur = (1 - progress) * (effect === 'blur' ? 8 : 4);
  if (effect === 'zoom-in') scale = 0.75 + progress * 0.25;
  if (effect === 'zoom-out') scale = 1.25 - progress * 0.25;
  if (effect === 'soft-reveal') scale = 0.94 + progress * 0.06;
  if (effect === 'circle') {
    context.beginPath();context.arc(tileWidth / 2, tileHeight / 2, Math.max(0, Math.min(tileWidth, tileHeight) / 2 * progress), 0, Math.PI * 2);
    context.clip();
  }
  if (blur) context.filter = `blur(${blur.toFixed(2)}px)`;
  context.drawImage(base, (tileWidth - width * scale) / 2, (tileHeight - height * scale) / 2, width * scale, height * scale);
  context.restore();
}
