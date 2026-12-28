import assert from 'node:assert/strict';
import test from 'node:test';
import { applyRecordingOperations, createRecordingTools } from '../electron/ai-recording-tools.ts';
import { defaultRecordingTimeline, parseRecordingTimeline } from '../src/shared/recording-timeline.ts';
import type { RecordingProject } from '../src/shared/model.ts';
import { ArtifactStore } from '../electron/ai-artifacts.ts';

const project = { durationMs: 10000, cursorCapture: undefined, video: { width: 100, height: 100, fps: 30 }, assets: undefined, events: [],
  edit: { trim: { start: 0, end: 10000 }, effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } } } as RecordingProject;

test('recording operations split trim move reorder remove and set speed without mutating input', () => {
  const original = defaultRecordingTimeline(project);
  const snapshot = structuredClone(original);
  let timeline = applyRecordingOperations(original, [{ type: 'segment.split', index: 0, at: 4000 }]);
  assert.deepEqual(timeline.segments, [{ start: 0, end: 4000 }, { start: 4000, end: 10000 }]);
  timeline = applyRecordingOperations(timeline, [{ type: 'segment.trimLeft', index: 1, at: 4500 }, { type: 'segment.trimRight', index: 0, at: 3500 }]);
  assert.deepEqual(timeline.segments, [{ start: 0, end: 3500 }, { start: 4500, end: 10000 }]);
  timeline = applyRecordingOperations(timeline, [{ type: 'segment.move', index: 1, to: 0 }]);
  assert.equal(timeline.segments[0].start, 4500);
  timeline = applyRecordingOperations(timeline, [{ type: 'segment.speed', index: 0, start: 4500, end: 10000, speed: 2 }, { type: 'segment.remove', index: 1 }]);
  assert.equal(timeline.segments[0].speed, 2);
  parseRecordingTimeline(timeline, 10000, false, []);
  assert.deepEqual(original, snapshot);
  assert.throws(() => applyRecordingOperations(original, [{ type: 'segment.split', index: 0, at: 10 }]), /100|毫秒/i);
  assert.throws(() => applyRecordingOperations(original, [{ type: 'unknown' } as any]), /operation|未知/i);
});

test('recording source import accepts bounded managed WebM bytes without caller paths', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-recording-source-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let received: Buffer | undefined;
  const tools = createRecordingTools({
    importSource: async bytes => { received = bytes; return { id: 'source', revision: 0 }; },
  } as any, new ArtifactStore(root));
  const call = (name: string, args: any) => (tools.find(tool => tool.name === name)!.handler as any)(args, { signal: new AbortController().signal, progress: () => {} });
  const bytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1]);
  assert.equal((await call('easyshot.recording.source.import', { dataUrl: `data:video/webm;base64,${bytes.toString('base64')}`, name: 'source.webm' })).recording.id, 'source');
  assert.deepEqual(received, bytes);
  await assert.rejects(call('easyshot.recording.source.import', { dataUrl: 'data:video/mp4;base64,AAAA', name: 'source.mp4' }), /WebM|类型/i);
  await assert.rejects(call('easyshot.recording.source.import', { path: '/tmp/source.webm' }), /dataUrl/i);
});

test('recording source import keeps Base64 requests below the HTTP body limit', async () => {
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  let imports = 0;
  const tools = createRecordingTools({
    importSource: async () => { imports += 1; return { id: 'source', revision: 0 }; },
  } as any, new ArtifactStore(join(tmpdir(), `easyshot-source-limit-${Date.now()}`)));
  const call = (bytes: Buffer) => (tools.find(tool => tool.name === 'easyshot.recording.source.import')!.handler as any)(
    { dataUrl: `data:video/webm;base64,${bytes.toString('base64')}`, name: 'source.webm' },
    { signal: new AbortController().signal, progress: () => {} },
  );
  const maximum = Buffer.alloc(5 * 1024 * 1024);
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).copy(maximum);
  assert.equal((await call(maximum)).recording.id, 'source');
  const oversized = Buffer.concat([maximum, Buffer.from([0])]);
  await assert.rejects(call(oversized), /5 MB|上限/i);
  assert.equal(imports, 1);
});

test('recording operations update output and track settings through the shared parser', () => {
  const timeline = applyRecordingOperations(defaultRecordingTimeline(project), [
    { type: 'output.set', patch: { speed: 1.5, repeat: 2, reverse: true, motionBlur: 20 } },
    { type: 'camera.set', patch: { x: 0.1 } },
    { type: 'track.set', patch: { hidden: true } },
    { type: 'timeline.patch', patch: { quality: 'high' } },
  ]);
  assert.equal(timeline.speed, 1.5);
  assert.equal(timeline.repeat, 2);
  assert.equal(timeline.reverse, true);
  assert.equal(timeline.camera.x, 0.1);
  assert.equal(timeline.track?.hidden, true);
  assert.equal(timeline.quality, 'high');
});

