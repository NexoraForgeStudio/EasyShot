import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { defaultFrame } from '../src/shared/frame.ts';

const api = async () => import('../src/shared/recording-composition.ts');
const frame = { ...defaultFrame, background: 'solid' as const, padding: 20, color: '#163c54' };
const flat = { ...defaultFrame, background: 'solid' as const, padding: 0, color: '#163c54' };
const zoom = { start: 200, end: 1800, scale: 2, transition: 400, x: 0.5, y: 0.5, follow: false };
const composition = { enabled: true, aspect: '1:1' as const, width: 320, frame, zooms: [zoom] };
const events = [{ at: 100, type: 'pointer' as const, x: 0.9, y: 0.1 }];
const video = { width: 320, height: 180, fps: 30 } as const;
const ratios = ['native', '4:3', '3:4', '16:9', '1:1', '9:16'] as const;

test('the preset list is the documented ratio set plus an exact custom size and nothing else reaches the parser', async () => {
  const { parseRecordingComposition, RECORDING_ASPECTS } = await api();
  assert.deepEqual([...RECORDING_ASPECTS], ['native', '4:3', '3:4', '16:9', '1:1', '9:16', 'custom']);
  for (const aspect of ratios) {
    assert.equal(parseRecordingComposition({ ...composition, aspect }, 2500, events).aspect, aspect);
    assert.equal(parseRecordingComposition({ ...composition, aspect }, 2500, events).height, undefined);
  }
  assert.deepEqual(parseRecordingComposition({ ...composition, aspect: 'custom', height: 300 }, 2500, events).height, 300);
  // A missing height key is what a JSON round-trip of height: undefined looks like, so ratios stay valid.
  assert.equal(parseRecordingComposition({ ...composition, aspect: '16:9', height: undefined }, 2500, events).aspect, '16:9');
  for (const value of [{ aspect: '2:1' }, { aspect: 'custom' }, { aspect: 'custom', height: 301 }, { aspect: 'custom', height: 30 },
    { aspect: 'custom', height: 8193 }, { aspect: 'custom', height: Number.NaN }, { aspect: 'custom', height: 300.5 },
    { aspect: 'custom', height: '300' }, { aspect: '16:9', height: 300 }, { aspect: 'native', height: 360 },
    { aspect: 'CUSTOM', height: 300 }, { aspect: 'custom' as const, height: 300, frames: [] }]) {
    assert.throws(() => parseRecordingComposition({ ...composition, ...value }, 2500, events), /模式|高度|比例|范围|字段/, `${JSON.stringify(value)}`);
  }
});

test('each ratio derives an even height from the width while custom uses the entered height verbatim', async () => {
  const { recordingCompositionLayout } = await api();
  const height = (value: Record<string, unknown>) => recordingCompositionLayout({ ...composition, frame: flat, width: 640, ...value } as never, video).height;
  assert.equal(height({ aspect: 'native' }), 360);
  assert.equal(height({ aspect: '4:3' }), 480);
  assert.equal(height({ aspect: '3:4' }), 854);
  assert.equal(height({ aspect: '16:9' }), 360);
  assert.equal(height({ aspect: '1:1' }), 640);
  assert.equal(height({ aspect: '9:16' }), 1138);
  assert.equal(height({ aspect: 'custom', height: 300 }), 300);
  assert.equal(height({ aspect: 'custom', height: 302 }), 302);
  // Custom ignores the source aspect entirely: the same entered pair yields the same frame for any source.
  assert.deepEqual(Object.keys(recordingCompositionLayout({ ...composition, frame: flat, aspect: 'custom' as never, width: 480, height: 300 }, video))
    .filter(key => key !== 'content' && key !== 'radius'), ['width', 'height']);
});

test('custom sizes keep the shared even-pixel, edge and megapixel bounds and refuse them on both sides', async () => {
  const { recordingCompositionLayout, parseRecordingComposition } = await api();
  const layout = (width: number, height: number) => recordingCompositionLayout(
    { ...composition, frame: flat, aspect: 'custom' as never, width, height }, { width: 320, height: 180 });
  assert.deepEqual([layout(4000, 4000).width, layout(4000, 4000).height], [4000, 4000], 'exactly 16 megapixels is allowed');
  assert.throws(() => layout(8192, 8192), /1600|像素/);
  assert.throws(() => layout(640, 301), /偶数|尺寸|像素/);
  assert.throws(() => layout(639, 300), /偶数|宽度|像素/);
  assert.throws(() => layout(640, 20), /范围/, 'the shared 32 px floor still applies');
  assert.throws(() => recordingCompositionLayout({ ...composition, aspect: 'custom' as never, width: 640, height: 40 }, video), /留白|内容/, 'padding must never eat the frame');
  assert.doesNotThrow(() => recordingCompositionLayout({ ...composition, aspect: 'custom' as never, width: 640, height: 42 }, video));
  assert.doesNotThrow(() => parseRecordingComposition({ ...composition, aspect: 'custom', height: 8192 }, 2500, events));
  assert.throws(() => parseRecordingComposition({ ...composition, aspect: 'custom', height: 32768 }, 2500, events), /范围/);
});

