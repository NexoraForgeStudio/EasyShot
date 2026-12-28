import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { ffmpeg as binary, ffprobe as probe, h264Encoder } from './fixtures/media-engine.ts';
const exec = promisify(execFile);
async function api() {
  const path = new URL('../electron/recording-render.ts', import.meta.url);
  assert.ok(existsSync(path), 'real timeline renderer is missing');
  return import(path.href);
}
const timeline = {
  source: 'screen', segments: [{ start: 1200, end: 1700 }, { start: 200, end: 700 }],
  camera: { visible: false, x: 0.02, y: 0.65, width: 0.23, height: 0.32 },
  cursor: { visible: true, clicks: true, size: 20, color: '#ffd54a' },
} as const;
const events = [{ at: 100, type: 'pointer', x: 0.25, y: 0.5 }, { at: 200, type: 'click', x: 0.25, y: 0.5 }, { at: 1000, type: 'pointer-leave' }] as const;

test('bundled LGPL engine contains the actual timeline concatenation and effect filters', async () => {
  const result = (await exec(binary, ['-hide_banner', '-filters'])).stdout;
  for (const name of ['concat', 'overlay', 'drawbox', 'sendcmd', 'asplit', 'apad', 'tpad', 'anullsrc', 'anullsink', 'volume', 'afade', 'amix', 'adelay']) assert.match(result, new RegExp(`\\b${name}\\b`), `missing real ${name} filter`);
  const configuration = await exec(binary, ['-hide_banner', '-buildconf']);
  assert.doesNotMatch(configuration.stdout + configuration.stderr, /--enable-(?:gpl|nonfree)\b/);
  assert.match((await exec(binary, ['-hide_banner', '-decoders'])).stdout, /\bgif\b/, 'The runtime must decode GIF frames');
  // The minimal macOS recipe explicitly opts in to parsers; the Windows
  // upstream build enables them by default, so its buildconf has no such flag.
  if (process.platform === 'darwin') {
    assert.match(configuration.stdout + configuration.stderr, /--enable-parser='?[\w,]*\bgif\b/, 'GIF decoding must parse every encoded frame');
  }
});

test('render graph retains requested segment order and absolute event times, including offscreen cursor removal', async () => {
  const { recordingRenderGraph } = await api();
  const result = recordingRenderGraph({ width: 320, height: 180, fps: 30 }, [...events], timeline, true);
  assert.equal(result.seconds, 1);
  assert.match(result.graph, /concat=n=2:v=1:a=1/);
  assert.ok(result.graph.indexOf('start=1.2:end=1.7') < result.graph.indexOf('start=0.2:end=0.7'));
  assert.match(result.commands, /drawbox@cursor x 70/);
  assert.match(result.commands, /1 drawbox@cursor x -10000/);
  assert.doesNotMatch(result.graph + result.commands, /movie=|https?:|sourceId/);
});

test('voiceover on a source without audio bypasses the silent mixing track', async () => {
  const { recordingRenderGraph } = await api();
  const narrated = { ...timeline, segments: [{ start: 0, end: 1000 }], camera: { ...timeline.camera, visible: false }, cursor: { ...timeline.cursor, visible: false, clicks: false },
    audio: { volume: 1, muted: false, fadeIn: 0, fadeOut: 0, voiceover: { asset: { sha256: 'a'.repeat(64), durationMs: 1000 }, volume: 1, start: 0, offset: 0, fadeIn: 0, fadeOut: 0 } } } as const;
  const result = recordingRenderGraph({ width: 320, height: 180, fps: 30 }, [], narrated, false, { source: 0 });
  assert.match(result.graph, /\[voiceover\]anull\[audio\]/);
  assert.doesNotMatch(result.graph, /\[originalAudio\]\[voiceover\]amix/);
});

test('actual timeline rendering preserves H264/AAC duration, final frame count and original bytes; cancellation preserves prior output', async () => {
  const { RecordingRenderer } = await api();
  const root = await mkdtemp(join(tmpdir(), 'easyshot-timeline-render-'));
  try {
    const input = resolve('tests/fixtures/conversion.webm'), output = join(root, 'edited.mp4'), before = await readFile(input);
    const metadata = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-of', 'json', input])).stdout);
    const video = metadata.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
    const renderer = new RecordingRenderer(binary), progress: number[] = [];
    await renderer.render({ source: input, video: { width: video.width, height: video.height, fps: 30 }, events: [...events], timeline }, output, 'mp4', p => progress.push(p));
    const result = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', output])).stdout);
    assert.equal(result.streams.find((s: { codec_type: string }) => s.codec_type === 'video').codec_name, 'h264');
    assert.equal(result.streams.find((s: { codec_type: string }) => s.codec_type === 'audio').codec_name, 'aac');
    assert.ok(Math.abs(Number(result.format.duration) - 1) < 0.12);
    assert.equal(progress.at(-1), 1);assert.deepEqual(await readFile(input), before);
    await writeFile(output, 'keep existing output');
    const pending = renderer.render({ source: input, video: { width: video.width, height: video.height, fps: 30 }, events: [...events], timeline }, output, 'mp4', () => {});
    renderer.cancel();await assert.rejects(pending, /取消/);
    assert.equal(await readFile(output, 'utf8'), 'keep existing output');
    assert.deepEqual(await readdir(root), ['edited.mp4']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the real renderer retains all 64 minimum-length segments and exactly 192 video frames', async () => {
  const { RecordingRenderer } = await api(), root = await mkdtemp(join(tmpdir(), 'easyshot-64-segments-'));
  try {
    const source = join(root, 'long.mp4'), output = join(root, '64.mp4');
    await exec(binary, ['-v', 'error', '-stream_loop', '4', '-i', resolve('tests/fixtures/conversion.webm'), '-t', '7', '-c:v', h264Encoder, '-c:a', 'aac', source]);
    const metadata = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-of', 'json', source])).stdout);
    const video = metadata.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
    const input = { ...timeline, cursor: { ...timeline.cursor, visible: false, clicks: false }, segments: Array.from({ length: 64 }, (_, i) => ({ start: (63 - i) * 100, end: (64 - i) * 100 })) };
    const before = await readFile(source);
    await new RecordingRenderer(binary).render({ source, video: { width: video.width, height: video.height, fps: 30 }, events: [], timeline: input }, output, 'mp4', () => {});
    const result = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', output])).stdout);
    assert.equal(result.streams.find((s: { codec_type: string }) => s.codec_type === 'video').nb_read_frames, '192');
    assert.ok(Math.abs(Number(result.format.duration) - 6.4) < 0.08);
    assert.deepEqual(await readFile(source), before);
    const silent = join(root, 'silent.mp4'), silentOutput = join(root, 'silent-64.mp4');
    await exec(binary, ['-v', 'error', '-i', source, '-map', '0:v:0', '-c', 'copy', silent]);
    await new RecordingRenderer(binary).render({ source: silent, video: { width: video.width, height: video.height, fps: 30 }, events: [], timeline: input }, silentOutput, 'mp4', () => {});
    const silentResult = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', silentOutput])).stdout);
    assert.equal(silentResult.streams.length, 1);assert.equal(silentResult.streams[0].nb_read_frames, '192');
    assert.ok(Math.abs(Number(silentResult.format.duration) - 6.4) < 0.08);
    const lowRate = join(root, 'silent-15.mp4'), lowRateOutput = join(root, 'silent-15-64.mp4');
    await exec(binary, ['-v', 'error', '-i', source, '-vf', 'fps=15', '-an', '-c:v', h264Encoder, lowRate]);
    await new RecordingRenderer(binary).render({ source: lowRate, video: { width: video.width, height: video.height, fps: 15 }, events: [], timeline: input }, lowRateOutput, 'mp4', () => {});
    const lowRateResult = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', lowRateOutput])).stdout);
    assert.equal(lowRateResult.streams.length, 1);assert.equal(lowRateResult.streams[0].nb_read_frames, '96');
    assert.ok(Math.abs(Number(lowRateResult.format.duration) - 6.4) < 0.08);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('cancelling a genuinely running renderer and failed probing preserve the destination and clean private files', async () => {
  const { RecordingRenderer } = await api(), root = await mkdtemp(join(tmpdir(), 'easyshot-render-running-cancel-'));
  try {
    const source = resolve('tests/fixtures/conversion.webm'), output = join(root, 'keep.mp4'), broken = join(root, 'broken.webm');
    const metadata = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-of', 'json', source])).stdout);
    const video = metadata.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
    const renderer = new RecordingRenderer(binary), input = { source, video: { width: video.width, height: video.height, fps: 30 }, events: [...events], timeline };
    await writeFile(output, 'keep me');let sawProgress = false;
    await assert.rejects(renderer.render(input, output, 'mp4', fraction => { if (fraction < 1) { sawProgress = true;renderer.cancel(); } }), /取消/);
    assert.equal(sawProgress, true);assert.equal(await readFile(output, 'utf8'), 'keep me');
    await writeFile(broken, 'invalid video');
    await assert.rejects(renderer.render({ ...input, source: broken }, output, 'mp4', () => {}), /失败/);
    assert.equal(await readFile(output, 'utf8'), 'keep me');
    assert.deepEqual((await readdir(root)).sort(), ['broken.webm', 'keep.mp4']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
