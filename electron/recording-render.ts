import { duckFilter } from '../src/shared/recording-duck.ts';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rename, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { crc32, deflateSync } from 'node:zlib';
import type { Point, RecordingComposition, RecordingCursorShape, RecordingProjectEvent, RecordingSegment, RecordingTimeline } from '../src/shared/model.js';
import { assertRecordingCompoundBranches, assertRecordingCompoundTimeline, assertRecordingReverseFits, MAX_COMPOUND_MEMBERS, parseRecordingMotionBlur, recordingCompoundCuts, recordingPlaybackSegments, recordingRepeat, recordingReverse, recordingSegmentSpeed, recordingSpeed, timelineDuration } from '../src/shared/recording-timeline.ts';
import { MAX_RECORDING_BYTES } from '../src/shared/media.ts';
import { runMediaProcess } from './media-process.ts';
import { buildRecordingZoomFocusPaths, recordingCompositionLayout, recordingZoomAt, recordingZoomViewport } from '../src/shared/recording-composition.ts';
import { recordingAdjustFilters, recordingAudioParts, recordingDimFilters, recordingGeometryFilters, recordingOpacityStage, recordingPostSize } from '../src/shared/recording-post.ts';
import { parseRecordingCursorShape, recordingCursorHotspot, recordingCursorPath, recordingCursorPixels } from '../src/shared/recording-cursor.ts';
import { parseRecordingClickAppearance, recordingClickPath, recordingClickPixels, RECORDING_CLICK_MS } from '../src/shared/recording-click.ts';
import type { RecordingClickAppearance } from '../src/shared/model.js';
import type { RecordingShortcutAppearance } from '../src/shared/model.js';
import { parseRecordingShortcutAppearance, recordingShortcutPath } from '../src/shared/recording-shortcut.ts';
import type { RecordingShortcutAtlas } from '../src/shared/recording-shortcut.ts';
import { parseRecordingTextLayers, recordingTextOverlayStage } from '../src/shared/recording-text.ts';
import type { RecordingTextSprite } from '../src/shared/recording-text.ts';
import { parseRecordingElementLayers, recordingElementOverlayStage } from '../src/shared/recording-elements.ts';
import { recordingAnimationAtlasInfo, recordingAnimationFadeStage, recordingAnimationPhasePlan } from '../src/shared/recording-animation.ts';
import type { RecordingElementLayer, RecordingTextLayer } from '../src/shared/model.js';
import { recordingCameraLayout, recordingCameraMask } from '../src/shared/recording-camera.ts';
import { recordingQualityPreset } from '../src/shared/recording-quality.ts';
import { recordingClipFadeFilters } from '../src/shared/recording-clip-animation.ts';
import { parseRecordingVideoOverlays, recordingVideoOverlayStage } from '../src/shared/recording-video-overlays.ts';
import { normalizeRecordingPicture, recordingBeautySettings, recordingKeyingStage, recordingPictureMaskRgba, recordingTransformContentFilters, recordingTransformPlacement } from '../src/shared/recording-picture.ts';
import { blurEffectSpecs, blurRadius } from '../src/shared/frame-blur.ts';

interface Video { width: number; height: number; fps: number }
function cursorPng(size: number, color: string, shape?: RecordingCursorShape): Buffer {
  return rgbaPng(size, size, recordingCursorPixels(size, color, shape));
}
function rgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const rows = Buffer.alloc(height * (width * 4 + 1)), header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  for (let y = 0; y < height; y++) rows.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  const chunk = (type: string, value: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), value]), length = Buffer.alloc(4), checksum = Buffer.alloc(4);
    length.writeUInt32BE(value.length); checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