test('no preset or custom size stretches or clips: the content box stays proportional inside the frame', async () => {
  const { recordingCompositionLayout } = await api();
  for (const aspect of [...ratios, 'custom'] as const) {
    const layout = recordingCompositionLayout({ ...composition, frame: flat, width: 640, ...(aspect === 'custom' ? { height: 500 } : {}), aspect: aspect as never }, video);
    const box = layout.content;
    assert.equal(box.width % 2, 0, `${aspect} content width`);
    assert.equal(box.height % 2, 0, `${aspect} content height`);
    assert.ok(box.width <= layout.width && box.height <= layout.height, `${aspect} must fit`);
    assert.ok(Math.abs(box.width / box.height - video.width / video.height) < 0.02, `${aspect} keeps the source proportion: ${box.width}×${box.height}`);
    assert.deepEqual([box.x * 2 + box.width, box.y * 2 + box.height], [layout.width, layout.height], `${aspect} stays centred`);
  }
});

test('the graph scales the foreground to the hand-computed custom content box and a converging ratio preset', async () => {
  const path = new URL('../electron/recording-render.ts', import.meta.url);
  assert.ok(existsSync(path), 'composition renderer is missing');
  const { recordingRenderGraph } = await import(path.href);
  const segments = [{ start: 0, end: 600 }, { start: 1600, end: 2200 }];
  const timeline = { source: 'master' as const, segments,
    camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
    cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' },
    composition: { ...composition, frame: flat, aspect: 'custom' as never, width: 480, height: 360 } };
  // 320x180 contain-fit into 480x360 with no padding: scale 1.5 gives 480x270 centred at y 45.
  const custom = recordingRenderGraph(video, [], timeline, false);
  assert.ok(custom.graph.includes('scale=w=480:h=270,setsar=1,format=rgba[foreground]'), custom.graph);
  assert.ok(custom.graph.includes('overlay=x=0:y=45:shortest=1'));
  // 4:3 at the same width computes the identical frame, so both paths must agree byte-for-byte.
  const preset = recordingRenderGraph(video, [], { ...timeline, composition: { ...timeline.composition, aspect: '4:3' as never } }, false);
  assert.equal(preset.graph, custom.graph);
});

test('a widened preset or an explicit custom height requires project v14 and outranks the orientation version', async () => {
  const { parseRecordingTimeline } = await import('../src/shared/recording-timeline.ts');
  const { parseRecordingProject, recordingProjectVersion } = await import('../src/shared/recording-project.ts');
  const asset = { bytes: 4, sha256: '0'.repeat(64) };
  const effects = { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false };
  const base = { format: 'easyshot-recording', version: 1, id: '00000000-0000-4000-8000-000000000000', revision: 0,
    createdAt: '2026-10-21T00:00:00.000Z', durationMs: 2600, video: { width: 320, height: 180, fps: 30 },
    assets: { master: asset, screen: asset }, events: [], edit: { trim: { start: 0, end: 2600 }, effects } };
  const timeline = { source: 'master' as const, segments: [{ start: 0, end: 2600 }],
    camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
    cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' } };
  for (const aspect of ['4:3', '3:4', 'custom']) {
    const edit = { ...base.edit, timeline: parseRecordingTimeline(
      { ...timeline, composition: { ...composition, frame: flat, width: 480, ...(aspect === 'custom' ? { height: 360 } : {}), aspect } }, 2600, false, []) };
    assert.equal(recordingProjectVersion(edit), 14, `${aspect} must demand v14`);
    const saved = parseRecordingProject({ ...base, version: 14, edit });
    assert.deepEqual([saved.edit.timeline?.composition?.aspect, saved.edit.timeline?.composition?.height],
      [aspect, aspect === 'custom' ? 360 : undefined]);
    assert.throws(() => parseRecordingProject({ ...base, version: 13, edit }), /版本/, `${aspect} must not claim v13`);
  }
  // The pre-v14 ratio set keeps its own version, so old projects are never rewritten upward.
  const legacy = { ...base.edit, timeline: parseRecordingTimeline(
    { ...timeline, composition: { ...composition, frame: flat, width: 480, aspect: '16:9' } }, 2600, false, []) };
  assert.equal(recordingProjectVersion(legacy), 3);
  assert.equal(parseRecordingProject({ ...base, version: 3, edit: legacy }).version, 3);
  // Orientation plus a custom size still lands on the higher version.
  const both = { ...base.edit, timeline: parseRecordingTimeline({
    ...timeline, geometry: { rotation: 90, flipHorizontal: false, flipVertical: false },
    composition: { ...composition, frame: flat, width: 480, height: 360, aspect: 'custom' } }, 2600, false, []) };
  assert.equal(recordingProjectVersion(both), 14);
  assert.equal(parseRecordingProject({ ...base, version: 14, edit: both }).edit.timeline?.geometry?.rotation, 90);
});
