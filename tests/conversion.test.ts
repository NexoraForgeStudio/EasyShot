import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MediaConverter, validateConvertedMp4, validateExport } from '../electron/conversion.ts';
import { ffmpeg, ffprobe } from './fixtures/media-engine.ts';

const exec = promisify(execFile);
const fixture = new URL('./fixtures/conversion.webm', import.meta.url);

test('Windows converted-output validation rejects header-only or packetless MP4s before publishing', () => {
  const video = { codec_name: 'h264', width: 1920, height: 1200, nb_read_packets: '30' };
  assert.doesNotThrow(() => validateConvertedMp4({ streams: [video] }));
  for (const invalid of [null, {}, { streams: [] }, { streams: [{ ...video, nb_read_packets: '0' }] },
    { streams: [{ ...video, nb_read_packets: 'N/A' }] }, { streams: [{ ...video, width: 0 }] }]) {
    assert.throws(() => validateConvertedMp4(invalid), /有效的视频轨道/);
  }
});

test('converter rejects untrusted capture clock hints before starting subprocesses', async () => {
  const converter = new MediaConverter('missing-engine');
  for (const fps of [0, -15, 15.1, 29.97, 120, NaN, Infinity]) {
    await assert.rejects(converter.convert('source.webm', 'output.mp4', { format: 'mp4' }, 2000, () => {}, fps), /原始录制帧率/);
  }
});

test('Windows self-recorded clock overrides container rate without altering source bytes', { skip: process.platform !== 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-conversion-clock-'));
  try {
    const source = join(root, 'source.webm'), output = join(root, 'output.mp4');
    await copyFile(fixture, source);
    const before = await readFile(source);
    await new MediaConverter(ffmpeg).convert(source, output, { format: 'mp4' }, 2000, () => {}, 15);
    const metadata = JSON.parse((await exec(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', output])).stdout);
    const video = metadata.streams.find((stream: any) => stream.codec_type === 'video');
    assert.equal(video.r_frame_rate, '15/1');
    assert.ok(Math.abs(Number(metadata.format.duration) - 2) < .15);
    assert.deepEqual(await readFile(source), before);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('validates format and exact GIF range limits before exporting', () => {
  assert.deepEqual(validateExport({ format: 'mp4' }, 120000), { format: 'mp4' });
  assert.deepEqual(validateExport({ format: 'gif', start: 60, duration: 60 }, 120000), { format: 'gif', start: 60, duration: 60 });
  for (const options of [{ format: 'avi' }, { format: 'gif', start: -1, duration: 1 }, { format: 'gif', start: 0, duration: 60.01 }, { format: 'gif', start: 119, duration: 2 }, { format: 'gif', start: NaN, duration: 1 }]) {
    assert.throws(() => validateExport(options, 120000), /无效|范围|60/);
  }
});

test('validates non-destructive MP4 trim ranges without silently ignoring partial or invalid ranges', () => {
  assert.deepEqual(validateExport({ format: 'mp4', start: 0.5, duration: 1 }, 2000), { format: 'mp4', start: 0.5, duration: 1 });
  for (const range of [{ start: -1, duration: 1 }, { start: 0 }, { duration: 1 }, { start: 1, duration: 2 }, { start: NaN, duration: 1 }, { start: 0, duration: 0 }]) {
    assert.throws(() => validateExport({ format: 'mp4', ...range }, 2000), /范围/);
  }
});

test('trimmed MP4 retains H264 AAC with bounded selected duration and unchanged source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-trim-'));
  try {
    const input = join(root, 'source.webm'), output = join(root, 'trimmed.mp4');
    await copyFile(fixture, input);
    const original = await readFile(input);
    await new MediaConverter(ffmpeg).convert(input, output, { format: 'mp4', start: 0.5, duration: 1 }, 2000, () => {});
    const metadata = JSON.parse((await exec(ffprobe, ['-v','error','-show_streams','-show_format','-of','json',output])).stdout);
    assert.ok(Math.abs(Number(metadata.format.duration) - 1) < 0.15, `selected duration, got ${metadata.format.duration}`);
    assert.equal(metadata.streams.find((s: { codec_type: string }) => s.codec_type === 'audio').codec_name, 'aac');
    assert.deepEqual(await readFile(input), original);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('converts real WebM to H264/AAC MP4 and bounded silent looping GIF', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-convert-'));
  try {
    const input = join(root, 'fixture.webm'), mp4 = join(root, 'output.mp4'), gif = join(root, 'output.gif');
    await copyFile(fixture, input);
    const converter = new MediaConverter(ffmpeg);
    const progress: number[] = [];
    await converter.convert(input, mp4, { format: 'mp4' }, 2000, p => progress.push(p));
    const video = await exec(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', mp4]);
    const metadata = JSON.parse(video.stdout);
    assert.equal(metadata.streams.find((s: { codec_type: string }) => s.codec_type === 'video').codec_name, 'h264');
    assert.equal(metadata.streams.find((s: { codec_type: string }) => s.codec_type === 'audio').codec_name, 'aac');
    assert.ok(Number(metadata.format.duration) >= 1.9);
    assert.equal(progress.at(-1), 1);
    await converter.convert(input, gif, { format: 'gif', start: 0.5, duration: 1 }, 2000, () => {});
    assert.equal((await readFile(gif)).subarray(0, 6).toString(), 'GIF89a');
    const gifInfo = JSON.parse((await exec(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', gif])).stdout);
    assert.equal(gifInfo.streams.length, 1);
    assert.equal(gifInfo.streams[0].codec_name, 'gif');
    assert.equal(Number(gifInfo.streams[0].nb_frames), 12);
    assert.equal(gifInfo.streams[0].width, 960);
    assert.ok(gifInfo.streams[0].height <= 960);
    assert.ok(Math.abs(Number(gifInfo.format.duration) - 1) < 0.12);
    assert.ok((await readFile(gif)).includes(Buffer.from('NETSCAPE2.0')));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('conversion failure and cancellation preserve existing output and remove temporary files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-convert-fail-'));
  try {
    const input = join(root, 'broken.webm'), output = join(root, 'keep.mp4');
    await writeFile(input, 'invalid video'); await writeFile(output, 'keep me');
    const converter = new MediaConverter(ffmpeg);
    await assert.rejects(converter.convert(input, output, { format: 'mp4' }, 1000, () => {}), /转换失败/);
    assert.equal(await readFile(output, 'utf8'), 'keep me');
    const valid = join(root, 'valid.webm');
    await copyFile(fixture, valid);
    const pending = converter.convert(valid, output, { format: 'mp4' }, 2000, () => {});
    await assert.rejects(converter.convert(valid, join(root, 'other.mp4'), { format: 'mp4' }, 2000, () => {}), /进行/);
    converter.cancel();
    await assert.rejects(pending, /取消/);
    assert.equal(await readFile(output, 'utf8'), 'keep me');
    assert.deepEqual((await readdir(root)).sort(), ['broken.webm', 'keep.mp4', 'valid.webm']);
    await assert.rejects(converter.convert(valid, valid, { format: 'mp4' }, 2000, () => {}), /原始/);
    await converter.convert(valid, join(root, 'reused.mp4'), { format: 'mp4' }, 2000, () => {});
  } finally { await rm(root, { recursive: true, force: true }); }
});
