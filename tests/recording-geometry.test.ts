import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultRecordingComposition } from '../src/shared/recording-composition.ts';
import { recordingGeometryFilters, recordingPostSize, parseRecordingGeometry } from '../src/shared/recording-post.ts';
import { engineConfigureFlags, ffmpeg, ffprobe, fakeConverterOutput, runEngine } from './fixtures/media-engine.ts';

const exec = promisify(execFile), binary = ffmpeg, probe = ffprobe;
async function renderApi() {
  const path = new URL('../electron/recording-render.ts', import.meta.url);
  assert.ok(existsSync(path), 'oriented timeline renderer is missing');
  return import(path.href);
}
const video = { width: 320, height: 180, fps: 30 } as const;
const effects = { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } as const;
const asset = { bytes: 4, sha256: '0'.repeat(64) };
const project = { format: 'easyshot-recording', version: 1, id: '00000000-0000-4000-8000-000000000000', revision: 0,
  createdAt: '2026-10-21T00:00:00.000Z', durationMs: 2600, video, assets: { master: asset, screen: asset },
  events: [], edit: { trim: { start: 0, end: 2600 }, effects } };
const segments = [{ start: 0, end: 600 }, { start: 1600, end: 2200 }];
const timeline = { source: 'master' as const, segments,
  camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 }, cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' } };
const geometryApi = async () => import('../src/shared/recording-timeline.ts');

