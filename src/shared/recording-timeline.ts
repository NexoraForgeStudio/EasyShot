import type { Point, RecordingAudioPart, RecordingProject, RecordingProjectEvent, RecordingSegment, RecordingTimeline } from './model.js';
import { parseRecordingComposition } from './recording-composition.ts';
import { parseRecordingAudio, parseRecordingAdjust, parseRecordingCrop, parseRecordingGeometry } from './recording-post.ts';
import { parseRecordingTextLayers } from './recording-text.ts';
import { parseRecordingElementLayers } from './recording-elements.ts';
import { parseRecordingVideoOverlays } from './recording-video-overlays.ts';
import { parseRecordingCursorShape } from './recording-cursor.ts';
import { parseRecordingClickAppearance } from './recording-click.ts';
import { parseRecordingClipAnimation } from './recording-clip-animation.ts';
import { parseRecordingShortcutAppearance } from './recording-shortcut.ts';
import { normalizeRecordingPicture, parseRecordingPicture } from './recording-picture.ts';
import { parseRecordingCameraShape } from './recording-camera.ts';
import { parseRecordingQuality } from './recording-quality.ts';

export const MAX_RECORDING_SEGMENTS = 64;
/** Measured in G-VE6b at 3840 × 2160: 16 members peaked at 1.4 GB, while 32 crossed the 2 GiB render budget at 2.1 GB. */
export const MAX_COMPOUND_MEMBERS = 16;
export const MIN_RECORDING_SEGMENT_MS = 100;
export const MIN_RECORDING_SPEED = 0.25;
export const MAX_RECORDING_SPEED = 4;
export const RECORDING_SPEED_STEP = 0.05;
export const MIN_RECORDING_REPEAT = 1;
export const MAX_RECORDING_REPEAT = 6;
export function parseRecordingRepeat(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < MIN_RECORDING_REPEAT || value > MAX_RECORDING_REPEAT) throw new Error('循环次数须为 1–6 的整数');
  return value;
}
export function parseRecordingSpeed(value: unknown): number {
  const invalid = new Error('输出速率须为 0.25–4 之间、步进 0.05 的数值');
  if (typeof value !== 'number' || !Number.isFinite(value) || value < MIN_RECORDING_SPEED || value > MAX_RECORDING_SPEED) throw invalid;
  const hundredths = Math.round(value * 100);
  if (Math.abs(value * 100 - hundredths) > 1e-6 || hundredths % (RECORDING_SPEED_STEP * 100) !== 0) throw invalid;
  return hundredths / 100;
}
export function recordingSpeed(timeline: Pick<RecordingTimeline, 'speed'>): number {
  return timeline.speed === undefined ? 1 : parseRecordingSpeed(timeline.speed);
}
export function recordingSegmentSpeed(timeline: Pick<RecordingTimeline, 'speed'>, segment: RecordingSegment): number {
  return segment.speed === undefined ? recordingSpeed(timeline) : parseRecordingSpeed(segment.speed);
}
export function recordingRepeat(timeline: Pick<RecordingTimeline, 'repeat'>): number {
  return timeline.repeat === undefined ? 1 : parseRecordingRepeat(timeline.repeat);
}
export function parseRecordingReverse(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('反向播放只能开启或关闭');
  return value;
}
export function recordingReverse(timeline: Pick<RecordingTimeline, 'reverse'>): boolean {
  return timeline.reverse === undefined ? false : parseRecordingReverse(timeline.reverse);
}
/** `reverse` keeps every retained frame in memory, so the ceiling is a byte budget rather than a duration. */
export const MAX_REVERSE_HOLD_BYTES = 2 * 1024 * 1024 * 1024;
/** Measured on this repository's own converter: the reversed stream holds width × height × 1.5 bytes per retained frame. */
export function recordingReverseHoldBytes(video: { width: number; height: number; fps: number }, timeline: Pick<RecordingTimeline, 'segments' | 'speed' | 'repeat' | 'reverse'>): number {
  if (!recordingReverse(timeline)) return 0;
  return Math.round(timelineDuration(timeline) / 1000 * video.fps) * video.width * video.height * 3 / 2;
}
export function assertRecordingReverseFits(video: { width: number; height: number; fps: number }, timeline: Pick<RecordingTimeline, 'segments' | 'speed' | 'repeat' | 'reverse'>): void {
  const bytes = recordingReverseHoldBytes(video, timeline);
  if (bytes > MAX_REVERSE_HOLD_BYTES) throw new Error(`反向播放需缓存约 ${Math.ceil(bytes / 1024 / 1024)} MB 画面，超过 ${Math.floor(MAX_REVERSE_HOLD_BYTES / 1024 / 1024)} MB 上限，请缩短保留片段、减少循环次数或提高输出速率`);
}
export function recordingPlaybackSegments(timeline: Pick<RecordingTimeline, 'segments' | 'repeat'>): RecordingSegment[] {
  const repeat = recordingRepeat(timeline);
  if (timeline.segments.length * repeat > MAX_RECORDING_SEGMENTS) throw new Error(`循环后共 ${timeline.segments.length} 段 × ${repeat} 次，最多 ${MAX_RECORDING_SEGMENTS} 条渲染分支，请减少片段或循环次数`);
  return Array.from({ length: repeat }, () => timeline.segments.map(segment => ({ ...segment }))).flat();
}
function object(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) throw new Error('时间线包含无效字段');
  return value as Record<string, unknown>;
}
function finite(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error('时间线数值超出范围');
  return value;
}
export function parseRecordingMotionBlur(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) throw new Error('运动模糊强度须为 0–100 的整数');
  return value;
}
export function parseRecordingTimeline(value: unknown, duration: number, camera: boolean, events: readonly RecordingProjectEvent[], cursorCapture?: 'independent'): RecordingTimeline {
  const v = object(value, ['source', 'segments', 'camera', 'cursor', 'track', 'duckMusic', 'audioTrack', 'videoTrack', 'composition', 'adjust', 'picture', 'texts', 'elements', 'videoOverlays', 'crop', 'audio', 'speed', 'repeat', 'reverse', 'motionBlur', 'clickAppearance', 'shortcutAppearance', 'shortcuts', 'quality', 'geometry']);
  if (v.source !== 'master' && v.source !== 'screen') throw new Error('时间线画面来源无效');
  if (!Array.isArray(v.segments) || !v.segments.length || v.segments.length > MAX_RECORDING_SEGMENTS) throw new Error('时间线必须保留 1–64 个片段');
  const segments = v.segments.map(value => {
    const s = object(value, ['start', 'end', 'speed', 'animation']), start = finite(s.start, 0, duration), end = finite(s.end, 0, duration);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end - start < MIN_RECORDING_SEGMENT_MS) throw new Error('每个片段至少 100 毫秒，边界须为整数毫秒');
    return { start, end, ...(s.speed === undefined ? {} : { speed: parseRecordingSpeed(s.speed) }), ...(s.animation === undefined ? {} : { animation: parseRecordingClipAnimation(s.animation, end - start) }) };
  });
  const ordered = [...segments].sort((a, b) => a.start - b.start);
  if (ordered.some((segment, index) => index > 0 && segment.start < ordered[index - 1].end)) throw new Error('保留片段不能重叠或重复');
  const speed = v.speed === undefined ? undefined : parseRecordingSpeed(v.speed);
  const repeat = v.repeat === undefined ? undefined : parseRecordingRepeat(v.repeat);
  const reverse = v.reverse === undefined ? undefined : parseRecordingReverse(v.reverse);
  recordingPlaybackSegments({ segments, repeat });
  const c = object(v.camera, ['visible', 'x', 'y', 'width', 'height', 'shape']), p = object(v.cursor, ['visible', 'clicks', 'size', 'color', 'smoothing', 'shape']);
  if (typeof c.visible !== 'boolean' || (c.visible && !camera)) throw new Error('缺少可编辑摄像头素材');
  const x = finite(c.x, 0, 1), y = finite(c.y, 0, 1), width = finite(c.width, 0.01, 1), height = finite(c.height, 0.01, 1);
  if (x + width > 1.000000001 || y + height > 1.000000001) throw new Error('摄像头框必须完整位于画面内');
  if (typeof p.visible !== 'boolean' || typeof p.clicks !== 'boolean' || typeof p.color !== 'string' || !/^#[a-fA-F0-9]{6}$/.test(p.color)) throw new Error('光标样式无效');
  const size = finite(p.size, 4, 96);
  if (!Number.isSafeInteger(size)) throw new Error('光标尺寸须为 4–96 的整数像素');
  if (p.shape !== undefined && cursorCapture !== 'independent') throw new Error('光标外观替换仅支持无光标独立素材');
  const shape = p.shape === undefined ? undefined : parseRecordingCursorShape(p.shape);
  if (p.smoothing !== undefined && (cursorCapture !== 'independent' || v.source !== 'screen'
    || !Number.isInteger(p.smoothing) || typeof p.smoothing !== 'number' || p.smoothing < 0 || p.smoothing > 300)) throw new Error('光标平滑仅支持无光标独立素材，范围为 0–300 整数毫秒');
  if ((p.visible && !events.some(event => event.type === 'pointer' || event.type === 'click'))
    || (p.clicks && !events.some(event => event.type === 'click'))) throw new Error('没有对应的鼠标位置或点击事件，不能重建光标提示');
  if (v.shortcuts !== undefined && typeof v.shortcuts !== 'boolean') throw new Error('快捷键图层开关无效');
  if (v.shortcuts && (v.shortcutAppearance === undefined || !events.some(event => event.type === 'shortcut'))) throw new Error('缺少保留的快捷键事件或外观设置');
  const track = v.track === undefined ? undefined : (() => {
    const value = object(v.track, ['locked', 'hidden', 'muted', 'coverAt']);
    if (typeof value.locked !== 'boolean' || typeof value.hidden !== 'boolean' || typeof value.muted !== 'boolean') throw new Error('轨道锁定、隐藏或静音状态无效');
    const coverAt = value.coverAt === undefined ? undefined : finite(value.coverAt, 0, duration);
    if (coverAt !== undefined && !Number.isSafeInteger(coverAt)) throw new Error('轨道封面时间须为整数毫秒');
    return { locked: value.locked, hidden: value.hidden, muted: value.muted, ...(coverAt === undefined ? {} : { coverAt }) };
  })();
  const duckMusic = v.duckMusic === undefined ? undefined : (() => {
    if (!Array.isArray(v.duckMusic) || v.duckMusic.length > 4096) throw new Error('配乐避让区间无效');
    let previous = 0;
    return v.duckMusic.map(item => {
      const range = object(item, ['start', 'end']);
      const start = finite(range.start, previous, duration), end = finite(range.end, start, duration);
      previous = end;
      return { start, end };
    });
  })();
  const audioTrack = v.audioTrack === undefined ? undefined : (() => {
    const value = object(v.audioTrack, ['locked', 'muted']);
    if (typeof value.locked !== 'boolean' || typeof value.muted !== 'boolean') throw new Error('音频轨锁定或静音状态无效');
    return { locked: value.locked, muted: value.muted };
  })();
  const videoTrack = v.videoTrack === undefined ? undefined : (() => {
    const value = object(v.videoTrack, ['locked', 'hidden']);
    if (typeof value.locked !== 'boolean' || typeof value.hidden !== 'boolean') throw new Error('视频轨锁定或隐藏状态无效');
    return { locked: value.locked, hidden: value.hidden };
  })();
  return { ...(duckMusic ? { duckMusic } : {}), source: v.source, segments, camera: { visible: c.visible, x, y, width, height, ...(c.shape === undefined ? {} : { shape: parseRecordingCameraShape(c.shape) }) }, cursor: { visible: p.visible, clicks: p.clicks, size, color: p.color.toLowerCase(), ...(p.smoothing === undefined ? {} : { smoothing: p.smoothing }), ...(shape === undefined ? {} : { shape }) },
    ...(track === undefined ? {} : { track }),
    ...(audioTrack === undefined ? {} : { audioTrack }),
    ...(videoTrack === undefined ? {} : { videoTrack }),
    ...(v.crop === undefined ? {} : { crop: parseRecordingCrop(v.crop) }),
    ...(speed === undefined ? {} : { speed }),
    ...(repeat === undefined ? {} : { repeat }),
    ...(reverse === undefined ? {} : { reverse }),
    ...(v.motionBlur === undefined ? {} : { motionBlur: parseRecordingMotionBlur(v.motionBlur) }),
    ...(v.clickAppearance === undefined ? {} : { clickAppearance: parseRecordingClickAppearance(v.clickAppearance) }),
    ...(v.shortcutAppearance === undefined ? {} : { shortcutAppearance: parseRecordingShortcutAppearance(v.shortcutAppearance) }),
    ...(v.shortcuts === undefined ? {} : { shortcuts: v.shortcuts }),
    ...(v.quality === undefined ? {} : { quality: parseRecordingQuality(v.quality) }),
    ...(v.geometry === undefined ? {} : { geometry: parseRecordingGeometry(v.geometry) }),
    ...(v.audio === undefined ? {} : { audio: parseRecordingAudio(v.audio, timelineDuration({ segments, speed, repeat })) }),
    ...(v.composition === undefined ? {} : { composition: parseRecordingComposition(v.composition, duration, events) }),
    ...(v.adjust === undefined ? {} : { adjust: parseRecordingAdjust(v.adjust) }),
    ...(v.picture === undefined ? {} : (() => {
      const picture = normalizeRecordingPicture(parseRecordingPicture(v.picture));
      return picture === undefined ? {} : { picture };
    })()),
    // Captions live on the output clock, so their bounds follow the same length the audio uses.
    ...(v.texts === undefined ? {} : { texts: parseRecordingTextLayers(v.texts, timelineDuration({ segments, speed, repeat })) }),
    ...(v.elements === undefined ? {} : { elements: parseRecordingElementLayers(v.elements, timelineDuration({ segments, speed, repeat })) }),
    ...(v.videoOverlays === undefined ? {} : { videoOverlays: parseRecordingVideoOverlays(v.videoOverlays, timelineDuration({ segments, speed, repeat })) }) };
}
export function defaultRecordingTimeline(project: RecordingProject): RecordingTimeline {
  return project.edit.timeline ?? {
    source: project.cursorCapture ? 'screen' : 'master', segments: [{ ...project.edit.trim }],
    camera: { visible: !!project.assets?.camera && project.edit.effects.camera, x: project.edit.effects.cameraCorner === 'left' ? 0.02 : 0.75, y: 0.65, width: 0.23, height: 0.32,
      ...(project.edit.effects.cameraShape === undefined ? {} : { shape: project.edit.effects.cameraShape }) },
    cursor: { visible: !!project.cursorCapture, clicks: project.edit.effects.clicks && project.events.some(event => event.type === 'click'), size: project.cursorCapture ? 24 : 20, color: project.cursorCapture ? '#ffffff' : '#ffd54a', ...(project.cursorCapture ? { smoothing: 120 } : {}) },
    ...(project.edit.effects.clickAppearance === undefined ? {} : { clickAppearance: { ...project.edit.effects.clickAppearance } }),
    ...(project.edit.effects.shortcutAppearance === undefined ? {} : { shortcutAppearance: { ...project.edit.effects.shortcutAppearance },
      shortcuts: project.edit.effects.shortcuts && project.events.some(event => event.type === 'shortcut') }),
    ...(project.video.quality === undefined ? {} : { quality: project.video.quality }),
  };
}
export function timelineDuration(timeline: Pick<RecordingTimeline, 'segments' | 'speed' | 'repeat'>): number {
  const total = recordingPlaybackSegments(timeline).reduce((sum, segment) => sum + (segment.end - segment.start) / recordingSegmentSpeed(timeline, segment), 0);
  return Math.round(total);
}
export interface RecordingCompoundPiece extends RecordingSegment { member: number }
/** Maps the compound timeline's absolute cuts onto each pinned member's own clock. */
export function recordingCompoundCuts(memberDurations: readonly number[], segments: readonly RecordingSegment[]): RecordingCompoundPiece[][] {
  let offset = 0;
  return memberDurations.map((duration, member) => {
    const begin = offset;offset += duration;
    return segments.flatMap(segment => {
      const start = Math.max(begin, segment.start), end = Math.min(offset, segment.end);
      return end > start ? [{ member, start: start - begin, end: end - begin, ...(segment.speed === undefined ? {} : { speed: segment.speed }), ...(segment.animation === undefined ? {} : { animation: { ...segment.animation } }) }] : [];
    });
  });
}
/** What the compound renderer can actually apply; save-time parsing refuses the rest instead of failing at export. */
export function assertRecordingCompoundTimeline(timeline: RecordingTimeline): void {
  if (timeline.source !== 'master') throw new Error('合并渲染只能使用合成成片轨道');
  if (timeline.camera.visible || timeline.cursor.visible || timeline.cursor.clicks || timeline.shortcuts) throw new Error('合并渲染暂不支持录制期间的光标和快捷键图层');
  if(timeline.composition?.zooms.some(z=>!z.cinematic||z.follow)) throw Error('合并项目需使用固定焦点运镜');
}
/**
 * The compound graph cuts every member before the outer join, so its branch count is the sum of
 * every member's mapped cuts multiplied by the repeat cycles. The renderer restores edit order after splitting member inputs.
 */
