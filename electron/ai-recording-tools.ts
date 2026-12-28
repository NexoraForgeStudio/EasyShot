import { z } from 'zod/v4';
import type { SpeechWord, RecordingProject, RecordingTimeline } from '../src/shared/model.ts';
import { findQuote, speechCaptions } from '../src/shared/recording-speech.ts';
import { defaultRecordingTextLayer } from '../src/shared/recording-text.ts';
import { defaultRecordingComposition } from '../src/shared/recording-composition.ts';
import { smartMoves, suggestRecordingZooms } from '../src/shared/recording-zoom-suggestions.ts';
import { cutGaps } from '../src/shared/recording-silence.ts';
import { assertRecordingCompoundTimeline, assertRecordingReverseFits, defaultRecordingTimeline, parseRecordingTimeline, timelineDuration, moveRecordingSegment, removeRecordingSegment, setRecordingSpeedRange, splitRecordingSegment, trimRecordingSegmentLeft, trimRecordingSegmentRight } from '../src/shared/recording-timeline.ts';
import type { ArtifactStore } from './ai-artifacts.ts';
import type { McpToolDefinition } from './mcp.ts';

export type RecordingOperation =
  | { type: 'caption.add'; id: string; text: string; start: number; end: number }
  | { type: 'zoom.auto' | 'camera.smart' }
  | { type: 'ranges.remove'; ranges: { start: number; end: number }[] }
  | { type: 'music.duck'; ranges: { start: number; end: number }[] | null }
  | { type: 'segment.split'; index: number; at: number }
  | { type: 'segment.remove'; index: number }
  | { type: 'segment.move'; index: number; to: number }
  | { type: 'segment.trimLeft'; index: number; at: number }
  | { type: 'segment.trimRight'; index: number; at: number }
  | { type: 'segment.speed'; index: number; start: number; end: number; speed: number }
  | { type: 'output.set'; patch: Partial<Pick<RecordingTimeline, 'speed' | 'repeat' | 'reverse' | 'motionBlur' | 'quality' | 'geometry' | 'adjust' | 'picture'>> }
  | { type: 'camera.set'; patch: Partial<RecordingTimeline['camera']> }
  | { type: 'cursor.set'; patch: Partial<RecordingTimeline['cursor']> }
  | { type: 'track.set'; patch: Partial<NonNullable<RecordingTimeline['track']>> }
  | { type: 'timeline.patch'; patch: Partial<RecordingTimeline> };

export function applyRecordingOperations(timeline: RecordingTimeline, operations: RecordingOperation[], project?: RecordingProject): RecordingTimeline {
  if (!Array.isArray(operations) || !operations.length || operations.length > 2000) throw new Error('录屏编辑操作格式或数量无效');
  const next = structuredClone(timeline);
  for (const operation of operations) {
    if (next.track?.locked && (operation.type.startsWith('segment.') || operation.type === 'ranges.remove')) throw Error('视频轨已锁定');
    switch (operation.type) {
      case 'caption.add': {
        const { id, text, start, end } = operation;
        next.texts = [...next.texts ?? [], { ...defaultRecordingTextLayer(id, timelineDuration(next)), text, start, end }];
        break;
      }
      case 'camera.smart': {
        if (!project) throw Error('录屏项目不存在');
        const moves=smartMoves(next,project.events);
        next.composition ??= defaultRecordingComposition(project.video);
        next.composition.zooms.push(...moves);
        break;
      }
      case 'zoom.auto': {
        if (!project || next.source !== 'screen') throw Error('自动缩放需要可编辑屏幕');
        const composition = next.composition ?? defaultRecordingComposition(project.video);
        const additions = suggestRecordingZooms(next, project.durationMs, project.events, project.cursorCapture);
        if (additions.length) next.composition = { ...composition, zooms: [...composition.zooms, ...additions] };
        break;
      }
      case 'ranges.remove': {
        const ranges = [...operation.ranges].sort((a,b) => a.start - b.start);
        if (ranges.some((r,i) => r.end <= r.start || (i && ranges[i-1].end > r.start) || (project && r.end > project.durationMs))) throw Error('删除区间无效或重叠');
        next.segments = cutGaps(next.segments, ranges);
        break;
      }
      case 'music.duck':
        if (next.audioTrack?.locked) throw Error('音频轨已锁定');
        if (operation.ranges && !next.audio?.music) throw Error('请先导入配乐');
        if (operation.ranges) next.duckMusic = structuredClone(operation.ranges);
        else delete next.duckMusic;
        break;
      case 'segment.split': next.segments = splitRecordingSegment(next.segments, operation.index, operation.at); break;
      case 'segment.remove': next.segments = removeRecordingSegment(next.segments, operation.index); break;
      case 'segment.move': next.segments = moveRecordingSegment(next.segments, operation.index, operation.to); break;
      case 'segment.trimLeft': next.segments = trimRecordingSegmentLeft(next.segments, operation.index, operation.at); break;
      case 'segment.trimRight': next.segments = trimRecordingSegmentRight(next.segments, operation.index, operation.at); break;
      case 'segment.speed': next.segments = setRecordingSpeedRange(next, operation.index, operation.start, operation.end, operation.speed); break;
      case 'output.set': {
        if (Object.keys(operation.patch).some(key => !['speed', 'repeat', 'reverse', 'motionBlur', 'quality', 'geometry', 'adjust', 'picture'].includes(key))) throw new Error('输出设置包含未知字段');
        Object.assign(next, structuredClone(operation.patch)); break;
      }
      case 'camera.set': next.camera = { ...next.camera, ...structuredClone(operation.patch) }; break;
      case 'cursor.set': next.cursor = { ...next.cursor, ...structuredClone(operation.patch) }; break;
      case 'track.set': next.track = { locked: false, hidden: false, muted: false, ...next.track, ...structuredClone(operation.patch) }; break;
      case 'timeline.patch': Object.assign(next, structuredClone(operation.patch)); break;
      default: throw new Error(`未知录屏编辑操作：${(operation as { type: unknown }).type}`);
    }
  }
  return next;
}

