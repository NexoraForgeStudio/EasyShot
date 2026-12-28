import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { ffmpeg, ffprobe, h264Encoder } from './fixtures/media-engine.ts';

const exec = promisify(execFile), binary = ffmpeg, probe = ffprobe;
async function renderApi() {
  const path = new URL('../electron/recording-render.ts', import.meta.url);
  assert.ok(existsSync(path), 'real compound renderer is missing');
  return import(path.href);
}
const timelineApi = async () => import('../src/shared/recording-timeline.ts');
const camera = { visible: false, x: 0.02, y: 0.65, width: 0.23, height: 0.32 } as const;
const cursor = { visible: false, clicks: false, size: 20, color: '#ffd54a' } as const;
const timeline = (segments: { start: number; end: number }[], extra: Record<string, unknown> = {}) => ({ source: 'master' as const, segments, camera, cursor, ...extra });

test('compound cuts map absolute timeline instants onto each pinned member clock without splitting order', async () => {
  const { recordingCompoundCuts } = await timelineApi();
  assert.deepEqual(recordingCompoundCuts([1000, 1500], [{ start: 0, end: 500 }, { start: 1200, end: 2200 }]),
    [[{ member: 0, start: 0, end: 500 }], [{ member: 1, start: 200, end: 1200 }]]);
  assert.deepEqual(recordingCompoundCuts([1000, 1500], [{ start: 800, end: 1200 }]),
    [[{ member: 0, start: 800, end: 1000 }], [{ member: 1, start: 0, end: 200 }]], 'one cut may cross a member boundary');
  assert.deepEqual(recordingCompoundCuts([1000, 1500], [{ start: 1100, end: 1200 }]), [[], [{ member: 1, start: 100, end: 200 }]]);
  assert.deepEqual(recordingCompoundCuts([1000, 1500], [{ start: 2600, end: 2700 }]), [[], []], 'out-of-range cuts map nowhere');
});

test('the compound branch budget sums every member cut across cycles and requires disjoint, frame-sized cuts', async () => {
  const { assertRecordingCompoundBranches } = await timelineApi();
  const cuts = Array.from({ length: 64 }, (_, index) => ({ start: index * 100, end: (index + 1) * 100 }));
  assert.doesNotThrow(() => assertRecordingCompoundBranches([3200, 3200], { segments: cuts }, 30), '64 mapped cuts stay at the branch ceiling');
  assert.throws(() => assertRecordingCompoundBranches([3200, 3200], { segments: cuts, repeat: 2 }, 30), /64 个片段 × 2 次循环 = 128 条渲染分支.*最多 64 条/);
  assert.throws(() => assertRecordingCompoundBranches([1000, 1000], { segments: [{ start: 300, end: 600 }, { start: 100, end: 400 }] }, 30), /不能重叠/);
  assert.doesNotThrow(() => assertRecordingCompoundBranches([1000], { segments: [{ start: 0, end: 20 }] }, 30), '20 ms still rounds to one frame at 30 fps');
  assert.throws(() => assertRecordingCompoundBranches([1000], { segments: [{ start: 0, end: 10 }] }, 30), /不足一帧/);
  assert.throws(() => assertRecordingCompoundBranches([1000], { segments: [{ start: 995, end: 1000 }] }, 15), /不足一帧/, 'a sub-frame tail cut is refused');
});