test('recording MCP tools edit with revisions render artifacts and import managed audio', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { ArtifactStore } = await import('../electron/ai-artifacts.ts');
  const root = await mkdtemp(join(tmpdir(), 'easyshot-recording-tools-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const artifacts = new ArtifactStore(join(root, 'artifacts'));
  const source = await artifacts.put('voice.mp3', Buffer.from('audio'), 'audio/mpeg');
  let revision = 1, rendered = false, imported = false;
  const timeline = defaultRecordingTimeline(project);
  const dependencies = {
    list: async () => [{ id: '00000000-0000-4000-8000-000000000001', name: 'Recording', revision }],
    get: async () => ({ ...project, id: '00000000-0000-4000-8000-000000000001', format: 'easyshot-recording', version: 38, createdAt: new Date().toISOString(), revision, edit: { ...project.edit, timeline } }),
    save: async (id: string, next: any, expected: number) => { if (expected !== revision) throw new Error('revision conflict'); revision++; return { ...project, id, revision, edit: { ...project.edit, timeline: next } }; },
    render: async () => { rendered = true; return { bytes: Buffer.from('mp4'), mimeType: 'video/mp4' }; },
    importAsset: async (_id: string, kind: string) => { imported = kind === 'audio'; return { name: 'voice.mp3' }; },
    control: async () => ({ paused: true }),
    deleteProject: async () => true,
    merge: async () => ({ id: 'merged' }),
  };
  const tools = createRecordingTools(dependencies as any, artifacts);
  const call = (name: string, args: any = {}) => (tools.find(tool => tool.name === name)!.handler as any)(args, { signal: new AbortController().signal, progress: () => {} });
  assert.equal((await call('easyshot.recording.list')).items.length, 1);
  const edited = await call('easyshot.recording.edit', { id: '00000000-0000-4000-8000-000000000001', revision: 1, operations: [{ type: 'segment.split', index: 0, at: 5000 }] });
  assert.equal(edited.revision, 2);
  await assert.rejects(call('easyshot.recording.edit', { id: '00000000-0000-4000-8000-000000000001', revision: 1, operations: [{ type: 'output.set', patch: { speed: 2 } }] }), /revision|版本/i);
  const queued: any = await call('easyshot.recording.export', { projectId: '00000000-0000-4000-8000-000000000001', revision: 2, timeline, format: 'mp4' });
  assert.equal(queued.artifact.mimeType, 'video/mp4');
  assert.equal(rendered, true);
  await call('easyshot.recording.asset.import', { projectId: '00000000-0000-4000-8000-000000000001', kind: 'audio', artifactId: source.id, name: 'voice.mp3' });
  assert.equal(imported, true);
  await assert.rejects(call('easyshot.recording.delete', { id: '00000000-0000-4000-8000-000000000001', confirm: false }), /confirm/i);
});

test('AI planning respects independent cursors, validates complete batches and never writes a draft', async () => {
  const value = { ...project, id: 'demo', revision: 3, cursorCapture: 'independent' as const,
    events: [{ type: 'click' as const, at: 1200, x: .5, y: .5 }] };
  let writes = 0;
  const tools = createRecordingTools({ get: async () => value, save: async () => { writes++; } } as any, {} as ArtifactStore);
  const call = async (action: string, operations: unknown[]) => tools.find(tool => tool.name === 'easyshot.recording.' + action)!.handler(
    { id: value.id, revision: 3, operations }, {} as any) as any;
  const planned = await call('plan', [{ type: 'zoom.auto' }]);
  assert.equal(planned.summary.after.zooms, 1);
  assert.equal(planned.timeline.cursor.smoothing, 120);
  await assert.rejects(call('edit', [{ type: 'segment.split', index: 0, at: 500 }, { type: 'caption.add', id: 'invalid', start: 0, end: 15000, text: 'Outside' }]));
  await assert.rejects(call('edit', [{ type: 'track.set', patch: { locked: true } }, { type: 'segment.split', index: 0, at: 500 }]), /锁定/);
  assert.equal(writes, 0);
});

test('MCP speech plan returns replayable camera and caption operations without saving',async()=>{
  const base={...project,id:'demo',revision:1};
  const words=[{start:0,end:1000,text:'Start.'},{start:1000,end:2000,text:'Remove.'},{start:2000,end:4000,text:'End.'}];
  const tools=createRecordingTools({get:async()=>base,transcribe:async()=>words} as any,{} as ArtifactStore);
  const run=async (removeQuotes:string[])=>tools.find(t=>t.name==='easyshot.recording.transcribe')!.handler(
    {id:'demo',revision:1,removeQuotes,smartCamera:true},{signal:new AbortController().signal} as any) as any;
  const result=await run(['remove']);
  assert.equal(result.summary.after.durationMs,9000);
  assert.equal(result.summary.after.zooms,2);
  assert.equal(result.timeline.texts[1].start,1000);
  assert.deepEqual(applyRecordingOperations(defaultRecordingTimeline(base),result.operations,base),result.timeline);
  await assert.rejects(run(['missing']),/未唯一匹配/);
});