export interface RecordingToolDependencies {
  transcribe: (id:string, signal:AbortSignal)=>Promise<SpeechWord[]>;
  analyze: (id: string, db: number, minimum: number, signal: AbortSignal) => Promise<{ silence: {start: number; end: number}[]; activity: {start: number; end: number}[] }>;
  list: () => Promise<unknown[]>;
  get: (id: string) => Promise<RecordingProject | null>;
  save: (id: string, timeline: RecordingTimeline, revision: number) => Promise<RecordingProject>;
  render: (id: string, timeline: RecordingTimeline, revision: number, format: string, signal: AbortSignal, progress: (fraction: number) => void) => Promise<{ bytes: Buffer; mimeType: string }>;
  importAsset: (id: string, kind: 'audio' | 'video', bytes: Buffer, name: string) => Promise<unknown>;
  importSource: (bytes: Buffer, name: string) => Promise<unknown>;
  control: (action: 'pause' | 'resume' | 'stop' | 'cancel') => Promise<unknown>;
  deleteProject: (id: string) => Promise<boolean>;
  merge: (ids: string[]) => Promise<unknown>;
}

const id = z.string().uuid();
const index = z.number().int().min(0).max(63);
const at = z.number().int().nonnegative().describe('Source time in milliseconds');
const range = z.strictObject({ start: at, end: at });
const patch = z.record(z.string(), z.unknown());
const operation = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('segment.split'), index, at }),
  z.strictObject({ type: z.literal('segment.remove'), index }),
  z.strictObject({ type: z.literal('segment.move'), index, to: index }),
  z.strictObject({ type: z.literal('segment.trimLeft'), index, at }),
  z.strictObject({ type: z.literal('segment.trimRight'), index, at }),
  z.strictObject({ type: z.literal('segment.speed'), index, start: at, end: at, speed: z.number().min(.25).max(4).describe('Step 0.05') }),
  z.strictObject({ type: z.literal('ranges.remove'), ranges: z.array(range).min(1).max(64).describe('Non-overlapping source intervals. Overlays stay on the output clock.') }),
  z.strictObject({ type: z.literal('music.duck'), ranges: z.array(range).max(4096).nullable().describe('Sorted source speech intervals. Use null to turn off.') }),
  z.strictObject({ type: z.literal('caption.add'), id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), text: z.string().min(1).max(200),
    start: z.number().int().nonnegative().describe('Output ms'), end: z.number().int().positive().describe('Output ms') }),
  z.strictObject({ type: z.literal('camera.smart') }).describe('After cuts, add gentle pushes or grouped click tracking without replacing existing zooms.'),
  z.strictObject({ type: z.literal('zoom.auto') }).describe('Append click-based zooms on editable screen recordings'),
  z.strictObject({ type: z.literal('output.set'), patch: patch.describe('speed, repeat, reverse, motionBlur, quality, geometry, adjust or picture') }),
  z.strictObject({ type: z.literal('camera.set'), patch: patch.describe('visible, x, y, width, height or shape') }),
  z.strictObject({ type: z.literal('cursor.set'), patch: patch.describe('visible, clicks, size, color, smoothing or shape') }),
  z.strictObject({ type: z.literal('track.set'), patch: z.strictObject({ locked: z.boolean().optional(), hidden: z.boolean().optional(), muted: z.boolean().optional(), coverAt: at.optional() }) }),
  z.strictObject({ type: z.literal('timeline.patch'), patch: patch.describe('Advanced: replace top-level timeline fields. Read the project first.') }),
]);
const editSchema = { id, revision: z.number().int().min(0), operations: z.array(operation).min(1).max(2000) };

