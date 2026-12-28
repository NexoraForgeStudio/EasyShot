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
const elementApi = async () => import('../src/shared/recording-elements.ts');
const textApi = async () => import('../src/shared/recording-text.ts');
const timelineApi = async () => import('../src/shared/recording-timeline.ts');
const projectApi = async () => import('../src/shared/recording-project.ts');
async function renderApi() {
  const path = new URL('../electron/recording-render.ts', import.meta.url);
  assert.ok(existsSync(path), 'timeline renderer is missing');
  return import(path.href);
}

const video = { width: 320, height: 180, fps: 30 } as const;
const effects = { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } as const;
const asset = { bytes: 4, sha256: '0'.repeat(64) };
const project = { format: 'easyshot-recording', version: 20, id: '00000000-0000-4000-8000-000000000000', revision: 0,
  createdAt: '2026-10-22T00:00:00.000Z', durationMs: 1000, video, assets: { master: asset, screen: asset },
  events: [], edit: { trim: { start: 0, end: 1000 }, effects } };
const timeline = { source: 'master' as const, segments: [{ start: 0, end: 1000 }],
  camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 }, cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' } };
const rectangle = () => ({ id: 'e1', kind: 'rectangle', start: 0, end: 500, x: 0.5, y: 0.5, width: 0.2, height: 0.2,
  rotation: 0, opacity: 80, color: '#e56b5e' });
const emoji = () => ({ id: 'e2', kind: 'emoji', value: '😀', start: 250, end: 750, x: 0.2, y: 0.2, width: 0.15, height: 0.15,
  rotation: 15, opacity: 100, color: '#ffffff' });
const line = () => ({ id: 'e3', kind: 'line', start: 0, end: 1000, x: 0.5, y: 0.5, width: 0.3, height: 0.05,
  rotation: 0, opacity: 100, color: '#ffd84d' });
const arrow = () => ({ ...line(), id: 'e4', kind: 'arrow', rotation: -30 });
const sprite = { png: Buffer.from([137, 80, 78, 71]), width: 40, height: 20 };

test('element layers round-trip through a strict parser and preserve shape or emoji identity', async () => {
  const { parseRecordingElementLayer, parseRecordingElementLayers, MAX_RECORDING_ELEMENT_LAYERS } = await elementApi();
  assert.deepEqual(parseRecordingElementLayer(rectangle(), 1000), rectangle());
  assert.deepEqual(parseRecordingElementLayer(emoji(), 1000), emoji());
  assert.deepEqual(parseRecordingElementLayer(line(), 1000), line());
  assert.deepEqual(parseRecordingElementLayer(arrow(), 1000), arrow());
  assert.deepEqual(parseRecordingElementLayers([rectangle(), emoji(), arrow()], 1000), [rectangle(), emoji(), arrow()]);
  const bad: [unknown, RegExp][] = [
    [{ ...rectangle(), extra: true }, /无效字段/],
    [{ ...rectangle(), kind: 'sticker' }, /元素类型/],
    [{ ...rectangle(), x: 0.555 }, /整数百分比/],
    [{ ...rectangle(), width: 0.005 }, /2 至 100/],
    [{ ...rectangle(), height: 1.01 }, /2 至 100/],
    [{ ...rectangle(), rotation: 181 }, /-180 至 180/],
    [{ ...rectangle(), opacity: 0 }, /1 至 100/],
    [{ ...rectangle(), color: 'red' }, /颜色/],
    [{ ...rectangle(), start: 500, end: 400 }, /至少显示 100 毫秒/],
    [{ ...rectangle(), end: 1001 }, /1000/],
    [{ ...emoji(), value: '' }, /Emoji/],
    [{ ...emoji(), value: 'x'.repeat(17) }, /Emoji/],
    [{ ...rectangle(), value: '😀' }, /Emoji/],
  ];
  for (const [value, message] of bad) assert.throws(() => parseRecordingElementLayer(value, 1000), message);
  assert.throws(() => parseRecordingElementLayers([rectangle(), rectangle()], 1000), /标识不能重复/);
  assert.throws(() => parseRecordingElementLayers(Array.from({ length: MAX_RECORDING_ELEMENT_LAYERS + 1 }, (_, index) =>
    ({ ...rectangle(), id: `e${index}` })), 1000), new RegExp(`最多保留 ${MAX_RECORDING_ELEMENT_LAYERS} 个元素`));
});