test('the compound graph normalizes every member before joining cycle-major in pinned order', async () => {
  const { recordingCompoundGraph } = await renderApi();
  const graph = recordingCompoundGraph({ width: 320, height: 180, fps: 30 },
    [{ durationMs: 1000, video: { width: 640, height: 360, fps: 30 }, audio: true, channels: 2 },
      { durationMs: 1500, video: { width: 320, height: 240, fps: 15 }, audio: false }],
    timeline([{ start: 0, end: 500 }, { start: 1200, end: 2200 }], { repeat: 2 }), true);
  for (const input of [0, 1]) {
    assert.match(graph.graph, new RegExp(`\\[${input}:v:0\\]setpts=PTS-STARTPTS,fps=30,scale=w=320:h=180:force_original_aspect_ratio=decrease,pad=w=320:h=180:x=\\(ow-iw\\)/2:y=\\(oh-ih\\)/2:color=black,setsar=1,format=yuv420p\\[compound${input}\\]`));
  }
  assert.match(graph.graph, /trim=start=0:end=0.5,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=1,fps=30,trim=end_frame=15/);
  assert.match(graph.graph, /trim=start=0.2:end=1.2,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=1,fps=30,trim=end_frame=30/);
  assert.match(graph.graph, /anullsrc=r=48000:cl=stereo,atrim=end=1,asetpts=PTS-STARTPTS\[compound1sa\d_\d\]/);
  assert.match(graph.graph, /\[compound0s0_0\]\[compound0sa0_0\]\[compound1s0_0\]\[compound1sa0_0\]\[compound0s1_0\]\[compound0sa1_0\]\[compound1s1_0\]\[compound1sa1_0\]concat=n=4:v=1:a=1\[compoundJoined\]\[compoundAudio\]/,
    'the outer join replays A then B for each cycle');
  assert.equal(graph.seconds, 3, 'two cycles of 15 + 30 frames at 30 fps');
  assert.match(graph.graph, /\[compoundAudio\]anull\[originalAudio\]/);
});

test('a silent compound keeps the video-only join and a one-member compound reproduces the single-source graph byte for byte', async () => {
  const { recordingCompoundGraph, recordingRenderGraph } = await renderApi();
  const video = { width: 320, height: 180, fps: 30 } as const, cuts = timeline([{ start: 0, end: 600 }, { start: 1200, end: 1800 }]);
  const silent = recordingCompoundGraph(video, [{ durationMs: 1000, video: { width: 160, height: 90, fps: 15 }, audio: false },
    { durationMs: 1500, video: { width: 320, height: 180, fps: 30 }, audio: false }], cuts, false);
  assert.doesNotMatch(silent.graph, /anullsrc|compoundAudio|:a:/);
  assert.match(silent.graph, /concat=n=2:v=1:a=0\[compoundJoined\]/);
  const single = recordingCompoundGraph(video, [{ durationMs: 3000, video, audio: true }], cuts, true);
  const direct = recordingRenderGraph(video, [], cuts, true);
  assert.equal(single.graph, direct.graph);
  assert.equal(single.commands, direct.commands);
  assert.equal(single.seconds, direct.seconds);
  const resampled = recordingCompoundGraph(video, [{ durationMs: 3000, video: { width: 320, height: 180, fps: 15 }, audio: false }], cuts, false);
  assert.notEqual(resampled.graph, recordingRenderGraph({ width: 320, height: 180, fps: 15 }, [], cuts, false).graph, 'a different member frame grid is normalized, not delegated');
});

test('a compound reverse is charged against the compound canvas, not its members, and rejects uses beyond the 2 GiB hold', async () => {
  const { recordingCompoundGraph } = await renderApi();
  const { assertRecordingReverseFits } = await timelineApi();
  const reversed = (end: number) => timeline([{ start: 0, end }], { reverse: true });
  const uhdMember = { durationMs: 23_000, video: { width: 3840, height: 2160, fps: 30 }, audio: false };
  assert.throws(() => assertRecordingReverseFits({ width: 3840, height: 2160, fps: 30 }, reversed(23_000)), /反向播放/);
  assert.doesNotThrow(() => recordingCompoundGraph({ width: 1920, height: 1080, fps: 30 }, [uhdMember], reversed(23_000), false),
    'the joined 1080p stream is held, so 23 s still fits');
  assert.throws(() => recordingCompoundGraph({ width: 1920, height: 1080, fps: 30 }, [{ ...uhdMember, durationMs: 42_000 }], reversed(42_000), false), /反向播放.*MB/);
});

