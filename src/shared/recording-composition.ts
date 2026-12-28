import type { Point, RecordingAspectRatio, RecordingComposition, RecordingFit, RecordingProjectEvent, RecordingTimeline, RecordingZoom, Rect } from './model.js';
import { defaultFrame, parseFrameStyle } from './frame.ts';
import { t } from './messages/index.ts';
import { zoomViewport } from './recording-effects.ts';

export const MAX_RECORDING_ZOOMS = 64;
export const DEFAULT_RECORDING_ZOOM_FOLLOW_SPEED = 0.55;
export const DEFAULT_RECORDING_ZOOM_FOCUS_MARGIN = 0.45;
const ZOOM_FOCUS_FPS = 30;
function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new Error(t('视频构图或缩放包含无效字段'));
  return value as Record<string, unknown>;
}
function number(value: unknown, min: number, max: number, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) throw new Error(t('视频构图或缩放数值超出范围'));
  return value;
}
const RATIO_KEYS = ['4:3', '3:4', '16:9', '1:1', '9:16'] as const;
const RATIOS: Record<(typeof RATIO_KEYS)[number], number> = {
  '4:3': 4 / 3, '3:4': 3 / 4, '16:9': 16 / 9, '1:1': 1, '9:16': 9 / 16,
};
export const RECORDING_ASPECTS: readonly RecordingAspectRatio[] = ['native', ...RATIO_KEYS, 'custom'];
export const RECORDING_FITS: readonly RecordingFit[] = ['contain', 'cover'];
export interface RecordingCompositionLayout {
  width: number; height: number; content: Rect; radius: number;
  /** The pre-crop picture a cover framing scales to; absent when the content box already holds the whole picture. */
  cover?: { width: number; height: number };
}
export function defaultRecordingComposition(video: { width: number; height: number }): RecordingComposition {
  return { enabled: false, aspect: 'native', width: Math.max(32, Math.ceil(video.width / 2) * 2),
    frame: { ...defaultFrame, background: 'solid', color: '#f2f3f5', padding: Math.min(24, Math.floor(Math.min(video.width, video.height) / 10)) }, zooms: [] };
}
export function parseRecordingComposition(value: unknown, duration: number, events: readonly RecordingProjectEvent[]): RecordingComposition {
  const v = object(value, ['enabled', 'aspect', 'width', 'height', 'fit', 'frame', 'zooms']);
  if (typeof v.enabled !== 'boolean' || typeof v.aspect !== 'string' || !RECORDING_ASPECTS.includes(v.aspect as RecordingAspectRatio)) throw new Error(t('视频构图模式无效'));
  if (v.fit !== undefined && (!RECORDING_FITS.includes(v.fit as RecordingFit))) throw new Error(t('画幅内容须为适应或填充'));
  const aspect = v.aspect as RecordingAspectRatio;
  const width = number(v.width, 32, 8192, true);
  if (width % 2) throw new Error(t('视频输出宽度必须为 32–8192 的偶数像素'));
  let height: number | undefined;
  if (aspect === 'custom') {
    height = number(v.height, 32, 8192, true);
    if (height % 2) throw new Error(t('视频输出高度必须为 32–8192 的偶数像素'));
  } else if (v.height !== undefined) throw new Error(t('按比例构图不能同时指定高度，高度由画幅计算'));
  object(v.frame, ['background', 'color', 'colorEnd', 'padding', 'radius', 'shadow', 'image', 'wallpaper', 'blur']);
  const frame = parseFrameStyle(v.frame);
  if (!Array.isArray(v.zooms) || v.zooms.length > MAX_RECORDING_ZOOMS) throw new Error(t('最多保留 64 个缩放区间'));
  const zooms = v.zooms.map(value => {
    const z = object(value, ['start', 'end', 'scale', 'transition', 'x', 'y', 'follow', 'enabled', 'followSpeed', 'focusMargin', 'cinematic', 'subject']);
    const start = number(z.start, 0, duration, true), end = number(z.end, 0, duration, true);
    if (end - start < 100) throw new Error(t('每个缩放区间至少 100 毫秒'));
    if (typeof z.follow !== 'boolean') throw new Error(t('跟随光标设置无效'));
    if (z.follow && !events.some(event => event.type === 'pointer' || event.type === 'click')) throw new Error(t('没有保存鼠标位置，不能启用跟随光标'));
    if (z.cinematic !== undefined && z.cinematic !== true) throw Error(t('缩放开关设置无效'));
    if (z.enabled !== undefined && typeof z.enabled !== 'boolean') throw new Error(t('缩放开关设置无效'));
    let subject:RecordingZoom['subject'];
    if(z.subject!==undefined){
      if(!z.cinematic||z.follow||!Array.isArray(z.subject)||z.subject.length<2||z.subject.length>240) throw Error('Invalid subject path');
      let last=-1;
      subject=z.subject.map(point=>{
        const sample=object(point,['at','x','y']);
        const at=number(sample.at,0,1);
        if(at<=last) throw Error('Subject path out of order');
        last=at;
        return {at,x:number(sample.x,0,1),y:number(sample.y,0,1)};
      });
    }
    const followSpeed = z.followSpeed === undefined ? undefined : number(z.followSpeed, 0.2, 1);
    const focusMargin = z.focusMargin === undefined ? undefined : number(z.focusMargin, 0.2, 0.9);
    return { start, end, scale: number(z.scale, 1, 4), transition: number(z.transition, 0, Math.floor((end - start) / 2), true),
      x: number(z.x, 0, 1), y: number(z.y, 0, 1), follow: z.follow,
      ...(subject?{subject}:{}),
      ...(z.cinematic ? { cinematic:true as const } : {}),
      ...(z.enabled === undefined ? {} : { enabled: z.enabled as boolean }),
      ...(followSpeed === undefined ? {} : { followSpeed }), ...(focusMargin === undefined ? {} : { focusMargin }) };
  });
  const sorted = [...zooms].sort((a, b) => a.start - b.start);
  if (sorted.some((z, i) => i > 0 && z.start < sorted[i - 1].end)) throw new Error(t('缩放区间不能重叠'));
  return { enabled: v.enabled, aspect, width, ...(height === undefined ? {} : { height }), ...(v.fit === undefined ? {} : { fit: v.fit as RecordingFit }), frame, zooms };
}
export function recordingCompositionLayout(composition: RecordingComposition, video: { width: number; height: number }): RecordingCompositionLayout {
  if (!composition.enabled) return { width: Math.ceil(video.width / 2) * 2, height: Math.ceil(video.height / 2) * 2, content: { x: 0, y: 0, width: video.width, height: video.height }, radius: 0 };
  const width = number(composition.width, 32, 8192, true);
  const height = composition.aspect === 'custom' ? number(composition.height, 32, 8192, true)
    : composition.aspect === 'native' ? Math.round(width / (video.width / video.height) / 2) * 2
    : Math.round(width / RATIOS[composition.aspect] / 2) * 2;
  if (width % 2 || height % 2 || height < 2 || height > 8192 || width * height > 16_000_000) throw new Error(t('构图输出须为偶数尺寸、每边最多 8192，合计最多 1600 万像素'));
  const padding = composition.frame.padding, availableWidth = width - padding * 2, availableHeight = height - padding * 2;
  if (availableWidth < 2 || availableHeight < 2) throw new Error(t('留白过大，内容框必须至少保留 2 像素'));
  if (composition.fit === 'cover') {
    // Cover enlarges past the content box and the renderer crops the overflow, so nothing of the
    // picture is lost to padding but the edges leave the canvas.
    const scale = Math.max(availableWidth / video.width, availableHeight / video.height);
    const cover = { width: Math.max(availableWidth, Math.round(video.width * scale / 2) * 2), height: Math.max(availableHeight, Math.round(video.height * scale / 2) * 2) };
    if (cover.width > 8192 || cover.height > 8192 || cover.width * cover.height > 16_000_000) throw new Error(t('填充放大的画面须每边最多 8192、合计最多 1600 万像素，请降低输出宽度或改用适应'));
    return { width, height, content: { x: padding, y: padding, width: availableWidth, height: availableHeight },
      radius: Math.min(composition.frame.radius, availableWidth / 2, availableHeight / 2), cover };
  }
  const fit = Math.min(availableWidth / video.width, availableHeight / video.height);
  const w = Math.min(availableWidth, Math.max(2, Math.round(video.width * fit / 2) * 2));
  const h = Math.min(availableHeight, Math.max(2, Math.round(video.height * fit / 2) * 2));
  return { width, height, content: { x: Math.floor((width - w) / 2), y: Math.floor((height - h) / 2), width: w, height: h }, radius: Math.min(composition.frame.radius, w / 2, h / 2) };
}
export interface RecordingZoomFocusSample { at: number; x: number; y: number }
const clampCentre = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
/** A crop of this scale can only be centred this far from the middle, otherwise the picture slides out of frame. */
/** The centre range a crop of this scale can produce; half a crop away from an edge and the picture slides out of frame. */
export function recordingZoomCentreBounds(scale: number) { const half = 1 / (2 * Math.max(1, scale)); return { lo: half, hi: 1 - half }; }
const zoomRamp = (phase: number) => phase < 0.5 ? 4 * phase ** 3 : 1 - (-2 * phase + 2) ** 3 / 2;

