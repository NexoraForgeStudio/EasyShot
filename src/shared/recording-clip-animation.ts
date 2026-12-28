import type { RecordingClipAnimation, RecordingSegment } from './model.js';
import { t } from './messages/index.ts';

export const MIN_RECORDING_CLIP_ANIMATION_MS = 100;
export const MAX_RECORDING_CLIP_ANIMATION_MS = 2000;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['fadeIn', 'fadeOut', 'duration'].includes(key))) throw new Error(t('片段动画包含无效字段'));
  return value as Record<string, unknown>;
}

export function parseRecordingClipAnimation(value: unknown, segmentDuration: number): RecordingClipAnimation {
  const v = object(value);
  if (typeof v.fadeIn !== 'boolean' || typeof v.fadeOut !== 'boolean') throw new Error(t('片段动画淡入淡出开关无效'));
  if (!v.fadeIn && !v.fadeOut) throw new Error(t('片段动画至少启用淡入或淡出'));
  if (typeof v.duration !== 'number' || !Number.isSafeInteger(v.duration)
    || v.duration < MIN_RECORDING_CLIP_ANIMATION_MS || v.duration > MAX_RECORDING_CLIP_ANIMATION_MS) {
    throw new Error(t('片段动画时长须为 {min} 至 {max} 的整数毫秒', { min: MIN_RECORDING_CLIP_ANIMATION_MS, max: MAX_RECORDING_CLIP_ANIMATION_MS }));
  }
  const required = v.duration * (Number(v.fadeIn) + Number(v.fadeOut));
  if (required > segmentDuration) throw new Error(t('片段动画至少需要 {ms} 毫秒', { ms: required }));
  return { fadeIn: v.fadeIn, fadeOut: v.fadeOut, duration: v.duration };
}

export function recordingClipFadeFilters(animation: RecordingClipAnimation, segmentDuration: number): string {
  const checked = parseRecordingClipAnimation(animation, segmentDuration);
  const sides = Number(checked.fadeIn) + Number(checked.fadeOut);
  const seconds = Math.min(checked.duration, Math.floor(segmentDuration / sides)) / 1000;
  const length = segmentDuration / 1000, value = Number(seconds.toFixed(3)).toString();
  const stages: string[] = [];
  if (checked.fadeIn) stages.push(`fade=t=in:st=0:d=${value}`);
  if (checked.fadeOut) stages.push(`fade=t=out:st=${Number(Math.max(0, length - seconds).toFixed(3)).toString()}:d=${value}`);
  return stages.join(',');
}

export function recordingClipOpacityAt(segments: readonly RecordingSegment[], sourceTime: number): number {
  const segment = segments.find(value => sourceTime >= value.start && sourceTime <= value.end && value.animation);
  const animation = segment?.animation;
  if (!segment || !animation) return 1;
  const local = sourceTime - segment.start, remaining = segment.end - sourceTime;
  const fadeIn = animation.fadeIn ? Math.max(0, Math.min(1, local / animation.duration)) : 1;
  const fadeOut = animation.fadeOut ? Math.max(0, Math.min(1, remaining / animation.duration)) : 1;
  return Math.min(fadeIn, fadeOut);
}

export function applyRecordingClipTransition(segments: readonly RecordingSegment[], index: number, duration: number): RecordingSegment[] {
  const current = segments[index], next = segments[index + 1];
  if (!current || !next) throw new Error(t('请选择有下一片段的画面片段'));
  if (!Number.isSafeInteger(duration) || duration < MIN_RECORDING_CLIP_ANIMATION_MS || duration > MAX_RECORDING_CLIP_ANIMATION_MS) {
    throw new Error(t('过渡时长须为 {min} 至 {max} 的整数毫秒', { min: MIN_RECORDING_CLIP_ANIMATION_MS, max: MAX_RECORDING_CLIP_ANIMATION_MS }));
  }
  const decorate = (segment: RecordingSegment, fadeIn: boolean, fadeOut: boolean) => {
    const existing = segment.animation;
    const nextFadeIn = existing?.fadeIn ?? false, nextFadeOut = existing?.fadeOut ?? false;
    const requiredSides = Number(fadeIn || nextFadeIn) + Number(fadeOut || nextFadeOut);
    const allowed = Math.min(duration, Math.floor((segment.end - segment.start) / Math.max(1, requiredSides)));
    if (allowed < MIN_RECORDING_CLIP_ANIMATION_MS) throw new Error(t('片段太短，无法容纳该过渡'));
    return {
      ...segment,
      animation: parseRecordingClipAnimation({ fadeIn: fadeIn || nextFadeIn, fadeOut: fadeOut || nextFadeOut, duration: allowed }, segment.end - segment.start),
    };
  };
  return segments.map((segment, at) => at === index ? decorate(segment, false, true) : at === index + 1 ? decorate(segment, true, false) : { ...segment });
}