export function createRecordingTools(dependencies: RecordingToolDependencies, artifacts: ArtifactStore): McpToolDefinition[] {
  // One undo per project, bounded across the lifetime of this local server.
  const history = new Map<string, { revision: number; timeline: RecordingTimeline }>();
  async function current(id: string, revision: number) {
    const project = await dependencies.get(id);
    if (!project) throw Error('录屏项目不存在');
    if (project.revision !== revision) throw Error(`录屏编辑版本冲突：当前版本 ${project.revision}`);
    return project;
  }
  async function plan(args: { id: string; revision: number; operations: RecordingOperation[] }) {
    const project = await current(args.id, args.revision);
    const before = defaultRecordingTimeline(project);
    const draft = applyRecordingOperations(before, args.operations, project);
    const timeline = parseRecordingTimeline(draft, project.durationMs, !!project.assets?.camera, project.events, project.cursorCapture);
    if (project.sources) assertRecordingCompoundTimeline(timeline);
    assertRecordingReverseFits(project.video, timeline);
    const describe = (value: RecordingTimeline) => ({ durationMs: timelineDuration(value), clips: value.segments.length,
      captions: value.texts?.length ?? 0, zooms: value.composition?.zooms.length ?? 0, ducking: !!value.duckMusic });
    return { before, timeline, summary: { before: describe(before), after: describe(timeline) } };
  }
  return [
    { name: 'easyshot.recording.list', description: 'List editable EasyShot recording projects.', inputSchema: {}, risk: 'low', handler: async () => ({ items: await dependencies.list() }) },
    { name: 'easyshot.recording.get', description: 'Open a recording project and its current timeline by ID.', inputSchema: { id }, risk: 'low', handler: async args => dependencies.get(args.id) },
    { name:'easyshot.recording.transcribe', description:'Plan captions, optional exact spoken cuts and smart camera moves locally. Review the returned timeline before saving its operations with recording.edit. No writes.', risk:'low',execution:'job',
      inputSchema:{id,revision:z.number().int().nonnegative(), removeQuotes:z.array(z.string().trim().min(1).max(200)).max(32).optional(), smartCamera:z.boolean().optional()},
      handler:async(args,context)=>{
        const project = await current(args.id,args.revision);
        const words = await dependencies.transcribe(args.id,context.signal);
        const timeline = defaultRecordingTimeline(project);
        const retained = words.filter(w=>timeline.segments.some(s=>(w.start+w.end)/2>=s.start && (w.start+w.end)/2<s.end));
        const ranges = (args.removeQuotes ?? []).map((quote:string)=>{
          const match = findQuote(retained,quote);
          if (!match) throw Error('未唯一匹配指定台词');
          return {start:match.start,end:match.end};
        });
        const operations:RecordingOperation[] = ranges.length ? [{type:'ranges.remove',ranges}] : [];
        if (args.smartCamera) operations.push({type:'camera.smart'});
        const cut = operations.length ? applyRecordingOperations(timeline,operations,project) : timeline;
        const texts = speechCaptions(cut,words,project.video.height);
        operations.push({type:'timeline.patch',patch:{texts}});
        const draft = await plan({id:args.id,revision:args.revision,operations});
        return {words,operations,timeline:draft.timeline,summary:draft.summary,revision:args.revision};
      } },
    { name: 'easyshot.recording.analyze', description: 'Analyze original audio locally. Returns silence candidates for ranges.remove and sound activity for music.duck in source ms. Review the plan before saving. No edits.', risk: 'low', execution: 'job',
      inputSchema: { id, revision: z.number().int().nonnegative(), thresholdDb: z.number().min(-60).max(-20).default(-40), minimumMs: z.number().int().min(400).max(3000).default(800) },
      handler: async (args, context) => {
        const project = await current(args.id, args.revision);
        const { silence, activity } = await dependencies.analyze(args.id, args.thresholdDb, args.minimumMs, context.signal);
        const segments = defaultRecordingTimeline(project).segments;
        const candidates = segments.flatMap(segment => silence.map(gap => ({
          start: Math.max(segment.start, gap.start), end: Math.min(segment.end, gap.end),
        })).filter(gap => gap.end - gap.start >= 100));
        return { id: args.id, revision: args.revision, silence: candidates, activity };
      } },
    { name: 'easyshot.recording.plan', description: 'Validate a batch without saving. Returns before/after counts and the draft timeline for recording.export. Zero-based indices, minimum clip 100 ms.', inputSchema: editSchema, risk: 'low', handler: async args => {
      const { timeline, summary } = await plan(args);
      return { id: args.id, revision: args.revision, summary, timeline };
    } },
    { name: 'easyshot.recording.edit', description: 'Save a batch atomically against a saved project revision. Check with recording.plan first. Indices are zero-based and follow earlier operations in the batch.', inputSchema: editSchema, risk: 'medium', handler: async args => {
      const { before, timeline, summary } = await plan(args);
      const saved = await dependencies.save(args.id, timeline, args.revision);
      history.delete(args.id);
      history.set(args.id, { revision: saved.revision, timeline: before });
      if (history.size > 8) history.delete(history.keys().next().value!);
      return { id: saved.id, revision: saved.revision, summary, timeline: saved.edit.timeline };
    } },
    { name: 'easyshot.recording.undo', description: 'Undo the latest MCP edit in this session if the saved revision still matches. Keeps the eight most recently edited projects.', inputSchema: { id, revision: z.number().int().nonnegative() }, risk: 'medium', handler: async args => {
      const project = await current(args.id, args.revision);
      const previous = history.get(args.id);
      if (!previous || previous.revision !== args.revision) throw Error('没有可撤销的录屏编辑');
      const restored = structuredClone(previous.timeline);
      // Project storage requires an explicit disabled composition after the first zoom.
      if (project.edit.timeline?.composition && !restored.composition) restored.composition = defaultRecordingComposition(project.video);
      const saved = await dependencies.save(args.id, restored, args.revision);
      history.delete(args.id);
      return { id: saved.id, revision: saved.revision, timeline: saved.edit.timeline };
    } },
    { name: 'easyshot.recording.export', description: 'Render a recording timeline to a managed MP4, GIF, WAV, M4A, or MP3 artifact.', inputSchema: {
      projectId: id, revision: z.number().int().min(0), timeline: z.record(z.string(), z.unknown()), format: z.enum(['mp4', 'gif', 'wav', 'm4a', 'mp3']).default('mp4'),
      name: z.string().min(1).max(120).optional(), idempotencyKey: z.string().min(1).max(120).optional(),
    }, risk: 'medium', execution: 'job', handler: async (args, context) => {
      context.progress(0.05, 'Preparing recording render');
      const rendered = await dependencies.render(args.projectId, args.timeline, args.revision, args.format, context.signal, value => context.progress(value, 'Rendering recording'));
      const artifact = await artifacts.put(args.name ?? `recording-export.${args.format}`, rendered.bytes, rendered.mimeType);
      return { artifact, format: args.format };
    } },
    { name: 'easyshot.recording.source.import', description: 'Import bounded WebM bytes as a new editable recording without a filesystem path.', inputSchema: { dataUrl: z.string().max(7 * 1024 * 1024), name: z.string().min(1).max(200) }, risk: 'medium', execution: 'job', handler: async args => {
      const match = /^data:video\/webm;base64,([A-Za-z0-9+/]+={0,2})$/.exec(args.dataUrl);
      if (!match) throw new Error('dataUrl 必须是 video/webm Base64 数据');
      const bytes = Buffer.from(match[1], 'base64');
      if (bytes.length < 4 || bytes.length > 5 * 1024 * 1024 || !bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) throw new Error('仅支持 4 字节至 5 MB 的 WebM 文件');
      return { recording: await dependencies.importSource(bytes, args.name) };
    } },
    { name: 'easyshot.recording.asset.import', description: 'Import a managed artifact as recording audio or a video overlay.', inputSchema: { projectId: id, kind: z.enum(['audio', 'video']), artifactId: id, name: z.string().min(1).max(200) }, risk: 'medium', execution: 'job', handler: async args => {
      const stored = await artifacts.read(args.artifactId);
      if (!stored) throw new Error('素材产物不存在');
      const expected = args.kind === 'audio' ? 'audio/' : 'video/';
      if (!stored.artifact.mimeType.startsWith(expected)) throw new Error('产物类型与录音素材类型不匹配');
      return { asset: await dependencies.importAsset(args.projectId, args.kind, stored.data, args.name) };
    } },
    { name: 'easyshot.recording.control', description: 'Pause, resume, stop, or cancel an active native recording.', inputSchema: { action: z.enum(['pause', 'resume', 'stop', 'cancel']) }, risk: 'high', handler: async args => dependencies.control(args.action) },
    { name: 'easyshot.recording.delete', description: 'Permanently delete an editable recording project.', inputSchema: { id, confirm: z.literal(true) }, risk: 'high', execution: 'job', handler: async args => {
      if (args.confirm !== true) throw new Error('Deletion requires confirm: true');
      return { deleted: await dependencies.deleteProject(args.id), id: args.id };
    } },
    { name: 'easyshot.recording.merge', description: 'Merge editable recordings into a compound project in the supplied order.', inputSchema: { ids: z.array(id).min(1).max(16) }, risk: 'medium', execution: 'job', handler: async args => dependencies.merge(args.ids) },
  ];
}