test('compound parsing accepts exactly the measured member cap and refuses one more', async () => {
  const { parseRecordingProject } = await import('../src/shared/recording-project.ts');
  const { MAX_COMPOUND_MEMBERS } = await timelineApi();
  const pin = () => ({ id: randomUUID(), role: 'master', durationMs: 1000, bytes: 8, sha256: 'a'.repeat(64) });
  const manifest = (count: number) => {
    const sources = Array.from({ length: count }, pin), durationMs = count * 1000;
    return { format: 'easyshot-recording', version: 17, id: randomUUID(), revision: 0, createdAt: '2026-10-22T00:00:00.000Z', durationMs,
      video: { width: 320, height: 180, fps: 30 }, sources, events: [], edit: { trim: { start: 0, end: durationMs },
        effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } } };
  };
  assert.equal(parseRecordingProject(manifest(MAX_COMPOUND_MEMBERS)).sources?.length, MAX_COMPOUND_MEMBERS);
  assert.throws(() => parseRecordingProject(manifest(MAX_COMPOUND_MEMBERS + 1)), new RegExp(`最多合并 ${MAX_COMPOUND_MEMBERS} 条录屏`));
});

function png(width: number, height: number, color: [number, number, number]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set(color, y * (width * 3 + 1) + 1 + x * 3);
  const chunk = (type: string, value: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), value]), length = Buffer.alloc(4), checksum = Buffer.alloc(4);
    length.writeUInt32BE(value.length); checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
async function clip(root: string, name: string, options: { width: number; height: number; fps: number; duration: number; color: [number, number, number]; audio: boolean }) {
  const image = join(root, `${name}.png`), output = join(root, `${name}.mp4`);
  await writeFile(image, png(options.width, options.height, options.color));
  const args = ['-hide_banner', '-loglevel', 'error', '-loop', '1', '-framerate', String(options.fps), '-i', image];
  if (options.audio) {
    const tone = join(root, 'tone.wav');
    if (!existsSync(tone)) await writeFile(tone, toneWav(options.duration));
    args.push('-i', tone);
  }
  args.push('-t', String(options.duration), '-map', '0:v:0');
  if (options.audio) args.push('-map', '1:a:0', '-c:a', 'aac', '-b:a', '96k');
  else args.push('-an');
  args.push('-r', String(options.fps), '-c:v', h264Encoder, '-pix_fmt', 'yuv420p', '-y', output);
  await exec(binary, args);
  return output;
}
function toneWav(seconds: number, frequency = 440): Buffer {
  const rate = 48000, count = Math.round(seconds * rate), data = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i++) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * frequency * i / rate) * 0.2 * 32767), i * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}