/** Sampled once per preview frame: the centre chases the cursor with a safe band and exponential easing, and never overshoots. */
export function recordingZoomFocusPath(zoom: RecordingZoom, events: readonly RecordingProjectEvent[], fps = ZOOM_FOCUS_FPS): RecordingZoomFocusSample[] {
  const bounds = recordingZoomCentreBounds(zoom.scale), dead = (zoom.focusMargin ?? DEFAULT_RECORDING_ZOOM_FOCUS_MARGIN) * bounds.lo;
  const speed = zoom.followSpeed ?? DEFAULT_RECORDING_ZOOM_FOLLOW_SPEED;
  const positions: { at: number; x: number; y: number }[] = [];
  for (const event of events) if (event.type === 'pointer' || event.type === 'click') positions.push(event);
  positions.sort((a, b) => a.at - b.at);
  const follow = (current: number, raw: number) => {
    const wanted = clampCentre(raw, bounds.lo, bounds.hi), gap = wanted - current;
    if (Math.abs(gap) <= dead) return current;
    const goal = clampCentre(wanted - Math.sign(gap) * dead, bounds.lo, bounds.hi);
    const rate = 2 + 10 * speed + 6 * Math.abs(goal - current);
    return current + (goal - current) * (1 - Math.exp(-rate / fps));
  };
  const samples: RecordingZoomFocusSample[] = [];
  let x = clampCentre(zoom.x, bounds.lo, bounds.hi), y = clampCentre(zoom.y, bounds.lo, bounds.hi), cursor = 0;
  const frames = Math.round((zoom.end - zoom.start) * fps / 1000);
  for (let frame = 0; frame <= frames; frame++) {
    const at = zoom.start + (frame * 1000) / fps;
    while (cursor < positions.length && positions[cursor].at <= at) cursor++;
    if (cursor > 0) { x = follow(x, positions[cursor - 1].x); y = follow(y, positions[cursor - 1].y); }
    samples.push({ at: Math.round(at), x, y });
  }
  return samples;
}
/** Intervals authored before the smooth-follow controls exist deliberately build no path, so saved projects keep instant cursor zooms. */
export function buildRecordingZoomFocusPaths(zooms: readonly RecordingZoom[], events: readonly RecordingProjectEvent[], fps = ZOOM_FOCUS_FPS): (RecordingZoomFocusSample[] | undefined)[] {
  return zooms.map(zoom => zoom.follow && zoom.enabled !== false && (zoom.followSpeed !== undefined || zoom.focusMargin !== undefined)
    ? recordingZoomFocusPath(zoom, events, fps) : undefined);
}
function zoomFocusCentre(path: RecordingZoomFocusSample[], sourceMs: number): { x: number; y: number } {
  const first = path[0], last = path[path.length - 1];
  if (sourceMs <= first.at) return { x: first.x, y: first.y };
  if (sourceMs >= last.at) return { x: last.x, y: last.y };
  const after = path.find(sample => sample.at >= sourceMs)!, before = path[path.indexOf(after) - 1];
  const ratio = (sourceMs - before.at) / Math.max(Number.EPSILON, after.at - before.at);
  return { x: before.x + (after.x - before.x) * ratio, y: before.y + (after.y - before.y) * ratio };
}
export function recordingZoomAt(zooms: readonly RecordingZoom[], sourceMs: number, pointer?: Point,
  paths?: readonly (RecordingZoomFocusSample[] | undefined)[]): { scale: number; x: number; y: number } {
  const index = zooms.findIndex(zoom => zoom.enabled !== false && sourceMs >= zoom.start && sourceMs < zoom.end);
  if (index < 0) return { scale: 1, x: 0.5, y: 0.5 };
  const zoom = zooms[index];
  const phase = zoom.transition ? Math.min(1, (sourceMs - zoom.start) / zoom.transition, (zoom.end - sourceMs) / zoom.transition) : 1;
  const path = zoom.follow ? paths?.[index] : undefined;
  const center = zoom.subject ? zoomFocusCentre(zoom.subject,(sourceMs-zoom.start)/(zoom.end-zoom.start)) : path ? zoomFocusCentre(path, sourceMs) : zoom.follow && pointer ? pointer : zoom;
  return { scale: 1 + (zoom.scale - 1) * zoomRamp(phase), x: center.x, y: center.y };
}
export function recordingZoomViewport(video: { width: number; height: number }, zoom: { scale: number; x: number; y: number }) {
  const view = zoomViewport(video.width, video.height, zoom, zoom.scale);
  const width = Math.min(video.width, Math.max(1, Math.round(view.width))), height = Math.min(video.height, Math.max(1, Math.round(view.height)));
  return { x: Math.max(0, Math.min(video.width - width, Math.round(view.x))), y: Math.max(0, Math.min(video.height - height, Math.round(view.y))), width, height };
}
export interface RecordingPreviewZoomTrack {
  zooms: readonly RecordingZoom[]; paths: (RecordingZoomFocusSample[] | undefined)[];
  positions: { at: number; x: number; y: number }[];
}
export interface RecordingPreviewZoom { x: number; y: number; width: number; height: number; scale: number }
/** Preserve legacy master framing unless the user explicitly requests camera moves. */
export function buildRecordingPreviewZoom(timeline: Pick<RecordingTimeline, 'source' | 'composition'>, events: readonly RecordingProjectEvent[]): RecordingPreviewZoomTrack {
  const zooms = (timeline.composition?.zooms ?? []).filter(zoom => zoom.enabled !== false && (timeline.source === 'screen' || zoom.cinematic));
  const positions: { at: number; x: number; y: number }[] = [];
  for (const event of events) if (event.type === 'pointer' || event.type === 'click') positions.push(event);
  positions.sort((a, b) => a.at - b.at);
  return { zooms, paths: buildRecordingZoomFocusPaths(zooms, events), positions };
}
function retainedPosition(track: RecordingPreviewZoomTrack, sourceMs: number): Point | undefined {
  let lo = 0, hi = track.positions.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (track.positions[mid].at <= sourceMs) lo = mid + 1; else hi = mid; }
  return lo ? track.positions[lo - 1] : undefined;
}
export function recordingPreviewZoom(track: RecordingPreviewZoomTrack, video: { width: number; height: number }, sourceMs: number, pointer?: Point): RecordingPreviewZoom | undefined {
  if (!track.zooms.length) return undefined;
  const state = recordingZoomAt(track.zooms, sourceMs, pointer ?? retainedPosition(track, sourceMs), track.paths);
  // A flat ramp still shows the whole picture, and resampling it every frame would only cost the stage.
  if (state.scale <= 1.001) return undefined;
  return { ...recordingZoomViewport(video, state), scale: state.scale };
}
