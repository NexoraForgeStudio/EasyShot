import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { engineConfigureFlags, ffmpeg, ffprobe, fakeConverterOutput, runEngine } from './fixtures/media-engine.ts';

const exec = promisify(execFile), binary = ffmpeg, probe = ffprobe;
async function timelineApi() {
  const path = new URL('../src/shared/recording-timeline.ts', import.meta.url);
  assert.ok(existsSync(path), 'whole-timeline output rate support is missing');
  return import(path.href);
}
async function renderApi() {
  const path = new URL('../electron/recording-render.ts', import.meta.url);
  assert.ok(existsSync(path), 'paced timeline renderer is missing');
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
const events = [{ at: 100, type: 'pointer', x: 0.25, y: 0.5 }, { at: 200, type: 'click', x: 0.25, y: 0.5 }, { at: 1000, type: 'pointer-leave' }] as const;

test('independent segment speeds persist and map both clocks without changing neighbouring segments', async () => {
  const { parseRecordingTimeline, timelineDuration, timelineSourceTime, recordingOutputTime, splitRecordingSegment } = await timelineApi();
  const ranged = { ...timeline, segments: [{ start: 0, end: 600 }, { start: 600, end: 1600, speed: 2 }, { start: 1600, end: 2600 }] };
  assert.deepEqual(parseRecordingTimeline(ranged, 2600, false, []).segments, ranged.segments);
  assert.equal(timelineDuration(ranged), 2100);
  assert.equal(timelineSourceTime(ranged, 850), 1100);
  assert.equal(timelineSourceTime(ranged, 1100), 1600);
  for (const output of [100, 599, 700, 1000, 1200, 2000]) {
    assert.equal(recordingOutputTime(ranged, timelineSourceTime(ranged, output)), output);
    const reversed = { ...ranged, reverse: true };
    assert.equal(recordingOutputTime(reversed, timelineSourceTime(reversed, output)), output);
  }
  const split = splitRecordingSegment(ranged.segments, 1, 1000);
  assert.equal(split[1].speed, 2);assert.equal(split[2].speed, 2);
  assert.throws(() => parseRecordingTimeline({ ...ranged, segments: [{ start: 0, end: 2600, speed: 5 }] }, 2600, false, []), /速率/);
});

test('local speed requires a new project version and survives project reload', async () => {
  const { parseRecordingProject, recordingProjectVersion } = await import('../src/shared/recording-project.ts');
  const edit = { ...project.edit, timeline: { ...timeline, segments: [{ start: 0, end: 2600, speed: 2 }] } };
  assert.equal(recordingProjectVersion(edit), 38);
  assert.equal(parseRecordingProject({ ...project, version: 38, edit }).edit.timeline?.segments[0].speed, 2);
  assert.throws(() => parseRecordingProject({ ...project, version: 37, edit }), /版本/);
});

test('speed interval editing splits retained video, resizes within plain neighbours and preserves other rates', async () => {
  const { setRecordingSpeedRange, recordingSpeedRangeBounds } = await timelineApi();
  const original = { ...timeline, segments: [{ start: 0, end: 2600 }] };
  const first = setRecordingSpeedRange(original, 0, 600, 1600, 2);
  assert.deepEqual(first, [{ start: 0, end: 600 }, { start: 600, end: 1600, speed: 2 }, { start: 1600, end: 2600 }]);
  assert.deepEqual(recordingSpeedRangeBounds({ ...timeline, segments: first }, 1), { start: 0, end: 2600 });
  const resized = setRecordingSpeedRange({ ...timeline, segments: first }, 1, 800, 1800, 0.5);
  assert.deepEqual(resized, [{ start: 0, end: 800 }, { start: 800, end: 1800, speed: 0.5 }, { start: 1800, end: 2600 }]);
  const second = setRecordingSpeedRange({ ...timeline, segments: resized }, 2, 2000, 2500, 4);
  assert.equal(second[1].speed, 0.5);
  assert.throws(() => setRecordingSpeedRange({ ...timeline, segments: second }, 1, 600, 2200, 2), /区间/);
  assert.throws(() => setRecordingSpeedRange(original, 0, 50, 1000, 2), /100/);
  assert.deepEqual(original.segments, [{ start: 0, end: 2600 }]);
});

test('adding a speed interval retains outer fades without introducing fades at its internal boundaries', async () => {
  const { setRecordingSpeedRange } = await timelineApi();
  const original = { ...timeline, segments: [{ start: 0, end: 2600, animation: { fadeIn: true, fadeOut: true, duration: 200 } }] };
  const edited = setRecordingSpeedRange(original, 0, 600, 1600, 2);
  assert.deepEqual(edited[0].animation, { fadeIn: true, fadeOut: false, duration: 200 });
  assert.equal(edited[1].animation, undefined);
  assert.deepEqual(edited[2].animation, { fadeIn: false, fadeOut: true, duration: 200 });
});

test('local speeds pace video and original audio before concat and shift zoom spans consistently', async () => {
  const { recordingRenderGraph, recordingAudioGraph } = await renderApi();
  const { recordingZoomSpans } = await import('../src/shared/recording-zoom-lane.ts');
  const ranged = { ...timeline, segments: [{ start: 0, end: 600 }, { start: 600, end: 1600, speed: 2 }, { start: 1600, end: 2600 }] };
  const graph = recordingRenderGraph(video, [], ranged, true);
  assert.match(graph.graph, /setpts=PTS\/2/);
  assert.match(graph.graph, /atempo=2/);
  assert.equal(graph.seconds, 2.1);
  assert.match(recordingAudioGraph({ source: 'source.webm', video, events: [], timeline: ranged }).graph, /atempo=2/);
  const spans = recordingZoomSpans(ranged, [{ start: 600, end: 1600, scale: 2, x: 0.5, y: 0.5 }]);
  assert.equal(spans[0].outputStart, 600);assert.equal(spans[0].outputEnd, 1100);
});

test('a speed range crossing compound members keeps its rate in every member cut', async () => {
  const { recordingCompoundCuts } = await timelineApi();
  const { recordingCompoundGraph } = await renderApi();
  const ranged = { ...timeline, segments: [{ start: 0, end: 600 }, { start: 600, end: 1600, speed: 2 }, { start: 1600, end: 2600 }] };
  const pieces = recordingCompoundCuts([1300, 1300], ranged.segments);
  assert.equal(pieces[0][1].speed, 2);assert.equal(pieces[1][0].speed, 2);
  const graph = recordingCompoundGraph(video, [{ durationMs: 1300, video, audio: true }, { durationMs: 1300, video: { ...video, width: 160, height: 90 }, audio: false }], ranged, true);
  assert.equal(graph.seconds, 2.1);
  assert.equal(graph.graph.match(/setpts=PTS\/2/g)?.length, 2);
  assert.equal(graph.graph.match(/atempo=2/g)?.length, 2);
});

test('bundled LGPL engine and reproducible recipe contain pitch-preserving atempo', async () => {
  assert.match(await runEngine(['-filters']), /\batempo\b/, 'the actual shipped binary must implement atempo');
  const configure = await engineConfigureFlags();
  assert.ok(!configure.some(flag => /^--enable-(gpl|nonfree)$/.test(flag)));
  if (process.platform === 'darwin') {
    assert.ok(configure.includes('--disable-gpl') && configure.includes('--disable-nonfree'));
    assert.ok(configure.some(flag => flag.startsWith('--enable-filter=') && flag.split(/[=,]/).includes('atempo')));
  }
  assert.match(await readFile('scripts/build-ffmpeg.mjs', 'utf8'), /enable-filter=[^']*\batempo\b/);
});

test('build and package validation explicitly rejects a converter without atempo', async () => {
  const api = await import('../scripts/check-ffmpeg.mjs');
  assert.equal(typeof api.checkAudioTempo, 'function');
  await assert.rejects(api.checkAudioTempo('ffmpeg',
    fakeConverterOutput({ '-filters': 'TS tmix V->V\n.. volume A->A' })), /atempo|tempo/);
});

test('output rate is an optional 0.25–4 value on the 0.05 grid; off-grid, out-of-range and non-numbers are rejected', async () => {
  const { parseRecordingTimeline } = await timelineApi();
  for (const speed of [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.35, 3, 3.95, 4]) {
    assert.equal(parseRecordingTimeline({ ...timeline, speed }, 2600, false, [...events]).speed, speed);
  }
  assert.equal(parseRecordingTimeline(timeline, 2600, false, [...events]).speed, undefined);
  for (const speed of [0, -0.25, 0.24, 4.05, 4.1, 1.01, 0.33, 1.50001, 2.005, NaN, Infinity, -Infinity, '2', true, null, {}, [2]]) {
    assert.throws(() => parseRecordingTimeline({ ...timeline, speed }, 2600, false, [...events]), /速率/);
  }
});

test('the rate compresses or stretches the retained source time into whole output milliseconds', async () => {
  const { timelineDuration } = await timelineApi();
  assert.equal(timelineDuration(timeline), 1200);
  for (const [speed, expected] of [[4, 300], [2, 600], [1.5, 800], [1, 1200], [0.5, 2400], [0.25, 4800]] as const) {
    assert.equal(timelineDuration({ ...timeline, speed }), expected);
  }
  assert.equal(timelineDuration({ ...timeline, segments: [{ start: 0, end: 1000 }], speed: 3 }), 333);
  assert.equal(timelineDuration({ ...timeline, segments: [{ start: 0, end: 100 }], speed: 4 }), 25);
});

test('output-to-source mapping stretches every segment by the rate and still lands exactly on cut boundaries', async () => {
  const { timelineSourceTime } = await timelineApi();
  const fast = { ...timeline, speed: 2 };
  assert.equal(timelineSourceTime(fast, 0), 0);
  assert.equal(timelineSourceTime(fast, 100), 200);
  assert.equal(timelineSourceTime(fast, 299), 598);
  assert.equal(timelineSourceTime(fast, 300), 1600);
  assert.equal(timelineSourceTime(fast, 599), 2198);
  assert.equal(timelineSourceTime(fast, 600), 2200);
  assert.throws(() => timelineSourceTime(fast, 601));
  const slow = { ...timeline, speed: 0.5 };
  assert.equal(timelineSourceTime(slow, 600), 300);
  assert.equal(timelineSourceTime(slow, 1200), 1600);
  assert.equal(timelineSourceTime(slow, 1201), 1600.5);
  assert.equal(timelineSourceTime(slow, 2400), 2200);
});

test('the graph paces the concatenated timeline after every pre-concat effect clock and rate 1 is an exact no-op', async () => {
  const { recordingRenderGraph } = await renderApi();
  const base = { ...timeline, source: 'screen' as const, cursor: { visible: true, clicks: true, size: 20, color: '#ffd54a' },
    segments: [{ start: 1200, end: 1700 }, { start: 200, end: 700 }] };
  const off = recordingRenderGraph(video, [...events], base, true);
  assert.deepEqual(recordingRenderGraph(video, [...events], { ...base, speed: 1 }, true), off);
  const fast = recordingRenderGraph(video, [...events], { ...base, speed: 2 }, true);
  assert.equal(fast.seconds, 0.5);
  assert.match(fast.graph, /\[joined\]setpts=PTS\/2\[paced\]/);
  assert.match(fast.graph, /\[joinedAudio\]atempo=2\[pacedAudio\]/);
  assert.ok(fast.graph.indexOf('concat=') < fast.graph.indexOf('setpts=PTS/2'));
  assert.ok(fast.graph.indexOf('setpts=PTS/2') < fast.graph.indexOf('[paced]fps=30'));
  assert.ok(fast.graph.indexOf('atempo=2') < fast.graph.indexOf('[pacedAudio]anull'));
  assert.equal(fast.commands, off.commands);
  assert.equal(fast.graph.match(/atempo/g)?.length, 1);
});

test('atempo is decomposed into pitch-preserving 0.5–2 stages for every legal rate', async () => {
  const { recordingRenderGraph } = await renderApi();
  for (const [speed, chain] of [[4, 'atempo=2,atempo=2'], [3, 'atempo=2,atempo=1.5'], [2, 'atempo=2'],
    [1.5, 'atempo=1.5'], [0.75, 'atempo=0.75'], [0.5, 'atempo=0.5'], [0.35, 'atempo=0.5,atempo=0.7'], [0.25, 'atempo=0.5,atempo=0.5']] as const) {
    const result = recordingRenderGraph(video, [], { ...timeline, speed }, true);
    assert.ok(result.graph.includes(`[joinedAudio]${chain}[pacedAudio]`), `rate ${speed} audio chain`);
    assert.ok(result.graph.includes(`[joined]setpts=PTS/${speed}[paced]`), `rate ${speed} video pacing`);
  }
});

test('motion blur cut resets move onto the output clock while pre-concat cursor clocks stay in source time', async () => {
  const { recordingRenderGraph } = await renderApi();
  const cut = { ...timeline, motionBlur: 50, segments: [{ start: 0, end: 1000 }, { start: 1600, end: 2600 }] };
  for (const [speed, reset] of [[undefined, '1'], [2, '0.5'], [0.5, '2']] as const) {
    const commands = recordingRenderGraph(video, [], { ...cut, ...(speed === undefined ? {} : { speed }) }, false).motionCommands;
    assert.match(commands, new RegExp(`^${reset} tmix@motion weights '0 0 600';$`, 'm'), `rate ${speed} cut reset`);
  }
});

test('an explicit rate requires project v12, round-trips through the save gate and never rewrites older projects', async () => {
  const { parseRecordingTimeline, defaultRecordingTimeline } = await timelineApi();
  const { parseRecordingProject } = await import('../src/shared/recording-project.ts');
  const stored = parseRecordingProject(project);
  assert.equal(defaultRecordingTimeline(stored).speed, undefined);
  assert.equal(stored.version, 1);
  for (const speed of [0.25, 1, 4]) {
    const value = { ...timeline, speed };
    const edit = { ...project.edit, timeline: parseRecordingTimeline(value, 2600, false, []) };
    assert.equal(parseRecordingProject({ ...project, version: 12, edit }).edit.timeline?.speed, speed);
    assert.throws(() => parseRecordingProject({ ...project, version: 11, edit }), /版本/);
  }
  assert.throws(() => parseRecordingProject({ ...project, version: 12 }), /版本/);
});

test('actual rendering halves output time, frame count and audio envelope for rate 2 and quarters it for rate 4', async () => {
  const { RecordingRenderer } = await renderApi();
  const root = await mkdtemp(join(tmpdir(), 'easyshot-speed-render-'));
  try {
    const input = resolve('tests/fixtures/conversion.webm'), before = await readFile(input);
    const metadata = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-of', 'json', input])).stdout);
    const stream = metadata.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
    const paced = { ...timeline, segments: [{ start: 1200, end: 1700 }, { start: 200, end: 700 }] };
    const source = { source: input, video: { width: stream.width, height: stream.height, fps: 30 }, events: [], timeline: paced };
    for (const [speed, expected] of [[1, 1], [2, 0.5], [4, 0.25]] as const) {
      const output = join(root, `speed-${speed}.mp4`);
      await new RecordingRenderer(binary).render({ ...source, timeline: { ...paced, speed } }, output, 'mp4', () => {});
      const result = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', output])).stdout);
      assert.equal(result.streams.find((s: { codec_type: string }) => s.codec_type === 'video').codec_name, 'h264');
      assert.equal(result.streams.find((s: { codec_type: string }) => s.codec_type === 'audio').codec_name, 'aac');
      assert.ok(Math.abs(Number(result.format.duration) - expected) < 0.12, `rate ${speed} duration ${result.format.duration}`);
      const frames = Number(result.streams.find((s: { codec_type: string }) => s.codec_type === 'video').nb_read_frames);
      assert.ok(Math.abs(frames - expected * 30) <= 1, `rate ${speed} produced ${frames} frames`);
    }
    const slow = join(root, 'speed-half.mp4');
    await new RecordingRenderer(binary).render({ ...source, timeline: { ...paced, speed: 0.5 } }, slow, 'mp4', () => {});
    const half = JSON.parse((await exec(probe, ['-v', 'error', '-show_format', '-of', 'json', slow])).stdout);
    assert.ok(Math.abs(Number(half.format.duration) - 2) < 0.12);
    const local = join(root, 'speed-range.mp4');
    await new RecordingRenderer(binary).render({ ...source, timeline: { ...timeline, segments: [{ start: 0, end: 500 }, { start: 500, end: 1500, speed: 2 }, { start: 1500, end: 2000 }] } }, local, 'mp4', () => {});
    const localInfo = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', local])).stdout);
    assert.ok(Math.abs(Number(localInfo.format.duration) - 1.5) < 0.12, `local speed duration ${localInfo.format.duration}`);
    assert.ok(Math.abs(Number(localInfo.streams.find((stream: { codec_type: string }) => stream.codec_type === 'video').nb_read_frames) - 45) <= 1);
    assert.ok(Math.abs(Number(localInfo.streams.find((stream: { codec_type: string }) => stream.codec_type === 'audio').duration) - 1.5) < 0.12);
    assert.deepEqual(await readFile(input), before);
    await assert.rejects(new RecordingRenderer(binary).render({ ...source, timeline: { ...paced, speed: 4.05 } }, join(root, 'rejected.mp4'), 'mp4', () => {}), /速率/);
    assert.equal(existsSync(join(root, 'rejected.mp4')), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
