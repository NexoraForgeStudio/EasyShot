import type { RecordingAsset, RecordingEdit, RecordingEffects, RecordingProject, RecordingProjectEvent, RecordingProjectSetup, RecordingProjectSource, RecordingQuality } from './model.js';
import { MAX_RECORDING_BYTES, MAX_RECORDING_MS, MAX_IMPORTED_VIDEO_MS } from './media.ts';
import { parseRecordingInput } from './recording-effects.ts';
import { parseRecordingTimeline, assertRecordingCompoundBranches, assertRecordingCompoundTimeline, MAX_COMPOUND_MEMBERS } from './recording-timeline.ts';
import { recordingCompositionLayout } from './recording-composition.ts';
import { recordingPostSize } from './recording-post.ts';
import { parseRecordingClickAppearance } from './recording-click.ts';
import { parseRecordingShortcutAppearance } from './recording-shortcut.ts';
import { parseRecordingCameraShape } from './recording-camera.ts';
import { parseRecordingQuality } from './recording-quality.ts';

export const MAX_PROJECT_BYTES = 2 * 1024 * 1024;
export const MAX_STUDIO_PROJECT_BYTES = 14 * 1024 * 1024;
export const MAX_RECORDING_EVENTS = 30000;
export const recordingIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export function recordingId(value: unknown): string {
  if (typeof value !== 'string' || !recordingIdPattern.test(value)) throw new Error('无效的录制标识');
  return value;
}
function object(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) throw new Error('录屏项目元数据字段无效');
  return value as Record<string, unknown>;
}
function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error('录屏项目数值超出范围');
  return value;
}
function effects(value: unknown, camera: boolean): RecordingEffects {
  const v = object(value, ['camera', 'cameraCorner', 'clicks', 'shortcuts', 'zoom', 'clickAppearance', 'shortcutAppearance', 'cameraShape']);
  if (typeof v.camera !== 'boolean' || typeof v.clicks !== 'boolean' || typeof v.shortcuts !== 'boolean' || typeof v.zoom !== 'boolean'
    || (v.cameraCorner !== 'left' && v.cameraCorner !== 'right') || (v.camera && !camera)) throw new Error('录屏项目增强图层或摄像头素材无效');
  return { camera: v.camera, cameraCorner: v.cameraCorner, clicks: v.clicks, shortcuts: v.shortcuts, zoom: v.zoom,
    ...(v.clickAppearance === undefined ? {} : { clickAppearance: parseRecordingClickAppearance(v.clickAppearance) }),
    ...(v.shortcutAppearance === undefined ? {} : { shortcutAppearance: parseRecordingShortcutAppearance(v.shortcutAppearance) }),
    ...(v.cameraShape === undefined ? {} : { cameraShape: parseRecordingCameraShape(v.cameraShape) }) };
}
function video(value: unknown): RecordingProject['video'] {
  const v = object(value, ['width', 'height', 'fps', 'quality']);
  const width = integer(v.width, 1, 8192), height = integer(v.height, 1, 8192);
  if (width * height > 16_000_000 || ![15, 30, 60].includes(Number(v.fps))) throw new Error('录屏项目尺寸或帧率无效');
  if (v.fps !== 15 && v.fps !== 30 && v.fps !== 60) throw new Error('录屏项目帧率无效');
  return { width, height, fps: v.fps, ...(v.quality === undefined ? {} : { quality: parseRecordingQuality(v.quality) }) };
}
export function parseRecordingProjectSetup(value: unknown): RecordingProjectSetup {
  const v = object(value, ['width', 'height', 'fps', 'effects', 'cursorCapture', 'quality']);
  if (v.cursorCapture !== undefined && v.cursorCapture !== 'independent') throw new Error('无效的独立光标采集标识');
  return { ...video({ width: v.width, height: v.height, fps: v.fps, quality: v.quality }), effects: effects(v.effects, true), ...(v.cursorCapture === undefined ? {} : { cursorCapture: v.cursorCapture }) };
}
export function parseRecordingAsset(value: unknown): RecordingAsset {
  if (value !== 'master' && value !== 'screen' && value !== 'camera') throw new Error('无效的录屏素材轨道');
  return value;
}
export function recordingDuration(value: unknown, imported=false): number { return integer(value, 1, imported?MAX_IMPORTED_VIDEO_MS:MAX_RECORDING_MS + 10000); }
export function parseRecordingEdit(value: unknown, duration: number, camera: boolean, events: RecordingProjectEvent[] = [], cursorCapture?: 'independent'): RecordingEdit {
  const v = object(value, ['trim', 'effects', 'timeline']), trim = object(v.trim, ['start', 'end']);
  const start = integer(trim.start, 0, duration), end = integer(trim.end, 1, duration);
  if (end <= start) throw new Error('剪辑终点必须晚于起点');
  return { trim: { start, end }, effects: effects(v.effects, camera), ...(v.timeline === undefined ? {} : { timeline: parseRecordingTimeline(v.timeline, duration, camera, events, cursorCapture) }) };
}
export function parseRecordingEvents(value: unknown, duration: number): RecordingProjectEvent[] {
  if (!Array.isArray(value) || value.length > MAX_RECORDING_EVENTS) throw new Error('录屏事件超过 30000 条上限');
  let previous = 0;
  return value.map(event => {
    const v = object(event, ['at', 'type', ...(event?.type === 'pointer' || event?.type === 'click' ? ['x', 'y'] : event?.type === 'shortcut' ? ['label'] : [])]);
    const at = integer(v.at, previous, duration); previous = at;
    if (v.type === 'pointer' || v.type === 'click') {
      if (typeof v.x !== 'number' || typeof v.y !== 'number' || !Number.isFinite(v.x) || !Number.isFinite(v.y)
        || v.x < 0 || v.x > 1 || v.y < 0 || v.y > 1) throw new Error('录屏事件坐标必须位于选区内');
      return { at, type: v.type, x: v.x, y: v.y };
    }
    if (v.type === 'shortcut') {
      const parsed = parseRecordingInput({ type: 'shortcut', label: v.label });
      if (parsed.type === 'shortcut') return { at, type: 'shortcut', label: parsed.label };
    }
    if (v.type === 'zoom' || v.type === 'pointer-leave' || v.type === 'pause') return { at, type: v.type };
    throw new Error('录屏事件类型不允许');
  });
}
export function recordingProjectVersion(edit: RecordingEdit, cursorCapture?: 'independent', quality?: RecordingQuality, compound = false, importedMedia = false): RecordingProject['version'] {
  if (edit.timeline?.composition?.zooms.some(z=>z.subject)) return 41;
  if (edit.timeline?.composition?.zooms.some(z=>z.cinematic)) return 40;
  if (edit.timeline?.duckMusic) return 39;
  if (edit.timeline?.segments.some(segment => segment.speed !== undefined)) return 38;
  const composition = edit.timeline?.composition;
  // v37 blurs the video behind itself as a composition background; older builds reject the blur field.
  if (composition?.frame.background === 'blurred') return 37;
  // v36 adds picture transform, chroma key, mask and beauty on the main track.
  if (edit.timeline?.picture !== undefined) return 36;
  // v35 records which display lane an inserted video sits on.
  if (edit.timeline?.videoOverlays?.some(layer => layer.lane !== undefined)) return 35;
  // v34 adds an independently lockable and hideable inserted-video track.
  if (edit.timeline?.videoTrack !== undefined) return 34;
  // v33 adds independently splittable music and voiceover ranges.
  if (edit.timeline?.audio?.musicParts !== undefined || edit.timeline?.audio?.voiceoverParts !== undefined) return 33;
  // v32 adds an independently controllable audio track.
  if (edit.timeline?.audioTrack !== undefined) return 32;
  // v31 adds imported non-WebM source projects.
  if (importedMedia) return 31;
  // v31 adds persistent main-track lock/hide/mute state.
  if (edit.timeline?.track !== undefined) return 31;
  // v30 adds a separate voiceover clip on the audio track; older builds reject the field outright.
  if (edit.timeline?.audio?.voiceover !== undefined) return 30;
  // v29 records stock provenance on imported media; older builds reject the stock field.
  if (edit.timeline?.audio?.music?.asset.stock !== undefined
    || edit.timeline?.videoOverlays?.some(layer => layer.asset.stock !== undefined)
    || edit.timeline?.elements?.some(layer => layer.image?.stock !== undefined)) return 29;
  // v28 added independently timed managed video overlays.
  if (edit.timeline?.videoOverlays !== undefined) return 28;
  // v27 added independent fade-in/out animation on retained source clips.
  if (edit.timeline?.segments.some(segment => segment.animation !== undefined)) return 27;
  // v26 added blurred, zoomed and reveal/circle atlas animations.
  if (edit.timeline?.texts?.some(text => text.animation?.enterEffect !== undefined || text.animation?.exitEffect !== undefined)
    || edit.timeline?.elements?.some(element => element.animation?.enterEffect !== undefined || element.animation?.exitEffect !== undefined)) return 26;
  // v25 added independently selectable alpha fades on animated layers.
  if (edit.timeline?.texts?.some(text => text.animation?.fadeIn !== undefined || text.animation?.fadeOut !== undefined)
    || edit.timeline?.elements?.some(element => element.animation?.fadeIn !== undefined || element.animation?.fadeOut !== undefined)) return 25;
  // v24 added the explicit original-audio FFT denoise switch.
  if (edit.timeline?.audio?.noiseReduction !== undefined) return 24;
  // v23 added timed layer entrance/exit motion; older builds reject the animation field.
  if (edit.timeline?.texts?.some(text => text.animation !== undefined) || edit.timeline?.elements?.some(element => element.animation !== undefined)) return 23;
  // v22 added embedded local image overlays; vector-only element layers remain v21.
  if (edit.timeline?.elements?.some(element => element.kind === 'image')) return 22;
  // v21 added timed vector and system-emoji overlays; older builds reject the elements field outright.
  if (edit.timeline?.elements !== undefined) return 21;
  // v20 added the timed text layers; older builds reject the texts field outright.
  if (edit.timeline?.texts !== undefined) return 20;
  // v19 added the adjust grading block; older builds reject the adjust field outright.
  if (edit.timeline?.adjust !== undefined) return 19;
  // v18 added the fill framing mode; older builds reject the fit field outright.
  if (composition?.fit !== undefined) return 18;
  // v17 makes a project a compound that pins its member recordings; older builds reject the sources field outright.
  if (compound) return 17;
  // v16 added reversed playback; older builds reject the reverse field outright.
  if (edit.timeline?.reverse !== undefined) return 16;
  // v15 added whole-timeline looping; older builds reject the repeat field outright.
  if (edit.timeline?.repeat !== undefined) return 15;
  // v14 added the 4:3 and 3:4 ratios and an exact custom output height; older builds would reject either.
  if (composition !== undefined && (composition.aspect === '4:3' || composition.aspect === '3:4' || composition.aspect === 'custom' || composition.height !== undefined)) return 14;
  if (edit.timeline?.geometry !== undefined) return 13;
  if (edit.timeline?.speed !== undefined) return 12;
  if (quality !== undefined || edit.timeline?.quality !== undefined) return 11;
  if (edit.effects.cameraShape !== undefined || edit.timeline?.camera.shape !== undefined) return 10;
  if (edit.effects.shortcutAppearance !== undefined || edit.timeline?.shortcutAppearance !== undefined || edit.timeline?.shortcuts !== undefined) return 9;
  if (edit.effects.clickAppearance !== undefined || edit.timeline?.clickAppearance !== undefined) return 8;
  if (edit.timeline?.motionBlur !== undefined) return 7;
  if (cursorCapture) return edit.timeline?.cursor.shape === undefined ? 5 : 6;
  return edit.timeline?.crop || edit.timeline?.audio ? 4 : edit.timeline?.composition ? 3 : edit.timeline ? 2 : 1;
}
export function parseRecordingSources(value: unknown): RecordingProjectSource[] {
  if (!Array.isArray(value) || !value.length) throw new Error('复合录屏项目必须按顺序保留至少一个成员录屏');
  if (value.length > MAX_COMPOUND_MEMBERS) throw new Error(`复合录屏项目最多合并 ${MAX_COMPOUND_MEMBERS} 条录屏`);
  const seen = new Set<string>();
  return value.map(entry => {
    const v = object(entry, ['id', 'role', 'durationMs', 'bytes', 'sha256']), id = recordingId(v.id);
    if (v.role !== 'master' && v.role !== 'screen') throw new Error('合并成员只能引用合成成片或增强前屏幕素材');
    if (seen.has(id)) throw new Error('同一条录屏不能在复合项目中重复出现');
    seen.add(id);
    if (typeof v.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(v.sha256)) throw new Error('合并成员素材校验值无效');
    return { id, role: v.role, durationMs: recordingDuration(v.durationMs), bytes: integer(v.bytes, 4, MAX_RECORDING_BYTES), sha256: v.sha256 };
  });
}
export function parseRecordingProject(value: unknown): RecordingProject {
  const v = object(value, ['format', 'version', 'id', 'revision', 'createdAt', 'durationMs', 'video', 'assets', 'media', 'sources', 'events', 'edit', 'cursorCapture']);
  if (v.format !== 'easyshot-recording' || ![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41].includes(Number(v.version))) throw new Error('不支持此录屏项目版本');
  if (v.cursorCapture !== undefined && v.cursorCapture !== 'independent') throw new Error('无效的独立光标采集标识');
  const cursorCapture = v.cursorCapture;
  const durationMs = recordingDuration(v.durationMs,v.media!==undefined), sources = v.sources === undefined ? undefined : parseRecordingSources(v.sources), compound = sources !== undefined;
  const media = v.media === undefined ? undefined : (() => {
    const m = object(v.media, ['fileName', 'name', 'bytes', 'sha256', 'width', 'height', 'fps', 'hasAudio']);
    if (typeof m.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(m.sha256) || m.fileName !== `source-${m.sha256}.media`) throw new Error('导入视频文件名或校验值无效');
    if (typeof m.name !== 'string' || !m.name.trim() || m.name.length > 200 || /[\/\\\x00-\x1f\x7f]/.test(m.name)) throw new Error('导入视频名称无效');
    if (typeof m.hasAudio !== 'boolean') throw new Error('导入视频音轨标记无效');
    const width = integer(m.width, 1, 8192), height = integer(m.height, 1, 8192);
    if (width * height > 16_000_000 || ![15, 30, 60].includes(m.fps as number)) throw new Error('导入视频尺寸或帧率无效');
    return { fileName: m.fileName, name: m.name.trim(), bytes: integer(m.bytes, 4, MAX_RECORDING_BYTES), sha256: m.sha256,
      width, height, fps: m.fps as 15 | 30 | 60, hasAudio: m.hasAudio };
  })();
  if (media && (compound || v.assets !== undefined)) throw new Error('导入视频项目不得同时携带录屏素材或复合成员');
  if (media && v.cursorCapture !== undefined) throw new Error('导入视频项目不得携带独立光标采集标识');
  if (media && (!Array.isArray(v.events) || v.events.length)) throw new Error('导入视频项目不得携带录屏事件');
  if (compound) {
    if (v.assets !== undefined) throw new Error('复合录屏项目不得携带自有素材文件');
    if (v.cursorCapture !== undefined) throw new Error('复合录屏项目不得携带独立光标采集标识，光标由各成员提供');
    if (!Array.isArray(v.events) || v.events.length) throw new Error('复合录屏项目自身不得携带事件，事件由各成员提供');
    if (sources.some(source => source.id === v.id)) throw new Error('复合录屏项目不能引用自身');
    if (sources.reduce((sum, source) => sum + source.durationMs, 0) !== durationMs) throw new Error('复合录屏项目时长必须等于所有成员时长之和');
  }
  const own = compound || media ? undefined : object(v.assets, ['master', 'screen', 'camera']);
  const asset = (value: unknown) => {
    const a = object(value, ['bytes', 'sha256']);
    if (typeof a.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(a.sha256)) throw new Error('录屏素材校验值无效');
    return { bytes: integer(a.bytes, 4, MAX_RECORDING_BYTES), sha256: a.sha256 };
  };
  const assets = own === undefined ? undefined : { master: asset(own.master), screen: asset(own.screen), ...(own.camera === undefined ? {} : { camera: asset(own.camera) }) };
  if (assets && Object.values(assets).reduce((sum, a) => sum + a.bytes, 0) > MAX_RECORDING_BYTES) throw new Error('录屏素材总量超过 1 GB');
  if (typeof v.createdAt !== 'string' || !Number.isFinite(Date.parse(v.createdAt)) || new Date(v.createdAt).toISOString() !== v.createdAt) throw new Error('录屏项目时间无效');
  const events = compound || media ? [] : parseRecordingEvents(v.events, durationMs);
  if (cursorCapture && !events.some(event => event.type === 'pointer' || event.type === 'click')) throw new Error('独立光标采集缺少保留轨迹，未发布为完整项目');
  const edit = parseRecordingEdit(v.edit, durationMs, !!assets?.camera, events, cursorCapture);
  if (compound && edit.timeline) assertRecordingCompoundTimeline(edit.timeline);
  const parsedVideo = video(v.video), expected = recordingProjectVersion(edit, cursorCapture, parsedVideo.quality, compound, media !== undefined);
  if (media && (media.width !== parsedVideo.width || media.height !== parsedVideo.height || media.fps !== parsedVideo.fps)) throw new Error('导入视频元数据与项目画布不一致');
  if (media && edit.timeline?.source !== 'master') throw new Error('导入视频项目只能使用主轨素材');
  if (compound) {
    if (parsedVideo.width % 2 || parsedVideo.height % 2) throw new Error('复合录屏画布宽高必须为偶数像素');
    if (edit.timeline) assertRecordingCompoundBranches((sources ?? []).map(source => source.durationMs), edit.timeline, parsedVideo.fps);
  }
  if (v.version !== expected) throw new Error('录屏项目版本与时间线／构图／音频格式不一致');
  if (expected < 9 && events.some(event => event.type === 'pause')) throw new Error('暂停事件需要新版录屏项目版本');
  const result: RecordingProject = {
    format: 'easyshot-recording', version: expected, id: recordingId(v.id), revision: integer(v.revision, 0, Number.MAX_SAFE_INTEGER - 1),
    createdAt: v.createdAt, durationMs, video: parsedVideo, ...(assets === undefined ? {} : { assets }), ...(media === undefined ? {} : { media }), ...(sources === undefined ? {} : { sources }),
    events, edit, ...(cursorCapture ? { cursorCapture } : {}),
  };
  const postSize = recordingPostSize(result.video, edit.timeline?.crop, edit.timeline?.geometry);
  if (edit.timeline?.composition) recordingCompositionLayout(edit.timeline.composition, postSize);
  const ownBytes = (assets === undefined ? 0 : Object.values(assets).reduce((sum, a) => sum + a.bytes, 0)) + (media?.bytes ?? 0);
  const audioBytes = (edit.timeline?.audio?.music?.asset.bytes ?? 0) + (edit.timeline?.audio?.voiceover?.asset.bytes ?? 0);
  if (ownBytes + audioBytes > MAX_RECORDING_BYTES) throw new Error('录屏素材、配乐与旁白总量超过 1 GB');
  if (new TextEncoder().encode(JSON.stringify(result)).length > (expected >= 3 ? MAX_STUDIO_PROJECT_BYTES : MAX_PROJECT_BYTES)) throw new Error(`录屏项目元数据超过 ${expected >= 3 ? 14 : 2} MB`);
  return result;
}