async function audioRms(root: string, file: string, at: number) {
  const output = join(root, 'audio.wav');
  await exec(binary, ['-v', 'error', '-i', file, '-map', '0:a:0', '-c:a', 'pcm_s16le', '-f', 'wav', '-y', output]);
  const bytes = await readFile(output);
  const channels = bytes.readUInt16LE(22), rate = bytes.readUInt32LE(24), start = bytes.indexOf('data', 12) + 8;
  assert.equal(channels, 2); assert.equal(rate, 48000);
  const begin = Math.floor(at * rate) * channels, end = begin + Math.floor(0.1 * rate) * channels;
  let sum = 0;
  for (let index = begin; index < end; index++) { const value = bytes.readInt16LE(start + index * 2) / 32768;sum += value * value; }
  return Math.sqrt(sum / (end - begin));
}
test('a real two-member compound renders in cycle-major order with mixed audio and untouched sources', async () => {
  const { RecordingRenderer } = await renderApi(), root = await mkdtemp(join(tmpdir(), 'easyshot-compound-render-'));
  try {
    const first = await clip(root, 'first', { width: 320, height: 180, fps: 30, duration: 1, color: [255, 0, 0], audio: true });
    const second = await clip(root, 'second', { width: 480, height: 360, fps: 15, duration: 0.8, color: [0, 255, 0], audio: false });
    const before = await Promise.all([readFile(first), readFile(second)]), output = join(root, 'compound.mp4');
    const input = {
      members: [{ source: first, durationMs: 1000, video: { width: 320, height: 180, fps: 30 } },
        { source: second, durationMs: 800, video: { width: 480, height: 360, fps: 15 } }],
      video: { width: 320, height: 180, fps: 30 }, events: [],
      timeline: timeline([{ start: 0, end: 500 }, { start: 1200, end: 1800 }], { repeat: 2 }),
    };
    const renderer = new RecordingRenderer(binary);
    await renderer.render(input, output, 'mp4', () => {});
    const result = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', output])).stdout);
    const video = result.streams.find((stream: { codec_type: string }) => stream.codec_type === 'video');
    assert.equal(video.codec_name, 'h264'); assert.equal(video.width, 320); assert.equal(video.height, 180);
    assert.equal(video.nb_read_frames, '66', 'two cycles of 15 + 18 frames');
    assert.ok(Math.abs(Number(result.format.duration) - 2.2) < 0.08);
    assert.ok(result.streams.some((stream: { codec_type: string }) => stream.codec_type === 'audio'), 'the silent member is padded with silence');
    // The first member carries a tone and the second is silent; the cycle-major order is audible.
    assert.ok(await audioRms(root, output, 0.1) > 0.05);
    assert.ok(await audioRms(root, output, 0.6) < 0.001);
    assert.ok(await audioRms(root, output, 1.2) > 0.05, 'the second cycle restarts with the audible member');
    assert.ok(await audioRms(root, output, 1.7) < 0.001);
    assert.deepEqual(await readFile(first), before[0]); assert.deepEqual(await readFile(second), before[1]);
    await assert.rejects(renderer.render(input, first, 'mp4', () => {}), /不能覆盖原始录制素材/);
    await assert.rejects(renderer.render({ ...input, source: first }, output, 'mp4', () => {}), /素材源/);
    await assert.rejects(renderer.render({ ...input, members: [{ ...input.members[0], video: { width: 640, height: 360, fps: 30 } }] }, join(root, 'bad.mp4'), 'mp4', () => {}), /尺寸/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('compound picture and sound follow the edit clock after member reordering',async()=>{
  const { recordingCompoundGraph }=await renderApi();
  const { defaultRecordingComposition }=await import('../src/shared/recording-composition.ts');
  const video={width:320,height:180,fps:30 as const}, member={video,durationMs:2000,audio:false};
  const composition=defaultRecordingComposition(video);
  composition.zooms.push({start:2000,end:4000,x:.6,y:.4,scale:1.4,transition:500,follow:false,cinematic:true});
  const track={asset:{sha256:'a'.repeat(64),bytes:5000,name:'audio.wav',durationMs:3000},start:0,offset:0,volume:.4,fadeIn:0,fadeOut:0};
  const audio={volume:1,muted:false,fadeIn:0,fadeOut:0,music:track,voiceover:track};
  const result=recordingCompoundGraph(video,[member,member],timeline([{start:2000,end:4000},{start:0,end:1000}],{composition,audio}),false);
  assert.match(result.graph,/\[2:a:0\]atrim/);
  assert.match(result.graph,/\[3:a:0\]atrim/);
  assert.match(result.graph,/amix=inputs=3/);
  assert.match(result.graph,/sendcmd=f=events.txt,crop@zoom/);
  assert.match(result.commands,/crop@zoom w 2\d\d/);
  assert.ok(result.commands.split('\n').every((s:string)=>Number(s.split(' ')[0])<=2));
});

test('compound audio retains stream offsets and grades the joined picture',async()=>{
  const {recordingCompoundGraph}=await renderApi();
  const video={width:320,height:180,fps:30 as const};
  const members=[.378,-.15].map(offset=>({video,offset,durationMs:3000,audio:true}));
  const {graph}=recordingCompoundGraph(video,members,timeline([{start:0,end:6000}],{
    adjust:{opacity:100,contrast:5,brightness:0,hue:0,saturation:0}
  }),true);
  for(const member of members) assert.ok(graph.includes('PTS-STARTPTS+('+member.offset+')/TB,aresample=async=1000:first_pts=0'));
  assert.match(graph,/joinedGraded/);
});
