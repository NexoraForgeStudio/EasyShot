import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { defaultFrame } from '../src/shared/frame.ts';

const api = async () => import('../src/shared/recording-composition.ts');
const flat = { ...defaultFrame, background: 'solid' as const, padding: 0, color: '#163c54' };
const padded = { ...defaultFrame, background: 'solid' as const, padding: 20, color: '#163c54' };
const composition = { enabled: true, aspect: '1:1' as const, width: 320, frame: flat, zooms: [] };
const video = { width: 320, height: 180, fps: 30 } as const;
const timeline = { source: 'master' as const, segments: [{ start: 0, end: 2600 }],
  camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
  cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' } };

test('the framing mode is a closed pair, keeps its default unwritten and refuses anything else', async () => {
  const { parseRecordingComposition, RECORDING_FITS } = await api();
  assert.deepEqual([...RECORDING_FITS], ['contain', 'cover']);
  assert.equal(parseRecordingComposition(composition, 2600, []).fit, undefined);
  assert.equal(parseRecordingComposition({ ...composition, fit: 'contain' }, 2600, []).fit, 'contain');
  assert.equal(parseRecordingComposition({ ...composition, fit: 'cover' }, 2600, []).fit, 'cover');
  // An omitted key is what every pre-framing project looks like, so it must never gain a fit.
  assert.deepEqual(Object.keys(parseRecordingComposition(composition, 2600, [])).filter(key => key === 'fit'), []);
  for (const value of [{ fit: 'fill' }, { fit: 'FIT' }, { fit: true }, { fit: 0 }, { fit: null }, { fits: 'cover' }]) {
    assert.throws(() => parseRecordingComposition({ ...composition, ...value }, 2600, []), /填充|适应|字段/, JSON.stringify(value));
  }
});

test('cover enlarges to the content box and reports the overflow it crops, while contain keeps its exact numbers', async () => {
  const { recordingCompositionLayout } = await api();
  const contain = recordingCompositionLayout({ ...composition, fit: 'contain' }, video);
  assert.deepEqual(contain, { width: 320, height: 320, content: { x: 0, y: 70, width: 320, height: 180 }, radius: 0 });
  assert.equal(contain.cover, undefined);
  // 1:1 at 320 px from a 16:9 source: the height binds, so 180 × 16/9 = 320 wide becomes 568 after rounding.
  const cover = recordingCompositionLayout({ ...composition, fit: 'cover' }, video);
  assert.deepEqual(cover.content, { x: 0, y: 0, width: 320, height: 320 });
  assert.deepEqual(cover.cover, { width: 568, height: 320 });
  // The default project never asks for a mode and must keep the contain numbers byte-for-byte.
  assert.deepEqual(recordingCompositionLayout(composition, video), contain);
  assert.deepEqual(Object.keys(cover).sort(), ['content', 'cover', 'height', 'radius', 'width']);
});

test('cover keeps even crop offsets, respects padding as background and stays centred for every ratio', async () => {
  const { recordingCompositionLayout } = await api();
  for (const [aspect, width, height] of [['1:1', 320, 320], ['9:16', 320, 568], ['4:3', 640, 480], ['custom', 480, 360]] as const) {
    for (const frame of [flat, padded]) {
      const layout = recordingCompositionLayout({ ...composition, frame, fit: 'cover' as const, aspect: aspect as never, width, ...(aspect === 'custom' ? { height } : {}) }, video);
      const box = layout.content, cover = layout.cover!;
      assert.deepEqual([box.x, box.y, box.width, box.height], [frame.padding, frame.padding, width - frame.padding * 2, height - frame.padding * 2], `${aspect} fills the padded content box`);
      assert.ok(cover.width >= box.width && cover.height >= box.height, `${aspect} must overflow in both axes`);
      assert.equal((cover.width - box.width) % 2, 0, `${aspect} crop x`);
      assert.equal((cover.height - box.height) % 2, 0, `${aspect} crop y`);
      assert.ok(Math.abs(cover.width / cover.height - video.width / video.height) < 0.02, `${aspect} keeps the source proportion: ${cover.width}×${cover.height}`);
      assert.equal(cover.width % 2, 0);assert.equal(cover.height % 2, 0);
      assert.ok(cover.width * cover.height <= 16_000_000, `${aspect} overflow budget`);
    }
  }
});

test('cover refuses an overflow past the shared edge and megapixel bounds and tells the user to lower or fit', async () => {
  const { recordingCompositionLayout } = await api();
  // 1:1 at 4000 px from 16:9 needs 7112 × 4000, which is 28 megapixels of enlarged picture.
  assert.throws(() => recordingCompositionLayout({ ...composition, width: 4000, fit: 'cover' }, video), /1600|8192|适应/);
  assert.throws(() => recordingCompositionLayout({ ...composition, width: 8192, fit: 'cover' }, video), /1600|8192|适应/);
  assert.doesNotThrow(() => recordingCompositionLayout({ ...composition, width: 1024, fit: 'cover' }, video));
  // The canvas bound still applies before the overflow is measured.
  assert.throws(() => recordingCompositionLayout({ ...composition, aspect: 'custom' as never, width: 4000, height: 4002, fit: 'cover' }, video), /偶数|尺寸|像素/);
});

test('the graph crops the enlarged picture to the content box and leaves the contain path untouched', async () => {
  const path = new URL('../electron/recording-render.ts', import.meta.url);
  assert.ok(existsSync(path), 'composition renderer is missing');
  const { recordingRenderGraph } = await import(path.href);
  const base = { ...timeline, composition: { ...composition, aspect: 'custom' as never, width: 480, height: 360 } };
  // 320x180 into 480x360 cover: the height binds at 2×, so 640x360 is cropped 80 px from each side.
  const cover = recordingRenderGraph(video, [], { ...base, composition: { ...base.composition, fit: 'cover' } }, false);
  assert.ok(cover.graph.includes('scale=w=640:h=360,crop=w=480:h=360:x=80:y=0:exact=1,setsar=1,format=rgba[foreground]'), cover.graph);
  assert.ok(cover.graph.includes('overlay=x=0:y=0:shortest=1'), cover.graph);
  const contain = recordingRenderGraph(video, [], base, false);
  assert.ok(contain.graph.includes('scale=w=480:h=270,setsar=1,format=rgba[foreground]'), contain.graph);
  assert.ok(!contain.graph.includes('crop=w=480'), 'contain must not crop anything');
  // An explicit contain and an omitted mode are the same render, so old projects cannot drift.
  assert.equal(recordingRenderGraph(video, [], { ...base, composition: { ...base.composition, fit: 'contain' } }, false).graph, contain.graph);
});

test('any stored framing mode demands project v18, outranks compound and orientation, and never rewrites older projects', async () => {
  const { parseRecordingTimeline } = await import('../src/shared/recording-timeline.ts');
  const { parseRecordingProject, recordingProjectVersion } = await import('../src/shared/recording-project.ts');
  const asset = { bytes: 4, sha256: '0'.repeat(64) };
  const effects = { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false };
  const base = { format: 'easyshot-recording', version: 1, id: '00000000-0000-4000-8000-000000000000', revision: 0,
    createdAt: '2026-10-21T00:00:00.000Z', durationMs: 2600, video: { width: 320, height: 180, fps: 30 },
    assets: { master: asset, screen: asset }, events: [], edit: { trim: { start: 0, end: 2600 }, effects } };
  for (const fit of ['contain', 'cover']) {
    const edit = { ...base.edit, timeline: parseRecordingTimeline({ ...timeline, composition: { ...composition, fit } }, 2600, false, []) };
    assert.equal(recordingProjectVersion(edit), 18, `${fit} must demand v18`);
    assert.equal(parseRecordingProject({ ...base, version: 18, edit }).edit.timeline?.composition?.fit, fit);
    assert.throws(() => parseRecordingProject({ ...base, version: 17, edit }), /版本/, `${fit} must not claim v17`);
  }
  const plain = { ...base.edit, timeline: parseRecordingTimeline({ ...timeline, composition }, 2600, false, []) };
  assert.equal(recordingProjectVersion(plain), 3, 'an unwritten mode keeps the pre-framing version');
  assert.equal(parseRecordingProject({ ...base, version: 3, edit: plain }).edit.timeline?.composition?.fit, undefined);
  // Framing outranks every earlier marker, including the compound version that pinned its members.
  const framed = { ...base.edit, timeline: parseRecordingTimeline({ ...timeline, composition: { ...composition, fit: 'cover' },
    geometry: { rotation: 90, flipHorizontal: false, flipVertical: false } }, 2600, false, []) };
  assert.equal(recordingProjectVersion(framed), 18);
  assert.equal(recordingProjectVersion(framed, undefined, undefined, true), 18, 'a compound with framing must not claim v17');
});

test('a compound project accepts the framing mode and keeps the joined canvas it pins', async () => {
  const { parseRecordingTimeline, assertRecordingCompoundTimeline } = await import('../src/shared/recording-timeline.ts');
  const framed = parseRecordingTimeline({ ...timeline, composition: { ...composition, fit: 'cover' } }, 2600, false, []);
  assert.doesNotThrow(() => assertRecordingCompoundTimeline(framed), 'fill must stay available for merged projects');
  assert.equal(framed.composition?.fit, 'cover');
});
