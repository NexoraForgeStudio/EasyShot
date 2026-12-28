import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseRecordingTimeline, defaultRecordingTimeline } from '../src/shared/recording-timeline.ts';
import { parseRecordingProject } from '../src/shared/recording-project.ts';
import { recordingRenderGraph } from '../electron/recording-render.ts';
import { engineConfigureFlags, fakeConverterOutput, runEngine } from './fixtures/media-engine.ts';

const video = { width: 320, height: 180, fps: 30 } as const;
const effects = { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } as const;
const timeline = { source: 'master', segments: [{ start: 0, end: 1000 }], camera: { visible: false, x: 0, y: 0, width: .2, height: .2 },
  cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' } } as const;
const asset = { bytes: 4, sha256: '0'.repeat(64) };
const project = { format: 'easyshot-recording', version: 1, id: '00000000-0000-4000-8000-000000000000', revision: 0,
  createdAt: '2026-10-19T00:00:00.000Z', durationMs: 1000, video, assets: { master: asset, screen: asset },
  events: [], edit: { trim: { start: 0, end: 1000 }, effects } };

test('bundled LGPL engine and reproducible build recipe include real temporal mixing', async () => {
  assert.match(await runEngine(['-filters']), /\btmix\b/, 'The actual shipped binary must implement temporal mixing');
  const configure = await engineConfigureFlags();
  assert.ok(!configure.some(flag => /^--enable-(gpl|nonfree)$/.test(flag)));
  if (process.platform === 'darwin') {
    assert.ok(configure.includes('--disable-gpl'));
    assert.ok(configure.includes('--disable-nonfree'));
    assert.ok(configure.some(flag => flag.startsWith('--enable-filter=') && flag.split(/[=,]/).includes('tmix')));
  }
  assert.match(await readFile('scripts/build-ffmpeg.mjs', 'utf8'), /enable-filter=[^']*\btmix\b/);
});

test('motion blur is an optional strict integer on both sources; old projects stay unchanged and explicit values require v7', () => {
  assert.equal(defaultRecordingTimeline(parseRecordingProject(project)).motionBlur, undefined);
  for (const source of ['master', 'screen'] as const) for (const motionBlur of [0, 25, 100]) {
    const value = { ...timeline, source, motionBlur };
    assert.doesNotThrow(() => parseRecordingTimeline(value, 1000, false, []));
    const edit = { ...project.edit, timeline: value };
    assert.equal(parseRecordingProject({ ...project, version: 7, edit }).edit.timeline?.motionBlur, motionBlur);
    assert.throws(() => parseRecordingProject({ ...project, version: 2, edit }), /版本/);
  }
  for (const motionBlur of [-1, 101, .5, NaN, Infinity, '50', null, true]) {
    assert.throws(() => parseRecordingTimeline({ ...timeline, motionBlur }, 1000, false, []), /运动模糊/);
    assert.throws(() => recordingRenderGraph(video, [], { ...timeline, motionBlur }, false), /运动模糊/);
  }
  assert.throws(() => parseRecordingProject({ ...project, version: 7 }), /版本/);
});

test('zero blur is an exact no-op graph and positive strengths weight a single three-frame temporal history', () => {
  const off = recordingRenderGraph(video, [], timeline, true);
  assert.deepEqual(recordingRenderGraph(video, [], { ...timeline, motionBlur: 0 }, true), off);
  for (const strength of [25, 100]) {
    const result = recordingRenderGraph(video, [], { ...timeline, motionBlur: strength }, true);
    assert.equal((result.graph.match(/tmix@motion=/g) ?? []).length, 1);
    assert.match(result.graph, /tmix@motion=frames=3/);
    assert.ok(result.graph.includes(`weights='${strength} ${strength * 2} ${600 - strength * 3}'`));
    assert.ok(result.graph.indexOf('tmix@motion') > result.graph.indexOf('concat='));
    assert.equal(result.seconds, 1);
    assert.match(result.motionCommands, /0 tmix@motion weights '0 0 600';/);
    assert.match(result.motionCommands, /0\.066 tmix@motion weights '/);
  }
});

test('cut reset windows merge when overlapping, use output order and never grow frame history with 64 segments', () => {
  const result = recordingRenderGraph(video, [], { ...timeline, motionBlur: 100, segments: [{ start: 500, end: 600 }, { start: 0, end: 500 }] }, false);
  assert.match(result.motionCommands, /0\.1 tmix@motion weights '0 0 600';/);
  assert.match(result.motionCommands, /0\.166 tmix@motion weights '100 200 300';/);
  const tiny = recordingRenderGraph({ ...video, fps: 15 }, [], { ...timeline, motionBlur: 100,
    segments: Array.from({ length: 64 }, (_, i) => ({ start: i * 100, end: (i + 1) * 100 })) }, false);
  assert.equal((tiny.graph.match(/tmix@motion=/g) ?? []).length, 1);
  assert.ok(tiny.motionCommands.split('\n').length <= 128);
  assert.match(tiny.motionCommands, /^0 tmix@motion weights '0 0 600';/);
  assert.equal(tiny.motionCommands.match(/weights '0 0 600'/g)?.length, 1);
});

test('fractional-frame cut boundaries reset at the same nearest frame as output FPS normalization', () => {
  const result = recordingRenderGraph(video, [], { ...timeline, motionBlur: 100, segments: [{ start: 500, end: 640 }, { start: 0, end: 500 }] }, false);
  assert.match(result.motionCommands, /0\.133 tmix@motion weights '0 0 600';/);
  assert.match(result.motionCommands, /0\.2 tmix@motion weights '100 200 300';/);
});

test('build/package validation explicitly rejects a converter without temporal mixing', async () => {
  const api = await import('../scripts/check-ffmpeg.mjs');
  assert.equal(typeof api.checkTemporalMixing, 'function');
  const deficient = fakeConverterOutput({ '-filters': '.. fps V->V\nTS overlay VV->V' });
  await assert.rejects(api.checkTemporalMixing('ffmpeg', deficient), /tmix|temporal/);
});

test('v7 blur preserves independent provenance, appearance and smoothing instead of weakening their source gates', () => {
  const events = [{ at: 0, type: 'pointer', x: .5, y: .5 }];
  const independent = { ...timeline, source: 'screen', motionBlur: 50,
    cursor: { ...timeline.cursor, visible: true, shape: 'crosshair', smoothing: 120 } };
  const parsed = parseRecordingProject({ ...project, version: 7, cursorCapture: 'independent', events, edit: { ...project.edit, timeline: independent } });
  assert.equal(parsed.cursorCapture, 'independent');
  assert.deepEqual(parsed.edit.timeline?.cursor, independent.cursor);
  assert.throws(() => parseRecordingProject({ ...parsed, cursorCapture: undefined }), /光标/);
  assert.throws(() => parseRecordingProject({ ...parsed, version: 6 }), /版本/);
});