export function assertRecordingCompoundBranches(memberDurations: readonly number[], timeline: Pick<RecordingTimeline, 'segments' | 'repeat'>, fps: number): void {
  const segments = [...timeline.segments].sort((a,b)=>a.start-b.start);
  if (segments.some((segment, index) => index > 0 && segment.start < segments[index - 1].end)) throw new Error('合并录屏的保留片段不能重叠');
  const pieces = recordingCompoundCuts(memberDurations, segments), repeat = recordingRepeat(timeline);
  const cuts = pieces.reduce((sum, list) => sum + list.length, 0), branches = cuts * repeat;
  if (branches > MAX_RECORDING_SEGMENTS) throw new Error(`合并后共 ${cuts} 个片段 × ${repeat} 次循环 = ${branches} 条渲染分支，最多 ${MAX_RECORDING_SEGMENTS} 条，请减少保留片段、合并成员或循环次数`);
  if (pieces.some(list => list.some(piece => Math.round((piece.end - piece.start) * fps / 1000) < 1))) throw new Error('合并切点距成员边界不足一帧，请移动保留片段');
}
export function splitRecordingSegment(segments: RecordingSegment[], index: number, at: number): RecordingSegment[] {
  const segment = segments[index];
  if (!segment || !Number.isSafeInteger(at) || at - segment.start < 100 || segment.end - at < 100) throw new Error('拆分后每段至少 100 毫秒');
  if (segments.length >= MAX_RECORDING_SEGMENTS) throw new Error('最多保留 64 个片段');
  const animation = (length: number) => segment.animation ? { animation: parseRecordingClipAnimation(segment.animation, length) } : {};
  return segments.flatMap((segment, i) => i === index ? [
    { ...segment, start: segment.start, end: at, ...animation(at - segment.start) },
    { ...segment, start: at, end: segment.end, ...animation(segment.end - at) },
  ] : [{ ...segment }]);
}
export function recordingSpeedRangeBounds(timeline: Pick<RecordingTimeline, 'segments'>, index: number): { start: number; end: number } {
  const segments = timeline.segments, segment = segments[index];
  if (!segment) throw new Error('请选择速度区间');
  let first = index, last = index;
  if (segment.speed !== undefined && !segment.animation) {
    while (first > 0 && segments[first - 1].speed === undefined && !segments[first - 1].animation && segments[first - 1].end === segments[first].start) first--;
    while (last + 1 < segments.length && segments[last + 1].speed === undefined && !segments[last + 1].animation && segments[last].end === segments[last + 1].start) last++;
  }
  return { start: segments[first].start, end: segments[last].end };
}
export function setRecordingSpeedRange(timeline: Pick<RecordingTimeline, 'segments'>, index: number, start: number, end: number, speed: number | undefined): RecordingSegment[] {
  const segment = timeline.segments[index];
  if (!segment) throw new Error('请选择速度区间');
  if (speed === undefined) return timeline.segments.map((value, position) => {
    const next = { ...value };if (position === index) delete next.speed;return next;
  });
  const rate = parseRecordingSpeed(speed), bounds = recordingSpeedRangeBounds(timeline, index);
  if (start < bounds.start || end > bounds.end) throw new Error('速度区间不能越过其他速度区间或剪辑边界');
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end - start < 100 || (start > bounds.start && start - bounds.start < 100) || (end < bounds.end && bounds.end - end < 100)) throw new Error('速度区间及相邻片段至少保留 100 毫秒');
  const first = timeline.segments.findIndex(value => value.start === bounds.start), last = timeline.segments.findIndex(value => value.end === bounds.end);
  const base = { ...segment, start: bounds.start, end: bounds.end };delete base.speed;delete base.animation;
  let parts: RecordingSegment[] = [base], selected = 0;
  if (start > bounds.start) { parts = splitRecordingSegment(parts, 0, start);selected = 1; }
  if (end < bounds.end) parts = splitRecordingSegment(parts, selected, end);
  parts[selected] = { ...parts[selected], speed: rate };
  if (segment.animation) parts = parts.map(value => {
    const fadeIn = segment.animation!.fadeIn && value.start === bounds.start, fadeOut = segment.animation!.fadeOut && value.end === bounds.end;
    return fadeIn || fadeOut ? { ...value, animation: parseRecordingClipAnimation({ ...segment.animation, fadeIn, fadeOut }, value.end - value.start) } : value;
  });
  const next = [...timeline.segments.slice(0, first), ...parts, ...timeline.segments.slice(last + 1)];
  if (next.length > MAX_RECORDING_SEGMENTS) throw new Error('最多保留 64 个片段');
  return next;
}
export function removeRecordingSegment(segments: RecordingSegment[], index: number): RecordingSegment[] {
  if (!segments[index] || segments.length <= 1) throw new Error('至少保留一个片段，不能删除最后一段');
  return segments.filter((_, i) => i !== index).map(segment => ({ ...segment }));
}
export function trimRecordingSegmentLeft(segments: RecordingSegment[], index: number, at: number): RecordingSegment[] {
  const segment = segments[index];
  if (!segment || !Number.isSafeInteger(at) || at - segment.start < 100 || segment.end - at < 100) throw new Error('裁切后片段至少保留 100 毫秒');
  const length = segment.end - at;
  return segments.map((segment, i) => i === index ? {
    ...segment, start: at,
    ...(segment.animation === undefined ? {} : { animation: parseRecordingClipAnimation(segment.animation, length) }),
  } : { ...segment });
}
export function trimRecordingSegmentRight(segments: RecordingSegment[], index: number, at: number): RecordingSegment[] {
  const segment = segments[index];
  if (!segment || !Number.isSafeInteger(at) || at - segment.start < 100 || segment.end - at < 100) throw new Error('裁切后片段至少保留 100 毫秒');
  const length = at - segment.start;
  return segments.map((segment, i) => i === index ? {
    ...segment, end: at,
    ...(segment.animation === undefined ? {} : { animation: parseRecordingClipAnimation(segment.animation, length) }),
  } : { ...segment });
}
export function moveRecordingSegment(segments: RecordingSegment[], index: number, to: number): RecordingSegment[] {
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(to) || !segments[index] || !segments[to]) throw new Error('片段位置无效');
  const copy = segments.map(segment => ({ ...segment })), [segment] = copy.splice(index, 1);copy.splice(to, 0, segment);return copy;
}
export function snapTimelineTime(value: number, boundaries: readonly number[], threshold: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(threshold) || threshold < 0) throw new Error('时间线吸附参数无效');
  let nearest = value, distance = threshold;
  for (const boundary of boundaries) {
    const current = Math.abs(boundary - value);
    if (Number.isFinite(boundary) && current <= distance) {
      nearest = boundary;
      distance = current;
    }
  }
  return Math.round(nearest);
}
export function splitRecordingAudioPart(parts: RecordingAudioPart[], index: number, at: number, rightId: string): RecordingAudioPart[] {
  const part = parts[index];
  if (!part || !Number.isSafeInteger(at) || at - part.start < 100 || part.start + part.duration - at < 100) throw new Error('音频拆分后每段至少保留 100 毫秒');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(rightId)) throw new Error('音频片段标识无效');
  const leftDuration = at - part.start, rightDuration = part.duration - leftDuration;
  return parts.flatMap((value, partIndex) => partIndex === index ? [
    { ...value, duration: leftDuration, fadeOut: 0 },
    { ...value, id: rightId, start: at, offset: value.offset + leftDuration, duration: rightDuration, fadeIn: 0 },
  ] : [{ ...value }]);
}
export function timelineSourceTime(timeline: Pick<RecordingTimeline, 'segments' | 'speed' | 'repeat' | 'reverse'>, outputMs: number): number {
  const total = timelineDuration(timeline);
  finite(outputMs, 0, total);
  // Reversal happens after concatenation, so a reversed output instant reads the forward instant it came from.
  return playedSourceTime(timeline, recordingReverse(timeline) ? total - outputMs : outputMs);
}
function playedSourceTime(timeline: Pick<RecordingTimeline, 'segments' | 'speed' | 'repeat'>, outputMs: number): number {
  let at = outputMs;
  for (const segment of recordingPlaybackSegments(timeline)) {
    const speed = recordingSegmentSpeed(timeline, segment);
    const duration = (segment.end - segment.start) / speed;
    if (at < duration) return segment.start + at * speed;
    at -= duration;
  }
  const last = timeline.segments.at(-1);
  if (!last) throw new Error('时间线没有片段');
  return last.end;
}
/**
 * Maps a source-clock instant to the first matching output-clock position. A removed range clamps
 * to the end of the preceding retained segment so applying audio never lands inside a cut.
 */