function clickAtlas(appearance: RecordingClickAppearance, fps: number): Buffer {
  const size = appearance.diameter * 2 + 2, count = Math.ceil(RECORDING_CLICK_MS * fps / 1000) + 1;
  const width = count * size, rgba = new Uint8Array(width * size * 4);
  // A bounded atlas, rather than a full-duration RGBA movie, keeps memory independent of recording length.
  for (let frame = 1; frame < count; frame++) {
    const pixels = recordingClickPixels(appearance, (frame - 1) * 1000 / fps);
    for (let y = 0; y < size; y++) rgba.set(pixels.subarray(y * size * 4, (y + 1) * size * 4), (y * width + frame * size) * 4);
  }
  return rgbaPng(width, size, rgba);
}
export interface RecordingCompoundMember { source: string; durationMs: number; video: Video }
export interface RecordingRenderInput { source?: string; members?: readonly RecordingCompoundMember[]; camera?: string; music?: string; voiceover?: string; overlays?: readonly { path: string }[]; video: Video; events: readonly RecordingProjectEvent[]; timeline: RecordingTimeline; cursorCapture?: 'independent' }
export interface RecordingAnimationCommand { file: string; text: string }
export interface RecordingRenderGraph { graph: string; commands: string; cursorCommands: string; clickCommands: string; clickPhaseCommands: string; shortcutCommands: string; shortcutPhaseCommands: string; motionCommands: string; animationCommands?: RecordingAnimationCommand[]; videoOverlayInput?: number; seconds: number }
export interface RecordingJoinedSource { video: string; audio?: string; inputs: number }
export interface RecordingAudioGraph { graph: string; seconds: number; inputs: number }
/** Builds the same ordered audio clock used by MP4, but without opening or rendering a picture stream. */
export function recordingAudioGraph(input: RecordingRenderInput): RecordingAudioGraph {
  if (input.members !== undefined) throw new Error('合并录屏暂不支持单独导出音频');
  if (!input.source) throw new Error('音频导出缺少录屏素材');
  const playback = recordingPlaybackSegments(input.timeline), count = playback.length;
  const filters = [`[0:a:0]asetpts=PTS-STARTPTS,apad,asplit=${count}${playback.map((_, index) => `[a${index}]`).join('')}`];
  playback.forEach((segment, index) => {
    const relativeSpeed = recordingSegmentSpeed(input.timeline, segment) / recordingSpeed(input.timeline);
    const tempo = relativeSpeed === 1 ? '' : `,${recordingTempoStages(relativeSpeed).map(stage => `atempo=${stage}`).join(',')},apad,atrim=end=${(segment.end - segment.start) / 1000 / relativeSpeed}`;
    filters.push(`[a${index}]atrim=start=${segment.start / 1000}:end=${segment.end / 1000},asetpts=PTS-STARTPTS${tempo}[t${index}]`);
  });
  filters.push(`${playback.map((_, index) => `[t${index}]`).join('')}concat=n=${count}:v=0:a=1[joinedAudio]`);
  const seconds = timelineDuration(input.timeline) / 1000;
  let current = 'joinedAudio';
  if (recordingReverse(input.timeline)) { filters.push(`[${current}]areverse[reversedAudio]`);current = 'reversedAudio'; }
  const speed = recordingSpeed(input.timeline);
  if (speed !== 1) { filters.push(`[${current}]${recordingTempoStages(speed).map(stage => `atempo=${stage}`).join(',')}[pacedAudio]`);current = 'pacedAudio'; }
  const audio = input.timeline.audio;
  const musicParts = recordingAudioParts(audio, 'music'), voiceoverParts = recordingAudioParts(audio, 'voiceover');
  const fades = (value: { fadeIn: number; fadeOut: number }, length: number) =>
    `${value.fadeIn ? `,afade=t=in:st=0:d=${value.fadeIn / 1000}` : ''}${value.fadeOut ? `,afade=t=out:st=${(length - value.fadeOut) / 1000}:d=${value.fadeOut / 1000}` : ''}`;
  const denoise = audio?.noiseReduction ? 'afftdn=nr=60:nf=-25,' : '';
  filters.push(`[${current}]${denoise}volume=${audio?.muted || input.timeline.track?.muted ? 0 : audio?.volume ?? 1}${audio ? fades(audio, seconds * 1000) : ''},aresample=48000:out_chlayout=stereo[originalAudio]`);
  const mix: string[] = [];
  if (musicParts.length) {
    if (!input.music) throw new Error('音频导出缺少本地配乐素材');
    if (musicParts.length > 1) filters.push(`[1:a:0]asplit=${musicParts.length}${musicParts.map((_, index) => `[musicIn${index}]`).join('')}`);
    musicParts.forEach((part, index) => {
      const length = Math.min(seconds * 1000 - part.start, part.duration);
      if (length <= 0) throw new Error('配乐没有可导出的有效范围');
      const inputLabel = musicParts.length === 1 ? '[1:a:0]' : `[musicIn${index}]`, outputLabel = musicParts.length === 1 ? 'music' : `music${index}`;
      filters.push(`${inputLabel}atrim=start=${part.offset / 1000}:end=${(part.offset + length) / 1000},asetpts=PTS-STARTPTS,aresample=48000:out_chlayout=stereo,volume=${input.timeline.audioTrack?.muted ? 0 : part.volume}${fades(part, length)},adelay=${part.start}:all=1,apad${duckFilter(input.timeline)}[${outputLabel}]`);
      mix.push(outputLabel);
    });
  }
  if (voiceoverParts.length) {
    if (!input.voiceover) throw new Error('音频导出缺少旁白素材');
    const inputIndex = musicParts.length ? 2 : 1;
    if (voiceoverParts.length > 1) filters.push(`[${inputIndex}:a:0]asplit=${voiceoverParts.length}${voiceoverParts.map((_, index) => `[voiceIn${index}]`).join('')}`);
    voiceoverParts.forEach((part, index) => {
      const length = Math.min(seconds * 1000 - part.start, part.duration);
      if (length <= 0) throw new Error('旁白没有可导出的有效范围');
      const inputLabel = voiceoverParts.length === 1 ? `[${inputIndex}:a:0]` : `[voiceIn${index}]`, outputLabel = voiceoverParts.length === 1 ? 'voiceover' : `voice${index}`;
      filters.push(`${inputLabel}atrim=start=${part.offset / 1000}:end=${(part.offset + length) / 1000},asetpts=PTS-STARTPTS,aresample=48000:out_chlayout=stereo,volume=${input.timeline.audioTrack?.muted ? 0 : part.volume}${fades(part, length)},adelay=${part.start}:all=1,apad[${outputLabel}]`);
      mix.push(outputLabel);
    });
  }
  if (mix.length) filters.push(`[originalAudio]${mix.map(label => `[${label}]`).join('')}amix=inputs=${mix.length + 1}:duration=first:normalize=0[audio]`);
  else filters.push('[originalAudio]anull[audio]');
  filters.push('[audio]aresample=48000,asetpts=N/SR/TB[out]');
  return { graph: filters.join(';\n'), seconds, inputs: 1 + mix.length };
}
/** Switched-off intervals drop out entirely; smooth-follow ones get a per-frame centre path the crop and the overlays share. */
function recordingZoomTrack(timeline: RecordingTimeline, video: Video, events: readonly RecordingProjectEvent[]) {
  const zooms = (timeline.composition?.zooms ?? []).filter(zoom => zoom.enabled !== false && (timeline.source === 'screen' || zoom.cinematic));
  return { zooms, paths: buildRecordingZoomFocusPaths(zooms, events, video.fps) };
}
function recordingCommands(video: Video, events: readonly RecordingProjectEvent[], timeline: RecordingTimeline, independent = false): string {
  const times = new Set([0]);
  const { zooms, paths } = recordingZoomTrack(timeline, video, events), pointerEffects = timeline.cursor.visible || (timeline.cursor.clicks && !timeline.clickAppearance);
  for (const zoom of zooms) {
    times.add(zoom.start);times.add(zoom.end);
    for (let frame = Math.ceil(zoom.start * video.fps / 1000); frame <= Math.floor(zoom.end * video.fps / 1000); frame++) times.add(Math.floor(frame * 1000 / video.fps));
  }
  for (const event of events) {
    if (event.type === 'pointer' || event.type === 'click' || event.type === 'pointer-leave' || event.type === 'pause') times.add(event.at);
    if (event.type === 'click') times.add(event.at + 650);
  }
  let index = 0, pointer: Point | null = null, lastPosition: Point | undefined, click: Point | null = null, clickAt = -Infinity;
  const last = new Map<string, string>(), lines: string[] = [];
  for (const time of [...times].sort((a, b) => a - b)) {
    while (index < events.length && events[index].at <= time) {
      const event = events[index++];
      if (event.type === 'pointer' || event.type === 'click') {
        pointer = { x: event.x, y: event.y };
        lastPosition = pointer;
        if (event.type === 'click') { click = { ...pointer };clickAt = event.at; }
      } else if (event.type === 'pause') { pointer = null; click = null; clickAt = -Infinity; }
      else if (event.type === 'pointer-leave') pointer = null;
    }
    const commands: string[] = [];
    for (const [name, point, requested] of [
      ['cursor', timeline.cursor.visible ? pointer : null, timeline.cursor.size],
      ['click', timeline.cursor.clicks && time - clickAt < 650 ? click : null, timeline.cursor.size * 1.6],
    ] as const) {
      if (!pointerEffects) continue;
      if (name === 'click' && timeline.clickAppearance) continue;
      if (independent && name === 'cursor') continue;
      const size = Math.min(Math.round(requested), video.width, video.height);
      const x = point ? Math.round(Math.max(0, Math.min(video.width - size, point.x * video.width - size / 2))) : -10000;
      const y = point ? Math.round(Math.max(0, Math.min(video.height - size, point.y * video.height - size / 2))) : -10000;
      const position = `${x},${y}`;
      if (last.get(name) === position) continue;
      last.set(name, position);
      commands.push(`drawbox@${name} x ${x}`, `drawbox@${name} y ${y}`);
    }
    if (zooms.length) {
      const view = recordingZoomViewport(video, recordingZoomAt(zooms, time, lastPosition, paths)), value = `${view.x},${view.y},${view.width},${view.height}`;
      if (last.get('zoom') !== value) {
        last.set('zoom', value);
        commands.push(`crop@zoom w ${view.width}`, `crop@zoom h ${view.height}`, `crop@zoom x ${view.x}`, `crop@zoom y ${view.y}`);
      }
    }
    if (commands.length) lines.push(`${time / 1000} ${commands.join(', ')};`);
  }
  return lines.join('\n');
}
function recordingMotionCommands(timeline: RecordingTimeline, fps: number, weights: string): string {
  const windows: { start: number; end: number }[] = [];
  let elapsed = 0;
  const played = recordingPlaybackSegments(timeline);
  // A reversed stream meets the same cut boundaries mirrored in output time, so the blur resets follow them.
  for (const segment of recordingReverse(timeline) ? [...played].reverse() : played) {
    const start = Math.round(elapsed * fps / 1000), previous = windows.at(-1);
    if (previous && start <= previous.end) previous.end = start + 2;
    else windows.push({ start, end: start + 2 });
    elapsed += (segment.end - segment.start) / recordingSegmentSpeed(timeline, segment);
  }
  return windows.flatMap(({ start, end }) => [
    `${Math.floor(start * 1000 / fps) / 1000} tmix@motion weights '0 0 600';`,
    `${Math.floor(end * 1000 / fps) / 1000} tmix@motion weights '${weights}';`,
  ]).join('\n');
}
function recordingTempoStages(speed: number): number[] {
  const stages: number[] = [];
  let remaining = speed;
  // atempo only accepts 0.5–2 per stage, so legal rates decompose into chained stages.
  while (remaining > 2) { stages.push(2);remaining /= 2; }
  while (remaining < 0.5) { stages.push(0.5);remaining /= 0.5; }
  stages.push(Number(remaining.toFixed(6)));
  return stages;
}
// Preserve stream offsets on the video clock. Fill positive gaps and trim preroll
// before splitting, so every cut (including a reordered member) sees the same clock.
function alignedAudio(offset=0){
  const seconds=Number.isFinite(offset)?Math.max(-1800,Math.min(1800,offset)):0;
  return `asetpts=PTS-STARTPTS+(${seconds})/TB,aresample=async=1000:first_pts=0,apad`;
}
export function recordingRenderGraph(video: Video, events: readonly RecordingProjectEvent[], timeline: RecordingTimeline, audio: boolean, channels: { source: number; music: number; voiceover?: number; offset?:number } = { source: 2, music: 2 }, cursorCapture?: 'independent', assets: { shortcut?: RecordingShortcutAtlas; camera?: { width: number; height: number }; texts?: readonly RecordingTextSprite[]; elements?: readonly RecordingTextSprite[]; videoOverlayInput?: number } = {}, preJoined?: RecordingJoinedSource): RecordingRenderGraph {
  const motionBlur = timeline.motionBlur === undefined ? 0 : parseRecordingMotionBlur(timeline.motionBlur);
  assertRecordingReverseFits(video, timeline);
  // Causal asymmetric weights also avoid tmix's stale equal-weight accumulator after cut resets.
  const motionWeights = `${motionBlur} ${motionBlur * 2} ${600 - motionBlur * 3}`;
  if (preJoined) {
    assertRecordingCompoundTimeline(timeline);
    if (audio && preJoined.audio === undefined) throw new Error('合并音频轨道缺失');
  }
  if (timeline.cursor.smoothing !== undefined && (!cursorCapture || timeline.source !== 'screen')) throw new Error('光标平滑需要无光标独立素材');
  if (timeline.cursor.shape !== undefined) {
    if (cursorCapture !== 'independent') throw new Error('光标外观替换需要无光标独立素材');
    parseRecordingCursorShape(timeline.cursor.shape);
  }
  const filters: string[] = [], raw = timeline.source === 'screen' && !preJoined;
  const arrow = raw && !!cursorCapture && timeline.cursor.visible;
  const appearance = timeline.clickAppearance === undefined ? undefined : parseRecordingClickAppearance(timeline.clickAppearance);
  const click = raw && timeline.cursor.clicks && appearance;
  const shortcut = raw && timeline.shortcuts && timeline.shortcutAppearance;
  if (shortcut) parseRecordingShortcutAppearance(shortcut);
  const audioBaseInput = (preJoined?.inputs ?? (raw && timeline.camera.visible ? 2 : 1)) + (timeline.composition?.enabled ? 2 : 0);
  const voiceoverInput = audioBaseInput + (timeline.audio?.music ? 1 : 0);
  const arrowInput = voiceoverInput + (timeline.audio?.voiceover ? 1 : 0);
  const extraInput = audioBaseInput + (timeline.audio?.music ? 1 : 0) + (timeline.audio?.voiceover ? 1 : 0) + (arrow ? 1 : 0) + (click ? 1 : 0);
  // Captions ride the output clock, so their sprites are the very last inputs the converter opens.
  const texts = timeline.texts === undefined ? [] : parseRecordingTextLayers(timeline.texts, timelineDuration(timeline));
  if (texts.length && !assets.texts) throw new Error('文字图层精灵图渲染器不可用');
  if (assets.texts && assets.texts.length !== texts.length) throw new Error('文字图层精灵图数量与时间线不一致');
  const elements = timeline.elements === undefined ? [] : parseRecordingElementLayers(timeline.elements, timelineDuration(timeline));
  const videoOverlays = timeline.videoOverlays === undefined ? [] : parseRecordingVideoOverlays(timeline.videoOverlays, timelineDuration(timeline));
  if (elements.length && !assets.elements) throw new Error('元素图层精灵图渲染器不可用');
  if (assets.elements && assets.elements.length !== elements.length) throw new Error('元素图层精灵图数量与时间线不一致');
  const cameraMask = raw && timeline.camera.visible && !!timeline.camera.shape && timeline.camera.shape !== 'rectangle';
  const textBase = extraInput + (shortcut ? 1 : 0) + (cameraMask ? 1 : 0);
  const elementBase = textBase + texts.length;
  const videoOverlayInput = elementBase + elements.length;
  const overlaysComposited = videoOverlays.length > 0 && timeline.videoTrack?.hidden !== true;
  const pictureMaskInput = overlaysComposited ? videoOverlayInput + videoOverlays.length : elementBase + elements.length;
  const pictureEdit = timeline.picture === undefined ? undefined : normalizeRecordingPicture(timeline.picture);
  const beauty = pictureEdit?.beauty === undefined ? undefined : recordingBeautySettings(pictureEdit.beauty);
  const keying = pictureEdit?.keying === undefined ? undefined : recordingKeyingStage(pictureEdit.keying);
  let cursorCommands = '', clickCommands = '', clickPhaseCommands = '', shortcutCommands = '', shortcutPhaseCommands = '';
  let joinedCommands='';
  let pointer = false, zoom = false, joined: string, joinedAudioStream: string | undefined;
  const postSize = recordingPostSize(video, timeline.crop, timeline.geometry);
  if (preJoined) {
    // The compound join already cut, padded and concatenated the members on the source clock, so
    // crop and geometry run on that single joined canvas before reversal and pacing.
    let shaped = preJoined.video;
    if(timeline.composition?.zooms.length){
      // This join precedes global pacing. Project each source zoom through its retained cut.
      const composition=timeline.composition;
      let elapsed=0;
      const zooms=recordingPlaybackSegments(timeline).flatMap(clip=>{
        const rate=recordingSegmentSpeed(timeline,clip)/recordingSpeed(timeline);
        const mapped=composition.zooms.flatMap(z=>{
          const start=Math.round(elapsed+(Math.max(clip.start,z.start)-clip.start)/rate);
          const end=Math.round(elapsed+(Math.min(clip.end,z.end)-clip.start)/rate);
          return end>start?[{...z,start,end,transition:Math.min(Math.floor((end-start)/2),Math.round(z.transition/rate))}]:[];
        });
        elapsed+=(clip.end-clip.start)/rate;
        return mapped;
      });
      joinedCommands=recordingCommands(video,[],{...timeline,composition:{...composition,zooms}});
      if(joinedCommands){
        filters.push(`[${shaped}]fps=${video.fps},sendcmd=f=events.txt,crop@zoom=w=iw:h=ih:x=0:y=0:exact=1,scale=w=${video.width}:h=${video.height}:eval=frame[joinedZoom]`);
        shaped='joinedZoom';
      }
    }
    if (timeline.crop) {
      const c = timeline.crop;
      filters.push(`[${shaped}]crop=w=${c.width}:h=${c.height}:x=${c.x}:y=${c.y}:exact=1[joinedCropped]`);
      shaped = 'joinedCropped';
    }
    const geometry = recordingGeometryFilters(timeline.geometry);
    if (geometry.length) { filters.push(`[${shaped}]${geometry.join(',')}[joinedOriented]`); shaped = 'joinedOriented'; }
    const grade=recordingAdjustFilters(timeline.adjust);
    if(grade.length){
      filters.push(`[${shaped}]${grade.join(',')}[joinedGraded]`);
      shaped='joinedGraded';
    }
    joined = shaped;joinedAudioStream = preJoined.audio;
  } else {
  pointer = raw && (timeline.cursor.visible || (timeline.cursor.clicks && !appearance));
  const color = timeline.cursor.color.replace('#', '0x');
  const track = recordingZoomTrack(timeline, video, events);
  zoom = !!track.zooms.length;
  const cursorSize = Math.min(timeline.cursor.size, video.width, video.height), clickSize = Math.min(Math.round(timeline.cursor.size * 1.6), video.width, video.height);
  let initial = '[0:v:0]setpts=PTS-STARTPTS';
  if (zoom || arrow || click || shortcut) initial += `,fps=${video.fps}`;
  if (pointer || zoom) initial += ',sendcmd=f=events.txt';
  if (pointer) {
    if (!arrow) initial += `,drawbox@cursor=x=-10000:y=-10000:w=${cursorSize}:h=${cursorSize}:color=${color}:t=2`;
    if (!appearance) initial += `,drawbox@click=x=-10000:y=-10000:w=${clickSize}:h=${clickSize}:color=${color}:t=3`;
  }
  if (zoom) initial += `,crop@zoom=w=iw:h=ih:x=0:y=0:exact=1,scale=w=${video.width}:h=${video.height}:eval=frame`;
  if (arrow) {
    filters.push(`${initial}[cursorBase]`);
    const input = arrowInput;
    const path = recordingCursorPath(events, timeline.segments, timeline.cursor.smoothing ?? 0);
    const hotspot = recordingCursorHotspot(timeline.cursor.size, timeline.cursor.shape);
    let index = 0, lastPointer: Point | undefined;
    const coordinates = (time: number) => {
      while (index < events.length && events[index].at <= time) {
        const event = events[index++];
        if (event.type === 'pointer' || event.type === 'click') lastPointer = { x: event.x, y: event.y };
      }
      const point = path(time);
      const view = recordingZoomViewport(video, recordingZoomAt(track.zooms, Math.floor(time), lastPointer, track.paths));
      return point ? { x: Math.round((Math.min(video.width - 1, point.x * video.width) - view.x) / view.width * video.width) - hotspot.x,
        y: Math.round((Math.min(video.height - 1, point.y * video.height) - view.y) / view.height * video.height) - hotspot.y } : { x: -10000, y: -10000 };
    };
    const first = coordinates(0), lines: string[] = [];
    let previous = first;
    const frames = Math.ceil(Math.max(...timeline.segments.map(segment => segment.end)) * video.fps / 1000);
    for (let frame = 1; frame < frames; frame++) {
      const point = coordinates(frame * 1000 / video.fps);
      if (point.x !== previous.x || point.y !== previous.y) {
        // Apply after overlay consumes this frame, preparing the next one without framesync lookahead.
        lines.push(`${Math.floor((frame - 1) * 1000 / video.fps) / 1000} overlay@cursor x ${point.x}, overlay@cursor y ${point.y};`);
        previous = point;
      }
    }
    cursorCommands = lines.join('\n');
    initial = `[cursorBase][${input}:v:0]overlay@cursor=x=${first.x}:y=${first.y}:eval=frame:format=auto${cursorCommands ? ',sendcmd=f=cursor-events.txt' : ''}`;
  }
  if (click) {
    const input = arrowInput + (arrow ? 1 : 0);
    const size = click.diameter * 2 + 2, path = recordingClickPath(events, timeline.segments);
    const positions: string[] = [], phases: string[] = [];
    let index = 0, lastPointer: Point | undefined, previousPosition = '', previousPhase = -1;
    let first = { x: -10000, y: -10000 };
    const frames = Math.ceil(Math.max(...timeline.segments.map(segment => segment.end)) * video.fps / 1000);
    for (let frame = 0; frame < frames; frame++) {
      const time = frame * 1000 / video.fps;
      while (index < events.length && events[index].at <= time) {
        const event = events[index++];
        if (event.type === 'pointer' || event.type === 'click') lastPointer = { x: event.x, y: event.y };
      }
      const state = path(time), view = recordingZoomViewport(video, recordingZoomAt(track.zooms, Math.floor(time), lastPointer, track.paths));
      const point = state ? {
        x: Math.round((Math.min(video.width - 1, state.x * video.width) - view.x) / view.width * video.width) - size / 2,
        y: Math.round((Math.min(video.height - 1, state.y * video.height) - view.y) / view.height * video.height) - size / 2,
      } : { x: -10000, y: -10000 };
      const phase = state ? (click.animation === 'static' ? 1 : Math.floor(state.age * video.fps / 1000) + 1) : 0;
      if (!frame) first = point;
      const position = `${point.x},${point.y}`;
      if (frame && position !== previousPosition) positions.push(`${Math.floor((frame - 1) * 1000 / video.fps) / 1000} overlay@click x ${point.x}, overlay@click y ${point.y};`);
      if (phase !== previousPhase) phases.push(`${Math.floor(frame * 1000 / video.fps) / 1000} crop@clickPhase x ${phase * size};`);
      previousPosition = position; previousPhase = phase;
    }
    clickCommands = positions.join('\n'); clickPhaseCommands = phases.join('\n');
    filters.push(`${initial}[clickBase]`);
    filters.push(`[${input}:v:0]format=rgba,sendcmd=f=click-phases.txt,crop@clickPhase=w=${size}:h=${size}:x=0:y=0:exact=1[clickSprite]`);
    initial = `[clickBase][clickSprite]overlay@click=x=${first.x}:y=${first.y}:eval=frame:format=auto:shortest=1${clickCommands ? ',sendcmd=f=click-events.txt' : ''}`;
  }
  filters.push(`${initial}[screen]`);
  const composed = shortcut ? 'cameraComposed' : 'composed';
  if (raw && timeline.camera.visible) {
    const c = timeline.camera, width = Math.max(1, Math.round(c.width * video.width)), height = Math.max(1, Math.round(c.height * video.height));
    if (c.shape) {
      if (!assets.camera) throw new Error('缺少摄像头素材尺寸');
      const layout = recordingCameraLayout({ x: Math.round(c.x * video.width), y: Math.round(c.y * video.height), width, height }, assets.camera, c.shape);
      const box = layout.box, crop = layout.crop;
      filters.push(`[1:v:0]setpts=PTS-STARTPTS,crop=w=${crop.width}:h=${crop.height}:x=${crop.x}:y=${crop.y}:exact=1,scale=w=${box.width}:h=${box.height},setsar=1,format=rgba[cameraShape]`);
      if (c.shape !== 'rectangle') {
        filters.push(`[${extraInput + (shortcut ? 1 : 0)}:v:0]format=gray[cameraMask]`);
        filters.push('[cameraShape][cameraMask]alphamerge=shortest=1[face]');
      } else filters.push('[cameraShape]null[face]');
      filters.push(`[screen][face]overlay=x=${box.x}:y=${box.y}:format=auto:eof_action=pass:repeatlast=0[${composed}]`);
    } else {
    filters.push(`[1:v:0]setpts=PTS-STARTPTS,scale=w=${width}:h=${height}:force_original_aspect_ratio=decrease[face]`);
    filters.push(`[screen][face]overlay=x=${Math.round(c.x * video.width)}+(${width}-overlay_w)/2:y=${Math.round(c.y * video.height)}+(${height}-overlay_h)/2:eof_action=pass:repeatlast=0[${composed}]`);
    }
  } else filters.push(`[screen]null[${composed}]`);
  if (shortcut) {
    const atlas = assets.shortcut;
    if (!atlas) throw new Error('快捷键图集渲染器不可用');
    const path = recordingShortcutPath(events, timeline.segments), positions: string[] = [], phases: string[] = [];
    const frames = Math.ceil(Math.max(...timeline.segments.map(segment => segment.end)) * video.fps / 1000);
    let previousPosition = '', previousPhase = -1, first = { x: -10000, y: -10000 };
    for (let frame = 0; frame < frames; frame++) {
      const label = path(frame * 1000 / video.fps), index = label === null ? -1 : atlas.labels.indexOf(label);
      if (label !== null && index < 0) throw new Error('快捷键图集中缺少已保存的组合键');
      const point = index < 0 ? { x: -10000, y: -10000 } : atlas.boxes[index], phase = index + 1;
      if (!frame) first = point;
      const position = `${point.x},${point.y}`;
      if (frame && position !== previousPosition) positions.push(`${Math.floor((frame - 1) * 1000 / video.fps) / 1000} overlay@shortcut x ${point.x}, overlay@shortcut y ${point.y};`);
      if (phase !== previousPhase) phases.push(`${Math.floor(frame * 1000 / video.fps) / 1000} crop@shortcutPhase y ${phase * atlas.height};`);
      previousPosition = position; previousPhase = phase;
    }
    shortcutCommands = positions.join('\n'); shortcutPhaseCommands = phases.join('\n');
    filters.push(`[${extraInput}:v:0]format=rgba,sendcmd=f=shortcut-phases.txt,crop@shortcutPhase=w=${atlas.width}:h=${atlas.height}:x=0:y=0:exact=1[shortcutSprite]`);
    filters.push(`[cameraComposed][shortcutSprite]overlay@shortcut=x=${first.x}:y=${first.y}:eval=frame:format=auto:shortest=1${shortcutCommands ? ',sendcmd=f=shortcut-events.txt' : ''}[composed]`);
  }
  const geometry = recordingGeometryFilters(timeline.geometry);
  let shaped: string;
  if (timeline.crop) {
    const c = timeline.crop;
    filters.push(`[composed]crop=w=${c.width}:h=${c.height}:x=${c.x}:y=${c.y}:exact=1[cropped]`);
    shaped = 'cropped';
  } else shaped = 'composed';
  // Rotation and mirrors run after the crop so the crop rectangle keeps meaning in source pixels.
  if (geometry.length) { filters.push(`[${shaped}]${geometry.join(',')}[oriented]`); shaped = 'oriented'; }
  // Grading is one pass over the finished picture, before it is cut into segments and repeated.
  const grade = recordingAdjustFilters(timeline.adjust);
  if (grade.length) { filters.push(`[${shaped}]${grade.join(',')}[graded]`); shaped = 'graded'; }
  const playback = recordingPlaybackSegments(timeline), count = playback.length;
  filters.push(`[${shaped}]split=${count}${playback.map((_, i) => `[v${i}]`).join('')}`);
  const timing = audio ? `[0:a:0]${alignedAudio(channels.offset)}` : 'anullsrc=r=48000:cl=mono';
  filters.push(`${timing},asplit=${count}${playback.map((_, i) => `[a${i}]`).join('')}`);
  playback.forEach((segment, i) => {
    const frames = Math.max(1, Math.floor((segment.end - segment.start) * video.fps / 1000));
    const clipFade = segment.animation ? `,${recordingClipFadeFilters(segment.animation, segment.end - segment.start).replaceAll('fade=', `fade@clip${i}=`)}` : '';
    const relativeSpeed = recordingSegmentSpeed(timeline, segment) / recordingSpeed(timeline);
    const pace = relativeSpeed === 1 ? '' : `,setpts=PTS/${relativeSpeed}`;
    const tempo = relativeSpeed === 1 ? '' : `,${recordingTempoStages(relativeSpeed).map(stage => `atempo=${stage}`).join(',')},apad,atrim=end=${(segment.end - segment.start) / 1000 / relativeSpeed}`;
    filters.push(`[v${i}]trim=start=${segment.start / 1000}:end=${segment.end / 1000},setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=1,fps=${video.fps},trim=end_frame=${frames},setpts=PTS-STARTPTS${clipFade}${pace}[s${i}]`);
    filters.push(`[a${i}]atrim=start=${segment.start / 1000}:end=${segment.end / 1000},asetpts=PTS-STARTPTS${tempo}[t${i}]`);
  });
  // The internal timing track also preserves exact cut lengths for silent and single-frame segments.
  // Looping expands the branch list before concat so every cycle replays the overlays already burned in
  // on the source clock; output-clock stages downstream still see one joined stream.
  filters.push(`${playback.map((_, i) => `[s${i}][t${i}]`).join('')}concat=n=${count}:v=1:a=1[joined][joinedAudio]`);
  joined = 'joined';joinedAudioStream = 'joinedAudio';
  }
  // Picture effects run once on the joined post-crop picture, before reversal and pacing, so the
  // mask stays in picture coordinates and beauty never has to run per segment.
  if (pictureEdit) {
    let current = joined;
    if (beauty && beauty.opacity > 0) {
      filters.push(`[${current}]split=2[pictureBase][pictureSoft]`);
      filters.push(`[pictureSoft]gblur=sigma=${beauty.sigma}[pictureBlurred]`);
      filters.push(`[pictureBlurred]format=rgba,colorchannelmixer=aa=${beauty.opacity}[pictureSoftLayer]`);
      filters.push(`[pictureBase]format=rgba[pictureBaseRgba]`);
      filters.push(`[pictureBaseRgba][pictureSoftLayer]overlay=shortest=1[pictureSmoothed]`);
      current = 'pictureSmoothed';
    }
    if (beauty && beauty.gain > 1) {
      filters.push(`[${current}]format=gbrp,colorchannelmixer=rr=${beauty.gain}:gg=${beauty.gain}:bb=${beauty.gain},format=yuv420p[pictureWhitened]`);
      current = 'pictureWhitened';
    }
    if (keying) {
      filters.push(`[${current}]${keying}[pictureKeyed]`);
      current = 'pictureKeyed';
    }
    if (pictureEdit.mask) {
      // The mask carries the cut in its alpha; multiplying keeps the chroma-key alpha intact.
      filters.push(`[${pictureMaskInput}:v:0]format=gbrap[pictureMask]`);
      filters.push(`[${current}]format=gbrap[pictureMaskBase]`);
      filters.push(`[pictureMaskBase][pictureMask]blend=all_mode=multiply:shortest=1[pictureMasked]`);
      current = 'pictureMasked';
    }
    if (pictureEdit.transform) {
      const placement = recordingTransformPlacement(pictureEdit.transform, postSize), content = recordingTransformContentFilters(pictureEdit.transform, postSize);
      filters.push(`[${current}]split=2[pictureFrame][pictureContent]`);
      filters.push('[pictureFrame]format=rgba,colorchannelmixer=aa=0[pictureTransparent]');
      filters.push(`[pictureContent]${content.length ? content.join(',') : 'format=rgba'}[picturePlaced]`);
      filters.push(`[pictureTransparent][picturePlaced]overlay=x=(W-overlay_w)/2+${placement.offsetX}:y=(H-overlay_h)/2+${placement.offsetY}:eval=init:shortest=1[pictureFramed]`);
      current = 'pictureFramed';
    }
    joined = current;
  }
  // Reversal runs on the joined stream, so the overlays already burned in on the source clock turn
  // around with the picture instead of needing a second, mirrored set of command tracks.
  if (recordingReverse(timeline)) {
    filters.push(`[${joined}]reverse[reversed]`); joined = 'reversed';
    if (audio) { filters.push(`[${joinedAudioStream}]areverse[reversedAudio]`); joinedAudioStream = 'reversedAudio'; }
  }
  const seconds = timelineDuration(timeline) / 1000, edit = timeline.audio, music = edit?.music, voiceover = edit?.voiceover;
  const musicParts = recordingAudioParts(edit, 'music'), voiceoverParts = recordingAudioParts(edit, 'voiceover');
  const speed = recordingSpeed(timeline), paceVideo = speed === 1 ? joined : 'paced';
  const paceAudio = speed === 1 || !(audio || music || voiceover) ? joinedAudioStream : 'pacedAudio';
  if (speed !== 1) {
    filters.push(`[${joined}]setpts=PTS/${speed}[paced]`);
    if (audio || music || voiceover) filters.push(`[${joinedAudioStream}]${recordingTempoStages(speed).map(stage => `atempo=${stage}`).join(',')}[pacedAudio]`);
  }
  const fades = (value: { fadeIn: number; fadeOut: number }, length: number) =>
    `${value.fadeIn ? `,afade=t=in:st=0:d=${value.fadeIn / 1000}` : ''}${value.fadeOut ? `,afade=t=out:st=${(length - value.fadeOut) / 1000}:d=${value.fadeOut / 1000}` : ''}`;
  const stereo = (count: number) => `aresample=48000:out_chlayout=stereo${count === 1 ? `:rematrix_volume=${Math.SQRT2}` : ''}`;
  if (audio || music || voiceover) {
    const denoise = edit?.noiseReduction ? 'afftdn=nr=60:nf=-25,' : '';
    filters.push(`[${paceAudio}]${denoise}${edit || timeline.track?.muted ? `volume=${edit?.muted || timeline.track?.muted ? 0 : edit?.volume ?? 1}${edit ? fades(edit, seconds * 1000) : ''}` : 'anull'}${music || voiceover ? `,${stereo(channels.source)}` : ''}[originalAudio]`);
    const mix: string[] = [];
    if (musicParts.length) {
      if (musicParts.length > 1) filters.push(`[${audioBaseInput}:a:0]asplit=${musicParts.length}${musicParts.map((_, index) => `[musicIn${index}]`).join('')}`);
      musicParts.forEach((part, index) => {
        const length = Math.min(seconds * 1000 - part.start, part.duration);
        const inputLabel = musicParts.length === 1 ? `[${audioBaseInput}:a:0]` : `[musicIn${index}]`, outputLabel = musicParts.length === 1 ? 'music' : `music${index}`;
        filters.push(`${inputLabel}atrim=start=${part.offset / 1000}:end=${(part.offset + length) / 1000},asetpts=PTS-STARTPTS,${stereo(channels.music)},volume=${timeline.audioTrack?.muted ? 0 : part.volume}${fades(part, length)},adelay=${part.start}:all=1,apad${duckFilter(timeline)}[${outputLabel}]`);
        mix.push(outputLabel);
      });
    }
    if (voiceoverParts.length) {
      if (voiceoverParts.length > 1) filters.push(`[${voiceoverInput}:a:0]asplit=${voiceoverParts.length}${voiceoverParts.map((_, index) => `[voiceIn${index}]`).join('')}`);
      voiceoverParts.forEach((part, index) => {
        const length = Math.min(seconds * 1000 - part.start, part.duration);
        const inputLabel = voiceoverParts.length === 1 ? `[${voiceoverInput}:a:0]` : `[voiceIn${index}]`, outputLabel = voiceoverParts.length === 1 ? 'voiceover' : `voice${index}`;
        filters.push(`${inputLabel}atrim=start=${part.offset / 1000}:end=${(part.offset + length) / 1000},asetpts=PTS-STARTPTS,${stereo(channels.voiceover ?? 2)},volume=${timeline.audioTrack?.muted ? 0 : part.volume}${fades(part, length)},adelay=${part.start}:all=1,apad[${outputLabel}]`);
        mix.push(outputLabel);
      });
    }
    const sources = audio ? ['originalAudio', ...mix] : mix;
    if (!audio) filters.push('[originalAudio]anullsink');
    if (sources.length > 1) filters.push(`${sources.map(label => `[${label}]`).join('')}amix=inputs=${sources.length}:duration=first:normalize=0[audio]`);
    else filters.push(`[${sources[0] ?? 'originalAudio'}]anull[audio]`);
  } else if (!preJoined) filters.push('[joinedAudio]anullsink');
  // Captions join after pacing so they keep their timing through trim, repeat, speed and reversal,
  // and before framing so they scale with the picture they sit on.
  let picture = paceVideo;
  const animationCommands: RecordingAnimationCommand[] = [];
  texts.forEach((layer, index) => {
    let sprite: number | string = textBase + index;
    const atlas = recordingAnimationAtlasInfo(layer.animation), asset = assets.texts?.[index];
    if (atlas.frames > 1) {
      if (!asset || asset.frames !== atlas.frames || asset.holdFrame !== atlas.holdFrame) throw new Error('文字图层精灵图缺少匹配的动画帧图集');
      const phase = recordingAnimationPhasePlan(layer.animation, layer.start, layer.end, video.fps, asset.height, `crop@textPhase${index}`);
      const file = `text-animation-${index}.txt`, send = phase.commands ? `,sendcmd=f=${file}` : '';
      filters.push(`[${textBase + index}:v:0]format=rgba${send},crop@textPhase${index}=w=${asset.width}:h=${asset.height}:x=0:y=${phase.offset}:exact=1[textAtlas${index}]`);
      if (phase.commands) animationCommands.push({ file, text: phase.commands });
      sprite = `textAtlas${index}`;
    }
    const fade = recordingAnimationFadeStage(layer.animation, layer.start, layer.end);
    if (fade) { filters.push(`[${typeof sprite === 'number' ? `${sprite}:v:0` : sprite}]${fade}[textFade${index}]`);sprite = `textFade${index}`; }
    filters.push(recordingTextOverlayStage(layer, index, sprite, picture, Math.round(seconds * 1000)));
    picture = `text${index}`;
  });
  elements.forEach((layer, index) => {
    let sprite: number | string = elementBase + index;
    const atlas = recordingAnimationAtlasInfo(layer.animation), asset = assets.elements?.[index];
    if (atlas.frames > 1) {
      if (!asset || asset.frames !== atlas.frames || asset.holdFrame !== atlas.holdFrame) throw new Error('元素图层精灵图缺少匹配的动画帧图集');
      const phase = recordingAnimationPhasePlan(layer.animation, layer.start, layer.end, video.fps, asset.height, `crop@elementPhase${index}`);
      const file = `element-animation-${index}.txt`, send = phase.commands ? `,sendcmd=f=${file}` : '';
      filters.push(`[${elementBase + index}:v:0]format=rgba${send},crop@elementPhase${index}=w=${asset.width}:h=${asset.height}:x=0:y=${phase.offset}:exact=1[elementAtlas${index}]`);
      if (phase.commands) animationCommands.push({ file, text: phase.commands });
      sprite = `elementAtlas${index}`;
    }
    const fade = recordingAnimationFadeStage(layer.animation, layer.start, layer.end);
    if (fade) { filters.push(`[${typeof sprite === 'number' ? `${sprite}:v:0` : sprite}]${fade}[elementFade${index}]`);sprite = `elementFade${index}`; }
    filters.push(recordingElementOverlayStage(layer, index, sprite, picture, Math.round(seconds * 1000)));
    picture = `element${index}`;
  });
  if (overlaysComposited) videoOverlays.forEach((layer, index) => {    filters.push(recordingVideoOverlayStage(layer, index, video.width, video.height, `${videoOverlayInput + index}:v:0`, picture));
    picture = `videoOverlay${index}`;
  });
  const alignTail=music&&timeline.segments.length>1&&timeline.segments.some(s=>(s.end-s.start)*video.fps%1000);
  const finalPicture=alignTail?'pictureClock':'video';
  const output = motionBlur ? 'motionInput' : finalPicture;
  const trackHidden = timeline.track?.hidden === true;
  if (timeline.composition?.enabled) {
    const layout = recordingCompositionLayout(timeline.composition, postSize), box = layout.content, frame = timeline.composition.frame;
    const background = preJoined ? preJoined.inputs : raw && timeline.camera.visible ? 2 : 1;
    // Cover enlarges beyond the content box first, so the crop that follows is centred and exact.
    const framing = layout.cover ? `scale=w=${layout.cover.width}:h=${layout.cover.height},crop=w=${box.width}:h=${box.height}:x=${(layout.cover.width - box.width) / 2}:y=${(layout.cover.height - box.height) / 2}:exact=1`
      : `scale=w=${box.width}:h=${box.height}`;
    const blurred = frame.background === 'blurred';
    if (blurred) {
      // The picture fills the whole output, blurred and tinted, and the sharp copy sits inset on top:
      // background.png then holds only the drop shadow, so it has to go directly over the backdrop.
      const spec = blurEffectSpecs[frame.blur ?? 'soft'];
      const sigma = Math.max(1, Math.round(blurRadius(frame.blur ?? 'soft', layout.height) / 2));
      const brightness = `colorchannelmixer=rr=${1 + spec.brightness}:gg=${1 + spec.brightness}:bb=${1 + spec.brightness}`;
      filters.push(`[${picture}]fps=${video.fps},split=2[pictureSharp][pictureBackdrop]`);
      filters.push(`[pictureBackdrop]${framing},scale=w=${layout.width}:h=${layout.height}:force_original_aspect_ratio=increase,crop=w=${layout.width}:h=${layout.height}:exact=1,setsar=1,gblur=sigma=${sigma}`
        + `${spec.saturation === 1 ? '' : `,hue=s=${spec.saturation}`}${spec.brightness === 0 ? '' : `,${brightness}`}`
        + `,drawbox=x=0:y=0:w=iw:h=ih:color=${spec.tint}@${spec.tintOpacity}:t=fill,format=rgba${trackHidden ? ',colorchannelmixer=rr=0:gg=0:bb=0' : ''}[blurred]`);
      filters.push(`[blurred][${background}:v:0]overlay=x=0:y=0:shortest=1:format=auto[blurredShadow]`);
      filters.push(`[pictureSharp]${framing},setsar=1,format=rgba[foreground]`);
    } else filters.push(`[${picture}]fps=${video.fps},${framing},setsar=1,format=rgba[foreground]`);
    if (pictureEdit) {
      // Rounded corners and picture effects both own alpha, so multiply instead of replacing it.
      // The white RGB mask keeps the picture colours and its alpha is the rounded-corner coverage.
      filters.push(`[${background + 1}:v:0]format=rgba,colorchannelmixer=aa=0:ar=1,lut=c0=255:c1=255:c2=255,format=gbrap[contentMask]`);
      filters.push(`[foreground]format=gbrap[foregroundAlpha]`);
      filters.push(`[foregroundAlpha][contentMask]blend=all_mode=multiply:shortest=1,format=rgba${recordingOpacityStage(timeline.adjust)}[rounded]`);
    } else {
      filters.push(`[${background + 1}:v:0]format=gray[mask]`);
      // The mask supplies alpha, so opacity has to multiply it after the merge.
      filters.push(`[foreground][mask]alphamerge=shortest=1${recordingOpacityStage(timeline.adjust)}[rounded]`);
    }
    filters.push(`[${blurred ? 'blurredShadow' : `${background}:v:0`}][rounded]overlay=x=${box.x}:y=${box.y}:shortest=1,setsar=1${trackHidden ? ',colorchannelmixer=rr=0:gg=0:bb=0' : ''}[${output}]`);
  } else {
    const dim = recordingDimFilters(timeline.adjust);
    // Key, mask and transform leave transparent pixels; flatten them over black before yuv420p drops alpha.
    if (pictureEdit) {
      filters.push(`[${picture}]split=2[pictureBackdrop][pictureTop]`);
      filters.push('[pictureBackdrop]format=rgba,colorchannelmixer=rr=0:gg=0:bb=0:aa=1[pictureBlack]');
      filters.push('[pictureBlack][pictureTop]overlay=shortest=1[pictureFlat]');
      filters.push(`[pictureFlat]fps=${video.fps},pad=ceil(iw/2)*2:ceil(ih/2)*2${dim.length ? `,${dim.join(',')}` : ''}${trackHidden ? ',colorchannelmixer=rr=0:gg=0:bb=0' : ''}[${output}]`);
    } else {
      filters.push(`[${picture}]fps=${video.fps},pad=ceil(iw/2)*2:ceil(ih/2)*2${dim.length ? `,${dim.join(',')}` : ''}${trackHidden ? ',colorchannelmixer=rr=0:gg=0:bb=0' : ''}[${output}]`);
    }
  }
  if (motionBlur) filters.push(`[motionInput]fps=${video.fps},sendcmd=f=motion-events.txt,tmix@motion=frames=3:weights='${motionWeights}'${trackHidden ? ',colorchannelmixer=rr=0:gg=0:bb=0' : ''}[${finalPicture}]`);
  // Fractional beat cuts can leave the last picture one frame shorter than
  // the audio clock. Pad only at the end so intermediate cuts stay put.
  if(alignTail){
    const frames=Math.max(1,Math.round(seconds*video.fps));
    filters.push(`[pictureClock]tpad=stop_mode=clone:stop=1,trim=end_frame=${frames}[video]`);
  }
  return { graph: filters.join(';\n'), commands: pointer || zoom ? recordingCommands(video, events, timeline, !!cursorCapture) : joinedCommands, cursorCommands, clickCommands, clickPhaseCommands, shortcutCommands, shortcutPhaseCommands,
    ...(animationCommands.length ? { animationCommands } : {}), ...(overlaysComposited ? { videoOverlayInput } : {}),
    motionCommands: motionBlur ? recordingMotionCommands(timeline, video.fps, motionWeights) : '', seconds };
}
export interface RecordingCompoundGraphMember { offset?:number; durationMs: number; video: Video; audio: boolean; channels?: number }
/**
 * Builds the multi-input compound graph. Every member is normalized once, cut on the compound clock,
 * then joined in edit order with picture and audio paired.
 */
