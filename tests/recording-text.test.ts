import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

import { ffmpeg as binary, ffprobe as probe, h264Encoder } from './fixtures/media-engine.ts';
const exec = promisify(execFile);
async function renderApi() {
  const path = new URL('../electron/recording-render.ts', import.meta.url);
  assert.ok(existsSync(path), 'timeline renderer is missing');
  return import(path.href);
}
const textApi = async () => import('../src/shared/recording-text.ts');
const timelineApi = async () => import('../src/shared/recording-timeline.ts');
const projectApi = async () => import('../src/shared/recording-project.ts');

const video = { width: 320, height: 180, fps: 30 } as const;
const effects = { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } as const;
const asset = { bytes: 4, sha256: '0'.repeat(64) };
const project = { format: 'easyshot-recording', version: 1, id: '00000000-0000-4000-8000-000000000000', revision: 0,
  createdAt: '2026-10-21T00:00:00.000Z', durationMs: 1000, video, assets: { master: asset, screen: asset },
  events: [], edit: { trim: { start: 0, end: 1000 }, effects } };
const timeline = { source: 'master' as const, segments: [{ start: 0, end: 1000 }],
  camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 }, cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' } };
const layer = () => ({ id: 'a1', text: '你好 world', start: 100, end: 400, x: 0.5, y: 0.5, size: 48, opacity: 100,
  font: 'sans', weight: 'bold', italic: false, align: 'center', color: '#ffffff', background: '#000000' });
const sprite = { png: Buffer.from([137, 80, 78, 71]), width: 40, height: 20 };

test('caption layers round-trip through the strict parser and every malformed field is refused', async () => {
  const { parseRecordingTextLayer, parseRecordingTextLayers, MAX_RECORDING_TEXT_LAYERS } = await textApi();
  const parsed = parseRecordingTextLayer(layer(), 1000);
  assert.deepEqual(parsed, { ...layer(), color: '#ffffff', background: '#000000' });
  assert.deepEqual(parseRecordingTextLayers([layer()], 1000), [parsed]);
  const bad: [unknown, RegExp][] = [
    [{ ...layer(), outline:{width:0,color:'#000000'} }, /1 至 24/],
    [{ ...layer(), outline:{width:3,color:'blue'} }, /颜色/],
    [{ ...layer(), backgroundOpacity:120 }, /0 至 100/],
    [{ ...layer(), extra: 1 }, /无效字段/],
    [{ ...layer(), x: 0.555 }, /整数百分比/],
    [{ ...layer(), x: -0.01 }, /整数百分比/],
    [{ ...layer(), size: 4 }, /8 至 512/],
    [{ ...layer(), size: 513 }, /8 至 512/],
    [{ ...layer(), opacity: 0 }, /1 至 100/],
    [{ ...layer(), opacity: 101 }, /1 至 100/],
    [{ ...layer(), font: 'script' }, /字体/],
    [{ ...layer(), weight: 'heavy' }, /粗细/],
    [{ ...layer(), align: 'justify' }, /对齐/],
    [{ ...layer(), color: '#ffff' }, /颜色/],
    [{ ...layer(), text: '' }, /1–200 个字符/],
    [{ ...layer(), text: 'x'.repeat(201) }, /1–200 个字符/],
    [{ ...layer(), text: 'a\tb' }, /控制字符/],
    [{ ...layer(), text: 'a\nb\nc\nd\ne\nf\ng\nh\ni' }, /最多 8 行/],
    [{ ...layer(), text: 'a\n'.repeat(9).slice(0, -1) }, /最多 8 行/],
    [{ ...layer(), start: 500, end: 400 }, /至少显示 100 毫秒/],
    [{ ...layer(), start: 350, end: 400 }, /至少显示 100 毫秒/],
    [{ ...layer(), end: 1001 }, /1000/],
    [{ ...layer(), start: -1 }, /0 至 1000/],
    [{ ...layer(), id: 'has spaces' }, /标识无效/],
    [{ ...layer(), italic: 'yes' }, /斜体/],
  ];
  for (const [value, message] of bad) assert.throws(() => parseRecordingTextLayer(value, 1000), message);
  assert.deepEqual(parseRecordingTextLayers([layer(), { ...layer(), id: 'a2', start: 500, end: 700 }], 1000).map(entry => entry.id), ['a1', 'a2']);
  assert.throws(() => parseRecordingTextLayers([layer(), layer()], 1000), /标识不能重复/);
  assert.throws(() => parseRecordingTextLayers(Array.from({ length: MAX_RECORDING_TEXT_LAYERS + 1 }, (_, index) => ({ ...layer(), id: `x${index}`, start: index, end: index + 100 })), 100000), new RegExp(`最多保留 ${MAX_RECORDING_TEXT_LAYERS} 段文字`));
  assert.throws(() => parseRecordingTextLayers([], 1000), /最多保留/);
});

