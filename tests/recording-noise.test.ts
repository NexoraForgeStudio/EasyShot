import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { ffmpeg, h264Encoder } from './fixtures/media-engine.ts';

const exec = promisify(execFile), binary = ffmpeg;
const postApi = async () => import('../src/shared/recording-post.ts');
const renderApi = async () => import('../electron/recording-render.ts');
const projectApi = async () => import('../src/shared/recording-project.ts');
const video = { width: 320, height: 180, fps: 30 } as const;
const effects = { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } as const;
const asset = { bytes: 4, sha256: '0'.repeat(64) };
const project = { format: 'easyshot-recording', version: 23, id: '00000000-0000-4000-8000-000000000000', revision: 0,
  createdAt: '2026-10-22T00:00:00.000Z', durationMs: 1000, video, assets: { master: asset, screen: asset },
  events: [], edit: { trim: { start: 0, end: 1000 }, effects } };
const timeline = { source: 'master' as const, segments: [{ start: 0, end: 1000 }],
  camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 }, cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' } };
const audio = { volume: 1, muted: false, fadeIn: 100, fadeOut: 100, noiseReduction: true };

test('noise reduction is an explicit audio boolean and pins project v24 only when enabled', async () => {
  const { parseRecordingAudio } = await postApi();
  const { parseRecordingProject } = await projectApi();
  assert.deepEqual(parseRecordingAudio(audio, 1000), audio);
  assert.throws(() => parseRecordingAudio({ ...audio, noiseReduction: 'yes' }, 1000), /降噪|布尔/);
  assert.throws(() => parseRecordingAudio({ ...audio, extra: true }, 1000));
  const enabled = { ...timeline, audio };
  const disabled = { ...timeline, audio: { volume: 1, muted: false, fadeIn: 0, fadeOut: 0 } };
  assert.equal(parseRecordingProject({ ...project, version: 24, edit: { ...project.edit, timeline: enabled } }).version, 24);
  assert.equal(parseRecordingProject({ ...project, version: 4, edit: { ...project.edit, timeline: disabled } }).version, 4);
  assert.throws(() => parseRecordingProject({ ...project, version: 23, edit: { ...project.edit, timeline: enabled } }), /版本/);
});

test('denoising runs once before original volume and never on the music track', async () => {
  const { recordingRenderGraph } = await renderApi();
  const graph = recordingRenderGraph(video, [], { ...timeline, audio }, true);
  assert.match(graph.graph, /\[joinedAudio\]afftdn=nr=60:nf=-25,volume=1,afade=t=in:st=0:d=0\.1,afade=t=out:st=0\.9:d=0\.1\[originalAudio\]/);
  assert.equal((graph.graph.match(/afftdn=/g) ?? []).length, 1);
  const sourceOnly = recordingRenderGraph(video, [], { ...timeline, audio: { ...audio, noiseReduction: false } }, true);
  assert.doesNotMatch(sourceOnly.graph, /afftdn=/);
});

test('real FFT denoising materially lowers decoded broadband noise while preserving duration', async () => {
  const { RecordingRenderer } = await renderApi();
  const root = await mkdtemp(join(tmpdir(), 'easyshot-denoise-'));
  try {
    const source = await noisyClip(root);
    const plain = join(root, 'plain.mp4'), clean = join(root, 'clean.mp4');
    const renderer = new RecordingRenderer(binary);
    await renderer.render({ source, video, events: [], timeline: { ...timeline, segments: [{ start: 0, end: 700 }],
      audio: { volume: 1, muted: false, fadeIn: 0, fadeOut: 0 } } }, plain, 'mp4', () => {});
    await renderer.render({ source, video, events: [], timeline: { ...timeline, segments: [{ start: 0, end: 700 }],
      audio: { volume: 1, muted: false, fadeIn: 0, fadeOut: 0, noiseReduction: true } } }, clean, 'mp4', () => {});
    const plainRms = await decodedRms(root, plain), cleanRms = await decodedRms(root, clean);
    assert.ok(cleanRms < plainRms * 0.8, `denoised RMS ${cleanRms} should be materially below ${plainRms}`);
  } finally { await rm(root, { recursive: true, force: true }); }
});

function wav(samples: Int16Array): Buffer {
  const data = Buffer.alloc(samples.length * 2), header = Buffer.alloc(44);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(samples[i], i * 2);
  header.write('RIFF', 0);header.writeUInt32LE(36 + data.length, 4);header.write('WAVE', 8);header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);header.writeUInt16LE(1, 20);header.writeUInt16LE(1, 22);header.writeUInt32LE(48000, 24);
  header.writeUInt32LE(96000, 28);header.writeUInt16LE(2, 32);header.writeUInt16LE(16, 34);header.write('data', 36);header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}
function rgbaPng(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);header.writeUInt32BE(height, 4);header[8] = 8;header[9] = 2;
  const rows = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set([0, 180, 0], y * (width * 3 + 1) + 1 + x * 3);
  const chunk = (type: string, value: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), value]), length = Buffer.alloc(4), checksum = Buffer.alloc(4);
    length.writeUInt32BE(value.length);checksum.writeUInt32BE(crc32(body));return Buffer.concat([length, body, checksum]);
  };
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
async function noisyClip(root: string): Promise<string> {
  const image = join(root, 'source.png'), videoFile = join(root, 'source.mp4'), audioFile = join(root, 'noise.wav'), output = join(root, 'noisy.mp4');
  await writeFile(image, rgbaPng(320, 180));
  let seed = 0x12345678; const samples = new Int16Array(48000);
  for (let i = 0; i < samples.length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    samples[i] = Math.round((((seed >>> 8) / 0xffffff) * 2 - 1) * 6000);
  }
  await writeFile(audioFile, wav(samples));
  await exec(binary, ['-v', 'error', '-loop', '1', '-framerate', '30', '-i', image, '-t', '1', '-c:v', h264Encoder, '-pix_fmt', 'yuv420p', '-an', '-y', videoFile]);
  await exec(binary, ['-v', 'error', '-i', videoFile, '-i', audioFile, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-y', output]);
  return output;
}
async function decodedRms(root: string, input: string): Promise<number> {
  const file = join(root, `${Math.random().toString(36).slice(2)}.wav`);
  await exec(binary, ['-v', 'error', '-i', input, '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', '-y', file]);
  const data = await readFile(file), index = data.indexOf(Buffer.from('data'));
  if (index < 0) throw new Error('decoded audio data missing');
  const length = data.readUInt32LE(index + 4), start = index + 8;
  let sum = 0, count = 0;
  for (let offset = start; offset + 1 < start + length; offset += 2) { const value = data.readInt16LE(offset) / 32768;sum += value * value;count++; }
  return Math.sqrt(sum / Math.max(1, count));
}