export function recordingCompoundGraph(video: Video, members: readonly RecordingCompoundGraphMember[], timeline: RecordingTimeline, audio: boolean, texts?: readonly RecordingTextSprite[], elements?: readonly RecordingTextSprite[], music=2, voiceover=2): RecordingRenderGraph {
  if (!members.length) throw new Error('复合录屏项目没有成员录屏');
  if (members.length > MAX_COMPOUND_MEMBERS) throw new Error(`复合录屏项目最多合并 ${MAX_COMPOUND_MEMBERS} 条录屏`);
  assertRecordingCompoundTimeline(timeline);
  assertRecordingCompoundBranches(members.map(member => member.durationMs), timeline, video.fps);
  // A one-member compound on the same canvas must reproduce the existing single-source graph exactly.
  if (members.length === 1 && members[0].video.width === video.width && members[0].video.height === video.height && members[0].video.fps === video.fps)
    return recordingRenderGraph(members[0].video, [], timeline, audio, { source: members[0].channels??2, music, voiceover,offset:members[0].offset }, undefined, { ...(texts ? { texts } : {}), ...(elements ? { elements } : {}) });
  audio=audio||!!timeline.audio?.music||!!timeline.audio?.voiceover;
  const cuts = recordingCompoundCuts(members.map(member => member.durationMs), timeline.segments), repeat = recordingRepeat(timeline);
  const pieceFrames = (piece: RecordingSegment) => Math.max(1, Math.round((piece.end - piece.start) * video.fps / 1000));
  const filters: string[] = [], cycles: { order:number; video: string; audio?: string }[][] = Array.from({ length: repeat }, () => []);
  const stereo = (count: number) => `aresample=48000:out_chlayout=stereo${count === 1 ? `:rematrix_volume=${Math.SQRT2}` : ''}`;
  cuts.forEach((pieces, index) => {
    if (!pieces.length) return;
    const member = members[index], name = `compound${index}`, count = repeat * pieces.length;
    // Level one normalizes to the compound canvas' size, frame grid and pixel format, so the outer
    // join never has to reconcile two different member formats.
    filters.push(`[${index}:v:0]setpts=PTS-STARTPTS,fps=${video.fps},scale=w=${video.width}:h=${video.height}:force_original_aspect_ratio=decrease,pad=w=${video.width}:h=${video.height}:x=(ow-iw)/2:y=(oh-ih)/2:color=black,setsar=1,format=yuv420p[${name}]`);
    const videoSources = Array.from({ length: repeat }, (_, cycle) => Array.from({ length: pieces.length }, (_, piece) => `${name}v${cycle}_${piece}`)).flat();
    if (count > 1) filters.push(`[${name}]split=${count}${videoSources.map(label => `[${label}]`).join('')}`);
    else videoSources[0] = name;
    const audioSources = Array.from({ length: repeat }, (_, cycle) => Array.from({ length: pieces.length }, (_, piece) => `${name}a${cycle}_${piece}`)).flat();
    if (audio && member.audio) {
      filters.push(`[${index}:a:0]${alignedAudio(member.offset)},${stereo(member.channels ?? 2)}[${name}base]`);
      if (count > 1) filters.push(`[${name}base]asplit=${count}${audioSources.map(label => `[${label}]`).join('')}`);
      else audioSources[0] = `${name}base`;
    }
    for (let cycle = 0; cycle < repeat; cycle++) {
      const begin=members.slice(0,index).reduce((sum,m)=>sum+m.durationMs,0);
      pieces.forEach((piece, pieceIndex) => {
        const offset = cycle * pieces.length + pieceIndex, pv = `${name}s${cycle}_${pieceIndex}`, pa = `${name}sa${cycle}_${pieceIndex}`;
        const frames = pieceFrames(piece), length = frames / video.fps;
        const clipFade = piece.animation ? `,${recordingClipFadeFilters(piece.animation, piece.end - piece.start).replaceAll('fade=', `fade@${pv}=`)}` : '';
        const relativeSpeed = recordingSegmentSpeed(timeline, piece) / recordingSpeed(timeline);
        const pace = relativeSpeed === 1 ? '' : `,setpts=PTS/${relativeSpeed}`;
        const tempo = relativeSpeed === 1 ? '' : `,${recordingTempoStages(relativeSpeed).map(stage => `atempo=${stage}`).join(',')},apad,atrim=end=${length / relativeSpeed}`;
        filters.push(`[${videoSources[offset]}]trim=start=${piece.start / 1000}:end=${piece.end / 1000},setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=1,fps=${video.fps},trim=end_frame=${frames},setpts=PTS-STARTPTS${clipFade}${pace}[${pv}]`);
        if (audio) {
          // Both pads end on the frame-rounded length, so the outer join keeps video and audio in lockstep.
          if (member.audio) filters.push(`[${audioSources[offset]}]atrim=start=${piece.start / 1000}:end=${(piece.start + length * 1000) / 1000},asetpts=PTS-STARTPTS,apad,atrim=end=${length},asetpts=PTS-STARTPTS${tempo}[${pa}]`);
          else filters.push(`anullsrc=r=48000:cl=stereo,atrim=end=${length},asetpts=PTS-STARTPTS${tempo}[${pa}]`);
        }
        const absolute=begin+piece.start;
        const order=timeline.segments.findIndex(s=>s.start<=absolute && s.end>absolute);
        cycles[cycle].push({order,video:pv,...(audio?{audio:pa}:{})});
      });
    }
  });
  // Stable sort keeps both halves of a boundary-spanning cut in member order.
  const streams = cycles.flatMap(cycle=>cycle.sort((a,b)=>a.order-b.order));
  if (!streams.length) throw new Error('合并录屏没有可渲染的片段');
  const entries = streams.flatMap(stream => audio ? [stream.video, stream.audio!] : [stream.video]);
  filters.push(`${entries.map(label => `[${label}]`).join('')}concat=n=${streams.length}:v=1:a=${audio ? 1 : 0}[compoundJoined]${audio ? '[compoundAudio]' : ''}`);
  const joinedFrames = cuts.reduce((sum, pieces) => sum + pieces.reduce((count, piece) => count + pieceFrames(piece) / recordingSegmentSpeed(timeline, piece), 0), 0) * repeat;
  const tail = recordingRenderGraph(video, [], timeline, audio, { source: 2, music, voiceover }, undefined, { ...(texts ? { texts } : {}), ...(elements ? { elements } : {}) }, { video: 'compoundJoined', ...(audio ? { audio: 'compoundAudio' } : {}), inputs: members.length });
  return { ...tail, seconds: joinedFrames / video.fps, graph: `${filters.join(';\n')};\n${tail.graph}` };
}
type DecorationFactory = (composition: RecordingComposition, video: Video, signal: AbortSignal) => Promise<{ background: Uint8Array; mask: Uint8Array }>;
type ShortcutFactory = (appearance: RecordingShortcutAppearance, video: Video, events: readonly RecordingProjectEvent[], signal: AbortSignal) => Promise<RecordingShortcutAtlas>;
type TextFactory = (layers: readonly RecordingTextLayer[], video: { width: number; height: number }, signal: AbortSignal) => Promise<RecordingTextSprite[]>;
type ElementFactory = (layers: readonly RecordingElementLayer[], video: { width: number; height: number }, signal: AbortSignal) => Promise<RecordingTextSprite[]>;
export class RecordingRenderer {
  private binary: string;
  private decorate?: DecorationFactory;
  private shortcuts?: ShortcutFactory;
  private texts?: TextFactory;
  private elements?: ElementFactory;
  private job?: { cancelled: boolean; controller: AbortController; terminate?: () => void };
  constructor(binary: string, decorate?: DecorationFactory, shortcuts?: ShortcutFactory, texts?: TextFactory, elements?: ElementFactory) { this.binary = binary;this.decorate = decorate;this.shortcuts = shortcuts;this.texts = texts;this.elements = elements; }
  cancel() { if (this.job) { this.job.cancelled = true;this.job.controller.abort();this.job.terminate?.(); } }
  async renderAudio(input: RecordingRenderInput, output: string, format: 'wav' | 'm4a' | 'mp3', progress: (fraction: number) => void): Promise<void> {
    if (this.job) throw new Error('已有时间线转换任务正在进行');
    if (format !== 'wav' && format !== 'm4a' && format !== 'mp3') throw new Error('音频导出格式无效');
    if (!input.source) throw new Error('音频导出缺少录屏素材');
    const graph = recordingAudioGraph(input), temp = join(dirname(output), `.easyshot-${randomUUID()}.${format}`);
    const job = { cancelled: false, controller: new AbortController(), terminate: undefined as (() => void) | undefined };this.job = job;
    const control = { cancelled: () => job.cancelled, terminate: (value: (() => void) | undefined) => { job.terminate = value; } };
    try {
      const args = ['-y', '-v', 'error', '-i', input.source];
      if (input.music) args.push('-i', input.music);
      if (input.voiceover) args.push('-i', input.voiceover);
      args.push('-filter_complex', graph.graph, '-map', '[out]', '-vn', '-c:a', format === 'wav' ? 'pcm_s16le' : format === 'mp3' ? 'libmp3lame' : 'aac');
      if (format === 'm4a') args.push('-b:a', '192k', '-f', 'ipod');
      else if (format === 'mp3') args.push('-b:a', '192k', '-f', 'mp3');
      else args.push('-f', 'wav');
      args.push('-t', String(graph.seconds), '-fs', String(MAX_RECORDING_BYTES), '-progress', 'pipe:1', '-nostats', temp);
      await runMediaProcess(this.binary, args, control, { seconds: graph.seconds, progress });
      if (job.cancelled) throw new Error('音频导出已取消');
      const file = await stat(temp);
      if (!file.size || file.size >= MAX_RECORDING_BYTES) throw new Error('音频输出为空或达到 1 GiB 上限');
      const probe = join(dirname(this.binary), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
      const checked = JSON.parse(await runMediaProcess(probe, ['-v', 'error', '-show_format', '-of', 'json', temp], control, { timeout: 15000 }));
      if (!Number.isFinite(Number(checked?.format?.duration)) || Math.abs(Number(checked.format.duration) - graph.seconds) > 0.12) throw new Error('音频输出时长校验失败，未替换目标文件');
      await rename(temp, output);progress(1);
    } finally {
      if (this.job === job) this.job = undefined;
      try { await unlink(temp); } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
    }
  }
  async render(input: RecordingRenderInput, output: string, format: 'mp4' | 'gif', progress: (fraction: number) => void): Promise<void> {
    if (this.job) throw new Error('已有时间线转换任务正在进行');
    if (format !== 'mp4' && format !== 'gif') throw new Error('时间线导出格式无效');
    const members = input.members;
    if ((members === undefined) === (input.source === undefined)) throw new Error('时间线渲染必须且只能选择一条素材源');
    if (members && !members.length) throw new Error('复合录屏项目没有成员录屏');
    if (members && members.length > MAX_COMPOUND_MEMBERS) throw new Error(`复合录屏项目最多合并 ${MAX_COMPOUND_MEMBERS} 条录屏`);
    const media = members ? members.map(member => member.source) : [input.source!];
    if ([...media, input.camera, input.music, input.voiceover].some(path => path && resolve(path) === resolve(output))) throw new Error('不能覆盖原始录制素材');
    const expected = timelineDuration(input.timeline) / 1000;
    if (expected <= 0 || (format === 'gif' && expected > 60)) throw new Error('时间线范围无效，GIF 最长 60 秒');
    const job = { cancelled: false, controller: new AbortController(), terminate: undefined as (() => void) | undefined };this.job = job;
    const control = { cancelled: () => job.cancelled, terminate: (value: (() => void) | undefined) => { job.terminate = value; } };
    const temp = join(dirname(output), `.easyshot-${randomUUID()}.${format}`);
    let scratch: string | undefined, sprites: RecordingTextSprite[] = [], elementSprites: RecordingTextSprite[] = [], animationCommandFiles: string[] = [];
    try {
      scratch = await mkdtemp(join(tmpdir(), 'easyshot-render-'));
      const probe = join(dirname(this.binary), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
      let offset=0;
      let audio: boolean, sourceAudio: { channels?: number } | undefined, compoundMembers: RecordingCompoundGraphMember[] | undefined;
      if (members) {
        compoundMembers = [];
        for (const [index, member] of members.entries()) {
          const info: unknown = JSON.parse(await runMediaProcess(probe, ['-v', 'error', '-show_streams', '-of', 'json', member.source], control, { timeout: 15000 }));
          const tracks = info && typeof info === 'object' && 'streams' in info && Array.isArray(info.streams) ? info.streams as { codec_type?: unknown; width?: unknown; height?: unknown; channels?: unknown; start_time?:unknown }[] : [];
          const track = tracks.find(stream => stream.codec_type === 'video');
          if (!track || track.width !== member.video.width || track.height !== member.video.height) throw new Error(`第 ${index + 1} 条成员素材尺寸与项目元数据不一致`);
          const trackAudio = tracks.find(stream => stream.codec_type === 'audio');
          compoundMembers.push({ durationMs: member.durationMs, video: member.video, audio: !!trackAudio, ...(trackAudio ? { channels: trackAudio.channels as number | undefined,offset:Number(trackAudio.start_time)-Number(track.start_time) } : {}) });
        }
        audio = compoundMembers.some(member => member.audio);
      } else {
        const data = await runMediaProcess(probe, ['-v', 'error', '-show_streams', '-of', 'json', input.source!], control, { timeout: 15000 });
        const info: unknown = JSON.parse(data);
        if (!info || typeof info !== 'object' || !('streams' in info) || !Array.isArray(info.streams)) throw new Error('无法读取录屏素材轨道');
        const sourceVideo = info.streams.find((s: { codec_type?: unknown }) => s.codec_type === 'video');
        if (!sourceVideo || sourceVideo.width !== input.video.width || sourceVideo.height !== input.video.height) throw new Error('原始素材尺寸与项目元数据不一致');
        sourceAudio = info.streams.find((s: { codec_type?: unknown }) => s.codec_type === 'audio');audio = !!sourceAudio;
        offset=Number((sourceAudio as {start_time?:unknown})?.start_time)-Number(sourceVideo.start_time);
      }
      let musicChannels = 2, voiceoverChannels = 2;
      if (format === 'mp4' && input.timeline.audio?.music) {
        if (!input.music) throw new Error('缺少已导入的本地配乐素材');
        const musicInfo = JSON.parse(await runMediaProcess(probe, ['-v', 'error', '-show_streams', '-of', 'json', input.music], control, { timeout: 15000 }));
        const track = musicInfo?.streams?.find((s: { codec_type?: unknown }) => s.codec_type === 'audio');
        if (track?.channels !== 1 && track?.channels !== 2) throw new Error('配乐须为单声道或双声道音轨');
        musicChannels = track.channels;
      }
      if (format === 'mp4' && input.timeline.audio?.voiceover) {
        if (!input.voiceover) throw new Error('缺少已生成的旁白素材');
        const voiceInfo = JSON.parse(await runMediaProcess(probe, ['-v', 'error', '-show_streams', '-of', 'json', input.voiceover], control, { timeout: 15000 }));
        const track = voiceInfo?.streams?.find((s: { codec_type?: unknown }) => s.codec_type === 'audio');
        if (track?.channels !== 1 && track?.channels !== 2) throw new Error('旁白须为单声道或双声道音轨');
        voiceoverChannels = track.channels;
      }
      const silentAudio = format === 'gif' && !!(input.timeline.audio?.music || input.timeline.audio?.voiceover);
      const renderTimeline = silentAudio ? { ...input.timeline, audio: { volume: 1, muted: false, fadeIn: 0, fadeOut: 0, ...input.timeline.audio, music: undefined, voiceover: undefined } } : input.timeline;
      const raw = !members && renderTimeline.source === 'screen', quality = recordingQualityPreset(renderTimeline.quality);
      let shortcut: RecordingShortcutAtlas | undefined, camera: { width: number; height: number } | undefined;
      if (raw && renderTimeline.shortcuts && renderTimeline.shortcutAppearance) {
        if (!this.shortcuts) throw new Error('快捷键图集渲染器不可用');
        const retained = input.events.filter(event => event.type === 'shortcut' && renderTimeline.segments.some(segment => event.at >= segment.start && event.at < segment.end));
        shortcut = await this.shortcuts(renderTimeline.shortcutAppearance, input.video, retained, job.controller.signal);
        if (job.cancelled) throw new Error('时间线渲染已取消');
        await writeFile(join(scratch, 'shortcut.png'), shortcut.png, { mode: 0o600 });
      }
      const cameraShape = renderTimeline.camera.shape;
      if (raw && renderTimeline.camera.visible && cameraShape) {
        if (!input.camera) throw new Error('缺少独立摄像头素材');
        const info = JSON.parse(await runMediaProcess(probe, ['-v', 'error', '-show_streams', '-of', 'json', input.camera], control, { timeout: 15000 }));
        const track = info?.streams?.find((stream: { codec_type?: unknown }) => stream.codec_type === 'video');
        if (!track || !Number.isInteger(track.width) || !Number.isInteger(track.height) || track.width < 1 || track.height < 1 || track.width > 8192 || track.height > 8192 || track.width * track.height > 16000000) throw new Error('摄像头素材尺寸无效');
        camera = { width: track.width, height: track.height };
        const c = renderTimeline.camera;
        const layout = recordingCameraLayout({ x: Math.round(c.x * input.video.width), y: Math.round(c.y * input.video.height), width: Math.max(1, Math.round(c.width * input.video.width)), height: Math.max(1, Math.round(c.height * input.video.height)) }, camera, cameraShape);
        if (cameraShape !== 'rectangle') await writeFile(join(scratch, 'camera-mask.png'), rgbaPng(layout.box.width, layout.box.height, recordingCameraMask(layout.box.width, layout.box.height, cameraShape)), { mode: 0o600 });
      }
      const layers = renderTimeline.texts === undefined ? [] : parseRecordingTextLayers(renderTimeline.texts, timelineDuration(renderTimeline));
      if (layers.length) {
        if (!this.texts) throw new Error('文字图层渲染器不可用');
        const basis = recordingPostSize(input.video, renderTimeline.crop, renderTimeline.geometry);
        const rendered = await this.texts(layers, basis, job.controller.signal);
        if (rendered.length !== layers.length) throw new Error('文字图层精灵图数量与时间线不一致');
        for (const [index, sprite] of rendered.entries()) {
          if (!sprite.png.length || sprite.width < 2 || sprite.height < 2 || sprite.width > 8192 || sprite.height > 8192) throw new Error('文字图层精灵图无效');
          sprites.push(sprite);
          await writeFile(join(scratch, `text-${index}.png`), Buffer.from(sprite.png), { mode: 0o600 });
        }
      }
      const elementLayers = renderTimeline.elements === undefined ? [] : parseRecordingElementLayers(renderTimeline.elements, timelineDuration(renderTimeline));
      if (elementLayers.length) {
        if (!this.elements) throw new Error('元素图层渲染器不可用');
        const basis = recordingPostSize(input.video, renderTimeline.crop, renderTimeline.geometry);
        const rendered = await this.elements(elementLayers, basis, job.controller.signal);
        if (rendered.length !== elementLayers.length) throw new Error('元素图层精灵图数量与时间线不一致');
        for (const [index, sprite] of rendered.entries()) {
          if (!sprite.png.length || sprite.width < 2 || sprite.height < 2 || sprite.width > 8192 || sprite.height > 8192) throw new Error('元素图层精灵图无效');
          elementSprites.push(sprite);
          await writeFile(join(scratch, `element-${index}.png`), Buffer.from(sprite.png), { mode: 0o600 });
        }
      }
      const expectedOverlays = input.timeline.videoOverlays?.length ?? 0;
      if (expectedOverlays && input.overlays?.length !== expectedOverlays) throw new Error('视频叠加素材数量与时间线不一致');
      const graph = compoundMembers
        ? recordingCompoundGraph(input.video, compoundMembers, renderTimeline, audio && format === 'mp4', sprites, elementSprites, musicChannels, voiceoverChannels)
        : recordingRenderGraph(input.video, input.events, renderTimeline, audio && format === 'mp4', { source: sourceAudio?.channels ?? 1, offset, music: musicChannels, voiceover: voiceoverChannels }, input.cursorCapture, { shortcut, camera, texts: sprites, elements: elementSprites });
      animationCommandFiles = (graph.animationCommands ?? []).map(command => command.file);
      const seconds = graph.seconds;
      const arrow = input.cursorCapture && renderTimeline.source === 'screen' && renderTimeline.cursor.visible;
      const click = renderTimeline.source === 'screen' && renderTimeline.cursor.clicks && renderTimeline.clickAppearance;
      if (click) await writeFile(join(scratch, 'click.png'), clickAtlas(click, input.video.fps), { mode: 0o600 });
      if (arrow) await writeFile(join(scratch, 'cursor.png'), cursorPng(renderTimeline.cursor.size, renderTimeline.cursor.color, renderTimeline.cursor.shape), { mode: 0o600 });
      if (input.timeline.composition?.enabled) {
        if (!this.decorate) throw new Error('视频构图背景渲染器不可用');
        const decoration = await this.decorate(input.timeline.composition, { ...input.video, ...recordingPostSize(input.video, input.timeline.crop, input.timeline.geometry) }, job.controller.signal);
        if (job.cancelled) throw new Error('时间线渲染已取消');
        await writeFile(join(scratch, 'background.png'), decoration.background, { mode: 0o600 });
        await writeFile(join(scratch, 'mask.png'), decoration.mask, { mode: 0o600 });
      }
      if (renderTimeline.picture?.mask) {
        const size = recordingPostSize(input.video, renderTimeline.crop, renderTimeline.geometry);
        await writeFile(join(scratch, 'picture-mask.png'), rgbaPng(size.width, size.height, recordingPictureMaskRgba(size.width, size.height, renderTimeline.picture.mask)), { mode: 0o600 });
      }
      if (graph.commands) await writeFile(join(scratch, 'events.txt'), graph.commands, { mode: 0o600 });
      if (graph.cursorCommands) await writeFile(join(scratch, 'cursor-events.txt'), graph.cursorCommands, { mode: 0o600 });
      if (graph.motionCommands) await writeFile(join(scratch, 'motion-events.txt'), graph.motionCommands, { mode: 0o600 });
      if (graph.clickCommands) await writeFile(join(scratch, 'click-events.txt'), graph.clickCommands, { mode: 0o600 });
      if (graph.clickPhaseCommands) await writeFile(join(scratch, 'click-phases.txt'), graph.clickPhaseCommands, { mode: 0o600 });
      if (graph.shortcutCommands) await writeFile(join(scratch, 'shortcut-events.txt'), graph.shortcutCommands, { mode: 0o600 });
      if (graph.shortcutPhaseCommands) await writeFile(join(scratch, 'shortcut-phases.txt'), graph.shortcutPhaseCommands, { mode: 0o600 });
      for (const command of graph.animationCommands ?? []) await writeFile(join(scratch, command.file), command.text, { mode: 0o600 });
      const filter = format === 'mp4' ? `${graph.graph};\n[video]null[out]`
        : `${graph.graph};\n[video]fps=${quality.gifFps},scale=w='min(${quality.gifWidth},iw)':h='min(${quality.gifWidth},ih)':force_original_aspect_ratio=decrease,split[g0][g1];[g0]palettegen=${quality.gifColors === 256 ? '' : `max_colors=${quality.gifColors}:`}stats_mode=diff[palette];[g1][palette]paletteuse=dither=sierra2_4a[out]`;
      await writeFile(join(scratch, 'graph.txt'), filter, { mode: 0o600 });
      const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe'];
      for (const path of media) args.push('-i', path);
      if (input.timeline.source === 'screen' && input.timeline.camera.visible) {
        if (!input.camera) throw new Error('缺少独立摄像头素材');
        args.push('-i', input.camera);
      }
      if (input.timeline.composition?.enabled) {
        for (const name of ['background.png', 'mask.png']) args.push('-loop', '1', '-framerate', String(input.video.fps), '-t', String(graph.seconds), '-i', join(scratch, name));
      }
      if (format === 'mp4' && input.timeline.audio?.music) {
        if (!input.music) throw new Error('缺少已导入的本地配乐素材');
        args.push('-i', input.music);
      }
      if (format === 'mp4' && input.timeline.audio?.voiceover) {
        if (!input.voiceover) throw new Error('缺少已生成的旁白素材');
        args.push('-i', input.voiceover);
      }
      if (arrow) args.push('-loop', '1', '-framerate', String(input.video.fps), '-t', String(Math.max(...input.timeline.segments.map(s => s.end)) / 1000), '-i', join(scratch, 'cursor.png'));
      if (click) args.push('-loop', '1', '-framerate', String(input.video.fps), '-t', String(Math.max(...input.timeline.segments.map(s => s.end)) / 1000), '-i', join(scratch, 'click.png'));
      if (shortcut) args.push('-loop', '1', '-framerate', String(input.video.fps), '-t', String(Math.max(...input.timeline.segments.map(s => s.end)) / 1000), '-i', join(scratch, 'shortcut.png'));
      if (camera && renderTimeline.camera.shape !== 'rectangle') args.push('-loop', '1', '-framerate', String(input.video.fps), '-t', String(Math.max(...input.timeline.segments.map(s => s.end)) / 1000), '-i', join(scratch, 'camera-mask.png'));
      // Sprites are read on the output clock, so each one lives exactly as long as the rendered picture.
      for (let index = 0; index < sprites.length; index++) args.push('-loop', '1', '-framerate', String(input.video.fps), '-t', String(graph.seconds), '-i', join(scratch, `text-${index}.png`));
      for (let index = 0; index < elementSprites.length; index++) args.push('-loop', '1', '-framerate', String(input.video.fps), '-t', String(graph.seconds), '-i', join(scratch, `element-${index}.png`));
      // A hidden video track reports no overlay input, so its files never reach FFmpeg at all.
      if (graph.videoOverlayInput !== undefined) for (const overlay of input.overlays ?? []) args.push('-stream_loop', '-1', '-t', String(graph.seconds), '-i', overlay.path);
      if (renderTimeline.picture?.mask) args.push('-loop', '1', '-framerate', String(input.video.fps), '-t', String(graph.seconds), '-i', join(scratch, 'picture-mask.png'));
      args.push('-filter_complex_script', join(scratch, 'graph.txt'), '-map', '[out]');
      if (format === 'mp4') {
        if (audio || input.timeline.audio?.music || input.timeline.audio?.voiceover) args.push('-map', '[audio]');
        args.push('-c:v', process.platform === 'win32' ? 'h264_mf' : 'h264_videotoolbox', '-b:v', quality.mp4Bitrate, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart');
      } else {
        args.push('-an', '-loop', '0');
      }
      args.push('-t', String(seconds), '-fs', String(MAX_RECORDING_BYTES), '-threads', '2', '-filter_complex_threads', '1', '-progress', 'pipe:1', '-nostats', temp);
      await runMediaProcess(this.binary, args, control, { cwd: scratch, seconds, progress });
      if (job.cancelled) throw new Error('视频转换已取消');
      const file = await stat(temp);
      if (!file.size || file.size >= MAX_RECORDING_BYTES) throw new Error('时间线输出为空或达到 1 GiB 上限，请减少保留片段');
      const check = JSON.parse(await runMediaProcess(probe, ['-v', 'error', '-show_format', '-of', 'json', temp], control, { timeout: 15000 }));
      if (!Number.isFinite(Number(check?.format?.duration)) || Math.abs(Number(check.format.duration) - seconds) > Math.max(0.12, 2 / input.video.fps)) throw new Error('时间线输出时长校验失败，未替换目标文件');
      await rename(temp, output);progress(1);
    } finally {
      if (this.job === job) this.job = undefined;
      try { await unlink(temp); } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
      if (scratch) {
        for (const file of ['events.txt', 'graph.txt', 'cursor-events.txt', 'motion-events.txt', 'click-events.txt', 'click-phases.txt', 'shortcut-events.txt', 'shortcut-phases.txt', 'shortcut.png', 'camera-mask.png', 'background.png', 'mask.png', 'picture-mask.png', 'cursor.png', 'click.png', ...sprites.map((_, index) => `text-${index}.png`), ...elementSprites.map((_, index) => `element-${index}.png`), ...animationCommandFiles]) {
          try { await unlink(join(scratch, file)); } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
        }
        await rmdir(scratch);
      }
    }
  }
}