test('anchors are whole percents and the overlay expression uses the picture size on the output clock', async () => {
  const { recordingTextPosition, recordingTextSeconds, recordingTextOverlayStage, recordingTextPlacement } = await textApi();
  assert.deepEqual(recordingTextPlacement('left', 'top'), { x: 0.05, y: 0.1, align: 'left' });
  assert.deepEqual(recordingTextPlacement('right', 'bottom'), { x: 0.95, y: 0.9, align: 'right' });
  assert.deepEqual(recordingTextPosition({ ...layer(), align: 'left' }), { x: 'main_w*50/100', y: 'main_h*50/100-h/2' });
  assert.deepEqual(recordingTextPosition(layer()), { x: 'main_w*50/100-w/2', y: 'main_h*50/100-h/2' });
  assert.deepEqual(recordingTextPosition({ ...layer(), align: 'right' }), { x: 'main_w*50/100-w', y: 'main_h*50/100-h/2' });
  assert.equal(recordingTextSeconds(100), '0.100');
  assert.equal(recordingTextOverlayStage(layer(), 0, 1, 'joined', 1000),
    `[joined][1:v:0]overlay=x='main_w*50/100-w/2':y='main_h*50/100-h/2':eval=frame:format=auto:eof_action=pass:enable='gte(t,0.100)*lt(t,0.400)'[text0]`);
  assert.throws(() => recordingTextOverlayStage(layer(), 0, 1, 'joined', 300), /0 至 300/);
});

test('greedy wrap breaks long runs one character at a time and keeps explicit newlines', async () => {
  const { recordingTextLines } = await textApi();
  const measure = (line: string) => line.length;
  assert.deepEqual(recordingTextLines('ab cd', 3, measure), ['ab c', 'd'], 'an over-long token is filled greedily and split one character at a time');
  assert.deepEqual(recordingTextLines('中文测试', 2, measure), ['中文', '测试']);
  assert.deepEqual(recordingTextLines('a\nb', 10, measure), ['a', 'b']);
  assert.deepEqual(recordingTextLines('hi', 10, measure), ['hi']);
});

test('captions pin the project at v20 and their bounds follow the output length, not the source', async () => {
  const { parseRecordingTimeline } = await timelineApi();
  const { parseRecordingProject } = await projectApi();
  const texts = [layer()];
  const edit = { ...project.edit, timeline: parseRecordingTimeline({ ...timeline, texts }, 1000, false, []) };
  const saved = parseRecordingProject({ ...project, version: 20, edit });
  assert.equal(saved.version, 20);
  assert.deepEqual(saved.edit.timeline?.texts, texts);
  assert.throws(() => parseRecordingProject({ ...project, version: 19, edit }), /版本/);
  assert.throws(() => parseRecordingProject({ ...project, version: 20 }), /版本/);
  // A speed change shrinks the output clock, so captions that no longer fit are refused at parse time.
  assert.throws(() => parseRecordingTimeline({ ...timeline, speed: 4, texts }, 1000, false, []), /0 至 250/);
  assert.doesNotThrow(() => parseRecordingTimeline({ ...timeline, speed: 4, texts: [{ ...layer(), end: 250 }] }, 1000, false, []));
});

test('the graph chains captions after pacing and feeds both the framed and padded branches', async () => {
  const { recordingRenderGraph } = await renderApi();
  const { defaultRecordingComposition } = await import('../src/shared/recording-composition.ts');
  const plain = recordingRenderGraph(video, [], { ...timeline, texts: [layer()] }, false, { source: 2, music: 2 }, undefined, { texts: [sprite] });
  assert.match(plain.graph, /\[joined\]\[1:v:0\]overlay=x='main_w\*50\/100-w\/2':y='main_h\*50\/100-h\/2':eval=frame:format=auto:eof_action=pass:enable='gte\(t,0\.100\)\*lt\(t,0\.400\)'\[text0\]/);
  assert.match(plain.graph, /\[text0\]fps=30,pad=ceil\(iw\/2\)\*2:ceil\(ih\/2\)\*2\[video\]/);
  const paced = recordingRenderGraph(video, [], { ...timeline, speed: 2, texts: [{ ...layer(), start: 0, end: 500 }] }, false, { source: 2, music: 2 }, undefined, { texts: [sprite] });
  assert.match(paced.graph, /\[paced\]\[1:v:0\]overlay=x='main_w\*50\/100-w\/2':y='main_h\*50\/100-h\/2'/, 'captions join after speed pacing');
  const framed = recordingRenderGraph(video, [], { ...timeline, texts: [layer()],
    composition: { ...defaultRecordingComposition(video), enabled: true } }, false, { source: 2, music: 2 }, undefined, { texts: [sprite] });
  assert.match(framed.graph, /\[joined\]\[3:v:0\]overlay=x='main_w\*50\/100-w\/2':y='main_h\*50\/100-h\/2'/, 'background and mask hold inputs 1–2, captions start at 3');
  assert.match(framed.graph, /\[text0\]fps=30,scale=w=\d+:h=\d+,setsar=1,format=rgba\[foreground\]/);
  assert.throws(() => recordingRenderGraph(video, [], { ...timeline, texts: [layer()] }, false), /精灵图渲染器不可用/);
  assert.throws(() => recordingRenderGraph(video, [], { ...timeline, texts: [layer()] }, false, { source: 2, music: 2 }, undefined, { texts: [sprite, sprite] }), /数量与时间线不一致/);
  assert.throws(() => recordingRenderGraph(video, [], { ...timeline, texts: [{ ...layer(), end: 1001 }] }, false, { source: 2, music: 2 }, undefined, { texts: [sprite] }), /0 至 1000/);
});