test('bundled LGPL engine and reproducible recipe contain the orientation filters', async () => {
  const filters = await runEngine(['-filters']);
  for (const name of ['transpose', 'hflip', 'vflip']) assert.match(filters, new RegExp(`\\b${name}\\b`), `the actual shipped binary must implement ${name}`);
  const configure = await engineConfigureFlags();
  assert.ok(!configure.some(flag => /^--enable-(gpl|nonfree)$/.test(flag)));
  if (process.platform === 'darwin') {
    assert.ok(configure.includes('--disable-gpl') && configure.includes('--disable-nonfree'));
  }
  const recipe = (await readFile('scripts/build-ffmpeg.mjs', 'utf8')).match(/enable-filter=([^']*)/)?.[1] ?? '';
  for (const name of ['transpose', 'hflip', 'vflip']) assert.ok(recipe.split(',').includes(name), `recipe must name ${name}`);
});

test('build and package validation explicitly rejects a converter without the orientation filters', async () => {
  const api = await import('../scripts/check-ffmpeg.mjs');
  assert.equal(typeof api.checkVideoOrientation, 'function');
  const deficient = fakeConverterOutput({ '-filters': 'TS tmix V->V\n.. atempo A->A\n.. transpose V->V' });
  await assert.rejects(api.checkVideoOrientation('ffmpeg', deficient), /hflip|vflip|orientation/);
});

test('orientation is an optional four-value clockwise rotation with two mirror flags; anything else is rejected', async () => {
  const { parseRecordingTimeline } = await geometryApi();
  for (const rotation of [0, 90, 180, 270]) for (const flipHorizontal of [false, true]) for (const flipVertical of [false, true]) {
    const value = { rotation, flipHorizontal, flipVertical };
    assert.deepEqual(parseRecordingTimeline({ ...timeline, geometry: value }, 2600, false, []).geometry, value);
    assert.deepEqual(parseRecordingGeometry(value), value);
  }
  assert.equal(parseRecordingTimeline(timeline, 2600, false, []).geometry, undefined);
  for (const value of [{ rotation: 45, flipHorizontal: false, flipVertical: false }, { rotation: -90, flipHorizontal: false, flipVertical: false },
    { rotation: '90', flipHorizontal: false, flipVertical: false }, { rotation: 90.5, flipHorizontal: false, flipVertical: false },
    { rotation: undefined, flipHorizontal: false, flipVertical: false }, { rotation: 90, flipHorizontal: 'yes', flipVertical: false },
    { rotation: 90, flipHorizontal: false, flipVertical: null }, { rotation: 90, flipHorizontal: false },
    { rotation: 90, flipHorizontal: false, flipVertical: false, extra: 1 }, 90, '90', null, [], {}]) {
    assert.throws(() => parseRecordingTimeline({ ...timeline, geometry: value }, 2600, false, []), /方向|旋转|镜像/);
  }
});

test('quarter turns swap the post size that backgrounds and composition lay out against', () => {
  assert.deepEqual(recordingPostSize(video), { width: 320, height: 180 });
  for (const [rotation, size] of [[0, { width: 320, height: 180 }], [90, { width: 180, height: 320 }],
    [180, { width: 320, height: 180 }], [270, { width: 180, height: 320 }]] as const) {
    assert.deepEqual(recordingPostSize(video, undefined, { rotation, flipHorizontal: true, flipVertical: true }), size, `rotation ${rotation}`);
  }
  const crop = { x: 10, y: 20, width: 100, height: 60 };
  assert.deepEqual(recordingPostSize(video, crop, { rotation: 90, flipHorizontal: false, flipVertical: false }), { width: 60, height: 100 });
  // The crop rectangle still has to fit the unrotated source pixels.
  assert.throws(() => recordingPostSize(video, { x: 0, y: 0, width: 400, height: 100 }, { rotation: 90, flipHorizontal: false, flipVertical: false }), /裁剪/);
  assert.throws(() => recordingPostSize(video, undefined, { rotation: 45, flipHorizontal: false, flipVertical: false }), /旋转/);
});

test('the filter chain is transpose stages followed by mirrors, and identity or absence emits no stage', () => {
  const cases: [number, string[]][] = [[0, []], [90, ['transpose=1']], [180, ['transpose=1', 'transpose=1']], [270, ['transpose=2']]];
  for (const [rotation, stages] of cases) {
    assert.deepEqual(recordingGeometryFilters({ rotation, flipHorizontal: false, flipVertical: false } as never), stages, `rotation ${rotation}`);
    assert.deepEqual(recordingGeometryFilters({ rotation, flipHorizontal: true, flipVertical: true } as never), [...stages, 'hflip', 'vflip'], `rotation ${rotation} mirrored`);
  }
  assert.deepEqual(recordingGeometryFilters({ rotation: 0, flipHorizontal: true, flipVertical: false } as never), ['hflip']);
  assert.deepEqual(recordingGeometryFilters({ rotation: 0, flipHorizontal: false, flipVertical: true } as never), ['vflip']);
  assert.deepEqual(recordingGeometryFilters(undefined), []);
  assert.throws(() => recordingGeometryFilters({ rotation: 120, flipHorizontal: false, flipVertical: false } as never), /旋转/);
});

test('the graph orients the cropped composition before splitting it into segments and identity changes nothing', async () => {
  const { recordingRenderGraph } = await renderApi();
  const off = recordingRenderGraph(video, [], timeline, false);
  assert.equal(off.graph.includes('transpose'), false);
  assert.equal(off.graph.includes('hflip'), false);
  assert.deepEqual(recordingRenderGraph(video, [], { ...timeline, geometry: { rotation: 0, flipHorizontal: false, flipVertical: false } }, false), off);
  const turned = recordingRenderGraph(video, [], { ...timeline, geometry: { rotation: 90, flipHorizontal: false, flipVertical: false } }, false);
  assert.match(turned.graph, /\[composed\]transpose=1\[oriented\]/);
  assert.equal(turned.graph.match(/transpose=/g)?.length, 1, 'one orientation stage per render, shared by MP4 and GIF');
  assert.ok(turned.graph.indexOf('[oriented]split=2'));
  const cropped = recordingRenderGraph(video, [], { ...timeline, crop: { x: 8, y: 8, width: 200, height: 120 },
    geometry: { rotation: 90, flipHorizontal: true, flipVertical: false } }, false);
  const cropAt = cropped.graph.indexOf('[composed]crop='), orientAt = cropped.graph.indexOf('[cropped]transpose=1,hflip[oriented]');
  assert.ok(cropAt >= 0 && orientAt > cropAt, 'crop must run in source pixels before the orientation stage');
  assert.ok(cropped.graph.indexOf('[oriented]split=') > orientAt, 'orientation must precede the segment split');
  assert.ok(orientAt < cropped.graph.indexOf('concat='), 'orientation must precede the concat so every cut inherits it');
});

test('orientation composes with pacing, motion blur and the background layout without moving their clocks', async () => {
  const { recordingRenderGraph } = await renderApi();
  const base = { ...timeline, source: 'screen' as const, cursor: { visible: true, clicks: true, size: 20, color: '#ffd54a' },
    motionBlur: 40, speed: 2, geometry: { rotation: 270, flipHorizontal: false, flipVertical: true } };
  const turned = recordingRenderGraph(video, [{ at: 100, type: 'pointer', x: 0.25, y: 0.5 }, { at: 200, type: 'click', x: 0.25, y: 0.5 }], base, true);
  assert.ok(turned.graph.indexOf('[composed]transpose=2,vflip[oriented]') < turned.graph.indexOf('[oriented]split=2'));
  assert.ok(turned.graph.indexOf('[joined]setpts=PTS/2[paced]') > turned.graph.indexOf('concat='));
  assert.ok(turned.graph.indexOf('[paced]fps=30') > turned.graph.indexOf('setpts=PTS/2'));
  // The cursor command timeline is built in source seconds, so rotation cannot shift it.
  const straight = recordingRenderGraph(video, [{ at: 100, type: 'pointer', x: 0.25, y: 0.5 }, { at: 200, type: 'click', x: 0.25, y: 0.5 }],
    { ...base, geometry: undefined }, true);
  assert.equal(turned.commands, straight.commands);
  assert.equal(turned.motionCommands, straight.motionCommands);
  assert.equal(turned.seconds, straight.seconds);
});

test('the composition foreground scales to the rotated content box', async () => {
  const { recordingRenderGraph } = await renderApi();
  const composition = { ...defaultRecordingComposition(video), enabled: true, width: 320 };
  const foreground = (geometry?: { rotation: 0 | 90 | 180 | 270; flipHorizontal: boolean; flipVertical: boolean }) => {
    const graph = recordingRenderGraph(video, [], { ...timeline, composition, ...(geometry ? { geometry } : {}) }, false).graph;
    return graph.match(/scale=w=(\d+):h=(\d+),setsar=1,format=rgba\[foreground\]/)?.slice(1, 3);
  };
  const flat = foreground();
  assert.ok(flat, 'composition foreground scale is missing');
  const turned = foreground({ rotation: 90, flipHorizontal: false, flipVertical: false });
  assert.ok(turned && Number(turned[1]) > Number(turned[0]) && Number(flat[0]) > Number(flat[1]),
    'a quarter turn must turn a landscape content box into a portrait one');
  // The canvas itself re-derives from the rotated aspect, so the check is the reciprocal ratio, not a swap.
  assert.ok(Math.abs(Number(turned[1]) / Number(turned[0]) - Number(flat[0]) / Number(flat[1])) < 0.01,
    `rotated content ratio ${turned} does not mirror ${flat}`);
});

test('an explicit orientation requires project v13, round-trips through the save gate and never rewrites older projects', async () => {
  const { parseRecordingTimeline, defaultRecordingTimeline } = await geometryApi();
  const { parseRecordingProject } = await import('../src/shared/recording-project.ts');
  const stored = parseRecordingProject(project);
  assert.equal(defaultRecordingTimeline(stored).geometry, undefined);
  assert.equal(stored.version, 1);
  for (const rotation of [0, 90, 180, 270] as const) {
    const value = { rotation, flipHorizontal: rotation === 90, flipVertical: false };
    const edit = { ...project.edit, timeline: parseRecordingTimeline({ ...timeline, geometry: value }, 2600, false, []) };
    const saved = parseRecordingProject({ ...project, version: 13, edit });
    assert.deepEqual(saved.edit.timeline?.geometry, value);
    assert.equal(saved.version, 13);
    assert.throws(() => parseRecordingProject({ ...project, version: 12, edit }), /版本/);
  }
  assert.throws(() => parseRecordingProject({ ...project, version: 13 }), /版本/);
  // A rate without orientation still lands on v12, and orientation outranks it.
  const both = { ...timeline, speed: 2, geometry: { rotation: 90, flipHorizontal: false, flipVertical: false } };
  const edit = { ...project.edit, timeline: parseRecordingTimeline(both, 2600, false, []) };
  assert.equal(parseRecordingProject({ ...project, version: 13, edit }).version, 13);
  assert.throws(() => parseRecordingProject({ ...project, version: 12, edit }), /版本/);
});

test('actual rendering swaps output dimensions for quarter turns and refuses invalid orientation before writing', async () => {
  const { RecordingRenderer } = await renderApi();
  const root = await mkdtemp(join(tmpdir(), 'easyshot-geometry-render-'));
  try {
    const input = resolve('tests/fixtures/conversion.webm'), before = await readFile(input);
    const source = { source: input, video: { width: 1002, height: 402, fps: 30 }, events: [],
      timeline: { ...timeline, segments: [{ start: 200, end: 700 }] } };
    for (const [rotation, size] of [[0, [1002, 402]], [90, [402, 1002]], [180, [1002, 402]], [270, [402, 1002]]] as const) {
      const output = join(root, `rotation-${rotation}.mp4`);
      await new RecordingRenderer(binary).render({ ...source,
        timeline: { ...source.timeline, geometry: { rotation, flipHorizontal: false, flipVertical: false } } }, output, 'mp4', () => {});
      const result = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-of', 'json', output])).stdout);
      const stream = result.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
      assert.equal(stream.codec_name, 'h264');
      assert.deepEqual([stream.width, stream.height], size, `rotation ${rotation} output size`);
    }
    const mirrored = join(root, 'mirrored.mp4');
    await new RecordingRenderer(binary).render({ ...source,
      timeline: { ...source.timeline, geometry: { rotation: 90, flipHorizontal: true, flipVertical: true } } }, mirrored, 'mp4', () => {});
    const turned = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-of', 'json', mirrored])).stdout);
    const stream = turned.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
    assert.deepEqual([stream.width, stream.height], [402, 1002], 'mirrors must not change the rotated size');
    await assert.rejects(new RecordingRenderer(binary).render({ ...source,
      timeline: { ...source.timeline, geometry: { rotation: 45, flipHorizontal: false, flipVertical: false } } }, join(root, 'rejected.mp4'), 'mp4', () => {}), /旋转/);
    assert.equal(existsSync(join(root, 'rejected.mp4')), false);
    assert.deepEqual(await readFile(input), before);
  } finally { await rm(root, { recursive: true, force: true }); }
});
