import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { engineConfigureFlags, fakeConverterOutput, runEngine } from './fixtures/media-engine.ts';

const timelineApi = async () => import('../src/shared/recording-timeline.ts');
const segments = [{ start: 0, end: 600 }, { start: 1600, end: 2200 }];
const timeline = { source: 'master' as const, segments,
  camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
  cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' } };
const video = { width: 320, height: 180, fps: 30 } as const;
const hd = { width: 1920, height: 1080, fps: 30 } as const;
const UHD = { width: 3840, height: 2160, fps: 30 } as const;

test('the parser keeps reverse as a boolean and refuses every other value', async () => {
  const { parseRecordingReverse, parseRecordingTimeline } = await timelineApi();
  assert.equal(parseRecordingReverse(true), true);
  assert.equal(parseRecordingReverse(false), false);
  for (const value of ['true', 'false', 1, 0, Number.NaN, {}, [], null]) {
    assert.throws(() => parseRecordingReverse(value), /反向播放/, String(value));
  }
  assert.equal(parseRecordingTimeline({ ...timeline, reverse: true }, 2600, false, []).reverse, true);
  assert.equal(parseRecordingTimeline({ ...timeline, reverse: false }, 2600, false, []).reverse, false, 'an explicit off switch is a stored field');
  assert.equal(parseRecordingTimeline(timeline, 2600, false, []).reverse, undefined, 'an untouched timeline stays forward');
  assert.throws(() => parseRecordingTimeline({ ...timeline, reverse: true, reversed: true }, 2600, false, []), /字段/);
});

test('the reverse hold is the retained frame count times source pixels, and zero when forward', async () => {
  const { recordingReverseHoldBytes, MAX_REVERSE_HOLD_BYTES } = await timelineApi();
  assert.equal(recordingReverseHoldBytes(hd, timeline), 0);
  assert.equal(recordingReverseHoldBytes(hd, { ...timeline, reverse: false }), 0);
  // Two retained cuts totalling 1200 ms at 1080p30 are 36 yuv420p frames of 1920 × 1080 × 1.5 bytes.
  assert.equal(recordingReverseHoldBytes(hd, { ...timeline, reverse: true }), 36 * 1920 * 1080 * 1.5);
  assert.equal(recordingReverseHoldBytes(hd, { ...timeline, reverse: true, repeat: 3 }), 3 * 36 * 1920 * 1080 * 1.5, 'cycles are held too');
  assert.equal(recordingReverseHoldBytes(hd, { ...timeline, reverse: true, speed: 2 }), 18 * 1920 * 1080 * 1.5, 'a faster output holds less');
  assert.ok(MAX_REVERSE_HOLD_BYTES === 2 * 1024 * 1024 * 1024, 'the ceiling is the documented 2 GiB budget');
});

test('an over-budget reverse is refused with the measured cost, and the boundary itself fits', async () => {
  const { assertRecordingReverseFits, recordingReverseHoldBytes } = await timelineApi();
  const seconds = (ms: number) => [{ start: 0, end: ms }];
  assert.doesNotThrow(() => assertRecordingReverseFits(hd, { ...timeline, segments: seconds(20_000), reverse: true }), 'the measured 20 s 1080p render held 1.97 GB');
  assert.throws(() => assertRecordingReverseFits(hd, { ...timeline, segments: seconds(42_000), reverse: true }), /反向播放.*MB/);
  assert.throws(() => assertRecordingReverseFits(UHD, { ...timeline, segments: seconds(8_000), reverse: true }), /反向播放/);
  assert.doesNotThrow(() => assertRecordingReverseFits(UHD, { ...timeline, segments: seconds(4_000), reverse: true }));
  assert.doesNotThrow(() => assertRecordingReverseFits(UHD, { ...timeline, segments: seconds(42_000), reverse: false }), 'forward renders are not charged the hold');
  // The last 1080p30 second that still fits is 23 (690 frames, 2.146 GB); 24 crosses the 2 GiB budget.
  const frame = 1920 * 1080 * 1.5;
  assert.deepEqual([recordingReverseHoldBytes(hd, { ...timeline, segments: seconds(23_000), reverse: true }),
    recordingReverseHoldBytes(hd, { ...timeline, segments: seconds(24_000), reverse: true })], [690 * frame, 720 * frame]);
  assert.doesNotThrow(() => assertRecordingReverseFits(hd, { ...timeline, segments: seconds(23_000), reverse: true }));
  assert.throws(() => assertRecordingReverseFits(hd, { ...timeline, segments: seconds(24_000), reverse: true }), /反向播放/);
  const message = (() => { try { assertRecordingReverseFits(hd, { ...timeline, segments: seconds(42_000), reverse: true });return ''; } catch (error) { return String(error); } })();
  assert.match(message, /缩短|减少|提高/, 'the refusal names what to change');
});

test('the output-to-source mapping reads the forward instant a reversed frame came from', async () => {
  const { timelineSourceTime, timelineDuration } = await timelineApi();
  const reversed = { ...timeline, reverse: true };
  assert.equal(timelineDuration(reversed), 1200, 'reversal does not change the length');
  assert.equal(timelineSourceTime(reversed, 0), 2200, 'the first reversed instant is the last source frame');
  assert.equal(timelineSourceTime(reversed, 1200), 0);
  assert.equal(timelineSourceTime(reversed, 600), 1600, 'the cut boundary mirrors exactly');
  assert.equal(timelineSourceTime(reversed, 601), 599, 'one millisecond past the boundary is the last frame of the first cut');
  assert.equal(timelineSourceTime(reversed, 1199), 1);
  assert.throws(() => timelineSourceTime(reversed, 1201));
  const looped = { ...timeline, repeat: 2, reverse: true };
  assert.equal(timelineSourceTime(looped, 0), 2200);
  assert.equal(timelineSourceTime(looped, 1199), 1);
  assert.equal(timelineSourceTime(looped, 1200), 0, 'a boundary instant follows the same next-cut convention as forward');
  assert.equal(timelineSourceTime(looped, 1201), 2199, 'one millisecond later the mirror is inside the first cycle');
  assert.equal(timelineSourceTime(looped, 2400), 0);
  assert.equal(timelineSourceTime({ ...timeline, speed: 2, reverse: true }, 300), 1600);
});

test('the render graph reverses the joined stream once, keeps forward graphs byte-identical, and mirrors blur resets', async () => {
  const path = new URL('../electron/recording-render.ts', import.meta.url);
  assert.ok(existsSync(path), 'timeline renderer is missing');
  const { recordingRenderGraph } = await import(path.href);
  const base = recordingRenderGraph(video, [], timeline, true);
  const off = recordingRenderGraph(video, [], { ...timeline, reverse: false }, true);
  assert.equal(off.graph, base.graph, 'an explicit off switch must not perturb the graph');
  assert.equal(off.motionCommands, base.motionCommands);
  assert.equal(base.graph.includes('reverse'), false, 'forward graphs carry no reversal stage');
  const flipped = recordingRenderGraph(video, [], { ...timeline, reverse: true }, true);
  const stage = (graph: string, text: string) => graph.split(';\n').filter(line => line === text).length;
  assert.equal(stage(flipped.graph, '[joined]reverse[reversed]'), 1);
  assert.equal(stage(flipped.graph, '[joinedAudio]areverse[reversedAudio]'), 1);
  assert.ok(flipped.graph.indexOf('[joined]reverse[reversed]') < flipped.graph.indexOf('[reversed]fps=30,pad'), 'reversal runs before the output stages');
  assert.equal(flipped.seconds, base.seconds);
  const silent = recordingRenderGraph(video, [], { ...timeline, reverse: true }, false);
  assert.ok(silent.graph.includes('[joined]reverse[reversed]'));
  assert.equal(silent.graph.includes('areverse'), false, 'a source without audio has nothing to reverse');
  assert.ok(silent.graph.includes('[joinedAudio]anullsink'));
  const paced = recordingRenderGraph(video, [], { ...timeline, reverse: true, speed: 2 }, true);
  assert.ok(paced.graph.includes('[reversed]setpts=PTS/2[paced]'), 'pacing runs on the reversed stream');
  assert.ok(paced.graph.includes('[reversedAudio]atempo=2[pacedAudio]'));
  const looped = recordingRenderGraph(video, [], { ...timeline, reverse: true, repeat: 2 }, true);
  assert.equal(stage(looped.graph, '[joined]reverse[reversed]'), 1, 'cycles reverse once, after the join');
  assert.throws(() => recordingRenderGraph(hd, [], { ...timeline, segments: [{ start: 0, end: 42_000 }], reverse: true }, true), /反向播放/, 'the guard runs before ffmpeg is started');
  const blur = (extra: Record<string, unknown>) => recordingRenderGraph(video, [], { ...timeline, segments: [{ start: 0, end: 400 }, { start: 1600, end: 2200 }], motionBlur: 50, ...extra }, true).motionCommands.split('\n');
  const stamps = (lines: string[]) => lines.filter((_, i) => i % 2 === 0).map(line => Number(line.split(' ')[0]));
  const forward = stamps(blur({})), backward = stamps(blur({ reverse: true }));
  assert.equal(backward.length, forward.length, 'the same number of resets, just where the reversed cuts fall');
  assert.deepEqual(forward, [0, 0.4]);
  assert.deepEqual(backward, [0, 0.6], 'the cut reset moves to the mirrored output instant');
});

test('a reverse field demands project v16 over every earlier version', async () => {
  const { parseRecordingTimeline } = await timelineApi();
  const { parseRecordingProject, recordingProjectVersion } = await import('../src/shared/recording-project.ts');
  const { defaultFrame } = await import('../src/shared/frame.ts');
  const asset = { bytes: 4, sha256: '0'.repeat(64) };
  const effects = { camera: false, cameraCorner: 'right' as const, clicks: false, shortcuts: false, zoom: false };
  const project = { format: 'easyshot-recording', version: 1, id: '00000000-0000-4000-8000-000000000000', revision: 0,
    createdAt: '2026-10-21T00:00:00.000Z', durationMs: 2600, video: { width: 320, height: 180, fps: 30 },
    assets: { master: asset, screen: asset }, events: [], edit: { trim: { start: 0, end: 2600 }, effects } };
  const edit = (value: Record<string, unknown>) => ({ ...project.edit, timeline: parseRecordingTimeline({ ...timeline, ...value }, 2600, false, []) });
  assert.equal(recordingProjectVersion(edit({})), 2);
  assert.equal(recordingProjectVersion(edit({ reverse: false })), 16, 'a stored off switch is still a v16 field');
  assert.equal(recordingProjectVersion(edit({ reverse: true, repeat: 3, speed: 2 })), 16, 'reverse outranks the loop and rate fields');
  assert.equal(recordingProjectVersion(edit({ reverse: true, geometry: { rotation: 90, flipHorizontal: true, flipVertical: false },
    composition: { enabled: true, aspect: 'custom', width: 480, height: 360, frame: { ...defaultFrame, background: 'solid' as const, padding: 0, color: '#163c54' }, zooms: [] } })), 16);
  assert.equal(parseRecordingProject({ ...project, version: 16, edit: edit({ reverse: true }) }).edit.timeline?.reverse, true);
  assert.throws(() => parseRecordingProject({ ...project, version: 15, edit: edit({ reverse: true }) }), /版本/);
});

test('bundled LGPL engine and reproducible recipe contain the reversal filters', async () => {
  const filters = await runEngine(['-filters']);
  for (const name of ['reverse', 'areverse']) assert.match(filters, new RegExp(`\\b${name}\\b`), `the actual shipped binary must implement ${name}`);
  const configure = await engineConfigureFlags();
  assert.ok(!configure.some(flag => /^--enable-(gpl|nonfree)$/.test(flag)));
  if (process.platform === 'darwin') assert.ok(configure.includes('--disable-gpl') && configure.includes('--disable-nonfree'));
  const recipe = (await readFile('scripts/build-ffmpeg.mjs', 'utf8')).match(/enable-filter=([^']*)/)?.[1] ?? '';
  for (const name of ['reverse', 'areverse']) assert.ok(recipe.split(',').includes(name), `recipe must name ${name}`);
  assert.ok((await readFile('scripts/check-ffmpeg.mjs', 'utf8')).includes('checkTimeReversal'), 'build and package must reject a converter without them');
});

test('build and package validation explicitly rejects a converter without the reversal filters', async () => {
  const api = await import('../scripts/check-ffmpeg.mjs');
  assert.equal(typeof api.checkTimeReversal, 'function');
  await assert.rejects(api.checkTimeReversal('ffmpeg',
    fakeConverterOutput({ '-filters': 'TS tmix V->V\n.. atempo A->A\n.. transpose V->V\n.. areverse A->A' })), /reverse/);
  await api.checkTimeReversal('ffmpeg', fakeConverterOutput({ '-filters': 'TS reverse V->V\n.. areverse A->A' }));
});