export function recordingOutputTime(timeline: Pick<RecordingTimeline, 'segments' | 'speed' | 'repeat' | 'reverse'>, sourceMs: number): number {
  const total = timelineDuration(timeline);
  let elapsed = 0, forward: number | undefined;
  for (const segment of recordingPlaybackSegments(timeline)) {
    const speed = recordingSegmentSpeed(timeline, segment);
    if (sourceMs >= segment.start && sourceMs <= segment.end) { forward = elapsed + (sourceMs - segment.start) / speed; break; }
    elapsed += (segment.end - segment.start) / speed;
  }
  if (forward === undefined) {
    elapsed = 0;
    for (const segment of recordingPlaybackSegments(timeline)) {
      if (sourceMs < segment.start) { forward = elapsed; break; }
      elapsed += (segment.end - segment.start) / recordingSegmentSpeed(timeline, segment);
    }
  }
  const position = Math.min(total, forward ?? total);
  return Math.round(recordingReverse(timeline) ? total - position : position);
}
export function recordingCursorState(events: readonly RecordingProjectEvent[], sourceMs: number): { pointer: Point | null; click: Point | null } {  let pointer: Point | null = null, click: Point | null = null, clickAt = -Infinity;
  for (const event of events) {
    if (event.at > sourceMs) break;
    if (event.type === 'pointer' || event.type === 'click') {
      pointer = { x: event.x, y: event.y };
      if (event.type === 'click') { click = { ...pointer };clickAt = event.at; }
    } else if (event.type === 'pause') { pointer = null; click = null; clickAt = -Infinity; }
    else if (event.type === 'pointer-leave') pointer = null;
  }
  return { pointer, click: sourceMs - clickAt < 650 ? click : null };
}