test('local image elements embed one bounded raster and reject remote or unsupported sources', async () => {
  const { MAX_RECORDING_ELEMENT_IMAGE_BYTES, parseRecordingElementLayer } = await elementApi();
  const image = {
    ...rectangle(), id: 'img1', kind: 'image',
    image: { dataUrl: 'data:image/png;base64,iVBORw0KGgo=', width: 2, height: 3, name: 'sticker.png' },
  };
  assert.deepEqual(parseRecordingElementLayer(image, 1000), image);
  const bad: [unknown, RegExp][] = [
    [{ ...image, image: { ...image.image, dataUrl: 'https://example.com/sticker.png' } }, /本地|data:image/],
    [{ ...image, image: { ...image.image, dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' } }, /PNG|JPEG|WebP/],
    [{ ...image, image: { ...image.image, width: 0 } }, /图片宽度/],
    [{ ...image, image: { ...image.image, name: 'bad\u0000.png' } }, /图片名称/],
    [{ ...image, image: { ...image.image, dataUrl: 'data:image/png;base64,' + 'A'.repeat(Math.ceil(MAX_RECORDING_ELEMENT_IMAGE_BYTES * 4 / 3) + 8) } }, /图片超过/],
    [{ ...rectangle(), image: image.image }, /形状|本地图片/],
  ];
  for (const [value, message] of bad) assert.throws(() => parseRecordingElementLayer(value, 1000), message);
});

test('default elements fill the output clock and rotated sprite boxes keep every corner', async () => {
  const { defaultRecordingElementLayer, recordingElementBox, recordingElementOverlayStage } = await elementApi();
  assert.deepEqual(defaultRecordingElementLayer('rectangle', 'r1', 1000), {
    id: 'r1', kind: 'rectangle', start: 0, end: 1000, x: 0.5, y: 0.5, width: 0.2, height: 0.2,
    rotation: 0, opacity: 100, color: '#e56b5e',
  });
  assert.deepEqual(defaultRecordingElementLayer('emoji', 'e1', 1000), {
    id: 'e1', kind: 'emoji', value: '😀', start: 0, end: 1000, x: 0.5, y: 0.5, width: 0.15, height: 0.15,
    rotation: 0, opacity: 100, color: '#ffffff',
  });
  assert.deepEqual(defaultRecordingElementLayer('arrow', 'a1', 1000), {
    id: 'a1', kind: 'arrow', start: 0, end: 1000, x: 0.5, y: 0.5, width: 0.3, height: 0.05,
    rotation: 0, opacity: 100, color: '#e56b5e',
  });
  assert.deepEqual(recordingElementBox(rectangle(), video), { contentWidth: 64, contentHeight: 36, width: 64, height: 36 });
  assert.deepEqual(recordingElementBox({ ...rectangle(), rotation: 90 }, video), { contentWidth: 64, contentHeight: 36, width: 36, height: 64 });
  assert.equal(recordingElementOverlayStage(rectangle(), 0, 1, 'paced', 1000),
    `[paced][1:v:0]overlay=x='main_w*50/100-w/2':y='main_h*50/100-h/2':eval=frame:format=auto:eof_action=pass:enable='between(t,0.000,0.500)'[element0]`);
});

test('elements require project v21 and remain on the output clock after speed, trim and reverse', async () => {
  const { parseRecordingTimeline } = await timelineApi();
  const { parseRecordingProject } = await projectApi();
  const parsed = parseRecordingTimeline({ ...timeline, speed: 2, texts: undefined, elements: [{ ...rectangle(), end: 250 }] }, 1000, false, []);
  assert.equal(parsed.elements?.[0].end, 250);
  const saved = parseRecordingProject({ ...project, version: 21, edit: { ...project.edit, timeline: parsed } });
  assert.equal(saved.version, 21);
  assert.deepEqual(saved.edit.timeline?.elements, parsed.elements);
  assert.throws(() => parseRecordingProject({ ...project, version: 20, edit: { ...project.edit, timeline: parsed } }), /版本/);
  assert.throws(() => parseRecordingProject({ ...project, version: 21, edit: { ...project.edit, timeline: { ...parsed, elements: [{ ...rectangle(), end: 501 }] } } }), /0 至 500/);
});

test('an image element pins the project at v22 while vector-only elements remain v21', async () => {
  const { parseRecordingTimeline } = await timelineApi();
  const { parseRecordingProject } = await projectApi();
  const image = {
    ...rectangle(), id: 'img1', kind: 'image',
    image: { dataUrl: 'data:image/png;base64,iVBORw0KGgo=', width: 2, height: 3, name: 'sticker.png' },
  };
  const vector = parseRecordingTimeline({ ...timeline, elements: [rectangle()] }, 1000, false, []);
  const raster = parseRecordingTimeline({ ...timeline, elements: [image] }, 1000, false, []);
  assert.equal(parseRecordingProject({ ...project, version: 21, edit: { ...project.edit, timeline: vector } }).version, 21);
  assert.equal(parseRecordingProject({ ...project, version: 22, edit: { ...project.edit, timeline: raster } }).version, 22);
  assert.throws(() => parseRecordingProject({ ...project, version: 21, edit: { ...project.edit, timeline: raster } }), /版本/);
});

test('graph overlays text first, elements second, on the paced output clock', async () => {
  const { recordingRenderGraph, recordingCompoundGraph } = await renderApi();
  const { parseRecordingTextLayer } = await textApi();
  const text = parseRecordingTextLayer({ id: 't1', text: 'Caption', start: 0, end: 500, x: 0.5, y: 0.85, size: 40, opacity: 100,
    font: 'sans', weight: 'bold', italic: false, align: 'center', color: '#ffffff' }, 1000);
  const graph = recordingRenderGraph(video, [], { ...timeline, speed: 2, texts: [text], elements: [{ ...rectangle(), end: 250 }] }, false,
    { source: 2, music: 2 }, undefined, { texts: [sprite], elements: [sprite] });
  assert.match(graph.graph, /\[paced\]\[1:v:0\]overlay=.*\[text0\]/);
  assert.match(graph.graph, /\[text0\]\[2:v:0\]overlay=.*enable='between\(t,0\.000,0\.250\)'\[element0\]/);
  assert.throws(() => recordingRenderGraph(video, [], { ...timeline, elements: [rectangle()] }, false), /元素图层精灵图渲染器不可用/);
  assert.throws(() => recordingRenderGraph(video, [], { ...timeline, elements: [rectangle()] }, false, { source: 2, music: 2 }, undefined,
    { elements: [sprite, sprite] }), /数量与时间线不一致/);
  const compound = recordingCompoundGraph(video, [{ durationMs: 1000, video, audio: false }], { ...timeline, elements: [rectangle()] }, false, undefined, [sprite]);
  assert.match(compound.graph, /\[joined\]\[1:v:0\]overlay=.*\[element0\]/);
});

test('a real render consumes element sprites and preserves the retained output length', async () => {
  const { RecordingRenderer } = await renderApi();
  const root = await mkdtemp(join(tmpdir(), 'easyshot-element-render-'));
  try {
    const source = await clip(root, { width: 320, height: 180, fps: 30, duration: 1, color: [0, 180, 0] });
    const output = join(root, 'element.mp4'), magenta = { png: rgbaPng(40, 20, [255, 0, 255, 255]), width: 40, height: 20 };
    const renderer = new RecordingRenderer(binary, undefined, undefined, undefined, async (layers, box, signal) => {
      assert.equal(layers.length, 1);
      assert.deepEqual(box, { width: 320, height: 180 });
      assert.ok(signal instanceof AbortSignal);
      return [magenta];
    });
    await renderer.render({ source, video, events: [], timeline: { ...timeline, segments: [{ start: 0, end: 500 }],
      elements: [{ ...rectangle(), animation: { enter: 'left', exit: 'right', duration: 250 } }] } },
      output, 'mp4', () => {});
    const result = JSON.parse((await exec(probe, ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', output])).stdout);
    const stream = result.streams.find((entry: { codec_type: string }) => entry.codec_type === 'video');
    assert.equal(stream.codec_name, 'h264');
    assert.deepEqual([stream.width, stream.height], [320, 180]);
    assert.equal(stream.nb_read_frames, '15');
    assert.ok(Math.abs(Number(result.format.duration) - 0.5) < 0.08);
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