test('compound graphs forward the same caption sprites onto their own input slots', async () => {
  const { recordingCompoundGraph } = await renderApi();
  const two = recordingCompoundGraph(video, [{ durationMs: 300, video, audio: false }, { durationMs: 200, video: { width: 320, height: 180, fps: 15 }, audio: false }],
    { ...timeline, segments: [{ start: 0, end: 500 }], texts: [layer()] }, false, [sprite]);
  assert.match(two.graph, /\[compoundJoined\]\[2:v:0\]overlay=x='main_w\*50\/100-w\/2':y='main_h\*50\/100-h\/2'/, 'two member inputs precede the caption sprites');
  assert.throws(() => recordingCompoundGraph(video, [{ durationMs: 500, video, audio: false }], { ...timeline, texts: [layer()] }, false), /精灵图渲染器不可用/);
});

test('a real render feeds caption sprites to the shipped encoder and keeps the retained window length', async () => {
  const { RecordingRenderer } = await renderApi();
  const root = await mkdtemp(join(tmpdir(), 'easyshot-text-render-'));
  try {
    const source = await clip(root, { width: 320, height: 180, fps: 30, duration: 1, color: [0, 180, 0] });
    const output = join(root, 'captioned.mp4');
    const magenta = { png: rgbaPng(40, 20, [255, 0, 255, 255]), width: 40, height: 20 };
    const renderer = new RecordingRenderer(binary, undefined, undefined, async (layers, box, signal) => {
      assert.equal(layers.length, 1);
      assert.deepEqual(box, { width: 320, height: 180 });
      assert.ok(signal instanceof AbortSignal);
      return [magenta];
    });
    await renderer.render({ source, video, events: [], timeline: { ...timeline, segments: [{ start: 0, end: 500 }], texts: [layer()] } }, output, 'mp4', () => {});
    const result = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', output])).stdout);
    const stream = result.streams.find((entry: { codec_type: string }) => entry.codec_type === 'video');
    assert.equal(stream.codec_name, 'h264');
    assert.deepEqual([stream.width, stream.height], [320, 180]);
    assert.equal(stream.nb_read_frames, '15', 'the retained 0–500 ms segment renders at 30 fps');
    assert.ok(Math.abs(Number(result.format.duration) - 0.5) < 0.08);
    // Pixels are not sampled here: ffmpeg 8.1 reinitializes the crop filter with 0×0 buffers on any
    // VideoToolbox-written h264 stream (reproduced with Homebrew ffmpeg too), so the burned caption
    // is verified through Chromium decoding in tests/e2e/recording-text.spec.ts.
  } finally { await rm(root, { recursive: true, force: true }); }
});

function rgbaPng(width: number, height: number, color: [number, number, number, number]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  const rows = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set(color, y * (width * 4 + 1) + 1 + x * 4);
  const chunk = (type: string, value: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), value]), length = Buffer.alloc(4), checksum = Buffer.alloc(4);
    length.writeUInt32BE(value.length); checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
async function clip(root: string, options: { width: number; height: number; fps: number; duration: number; color: [number, number, number] }): Promise<string> {
  const image = join(root, 'source.png'), output = join(root, 'source.mp4');
  await writeFile(image, rgbaPng(options.width, options.height, [...options.color, 255]));
  await exec(binary, ['-hide_banner', '-loglevel', 'error', '-loop', '1', '-framerate', String(options.fps), '-i', image,
    '-t', String(options.duration), '-r', String(options.fps), '-c:v', h264Encoder, '-pix_fmt', 'yuv420p', '-an', '-y', output]);
  return output;
}
