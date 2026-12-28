import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { recordingAudioGraph, recordingRenderGraph } from '../electron/recording-render.ts';
import { defaultRecordingTimeline, parseRecordingTimeline } from '../src/shared/recording-timeline.ts';
import type { RecordingProject } from '../src/shared/model.ts';

const project: RecordingProject = {
  format: 'easyshot-recording', version: 1, id: '12345678-1234-4234-8234-123456789abc', revision: 0, createdAt: '2026-10-15T00:00:00.000Z',
  durationMs: 4000, video: { width: 320, height: 200, fps: 30 },
  assets: { master: { bytes: 4, sha256: 'a'.repeat(64) }, screen: { bytes: 4, sha256: 'a'.repeat(64) } },
  edit: { trim: { start: 0, end: 4000 }, effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } }, events: [],
};
async function api() {
  const path = new URL('../src/shared/recording-post.ts', import.meta.url);
  assert.ok(existsSync(path), 'post-recording crop and audio model is missing');return import(path.href);
}
const audio = { volume: 0.5, muted: false, fadeIn: 300, fadeOut: 500 };
const music = { bytes: 4096, sha256: 'a'.repeat(64), durationMs: 5000, name: '配乐.wav' };
test('post-recording crop keeps exact source pixels and rejects out-of-bounds rectangles', async () => {
  const { recordingPostSize, parseRecordingCrop } = await api();
  const crop = { x: 10, y: 12, width: 160, height: 90 };
  assert.deepEqual(parseRecordingCrop(crop), crop);
  assert.deepEqual(recordingPostSize({ width: 320, height: 200 }, crop), { width: 160, height: 90 });
  assert.throws(() => recordingPostSize({ width: 160, height: 90 }, crop), /裁剪/);
  for (const bad of [{ ...crop, x: -1 }, { ...crop, width: 1 }, { ...crop, x: 1.5 }, { ...crop, height: Infinity }]) assert.throws(() => parseRecordingCrop(bad));
});
test('audio edits use output-clock fades and bounded immutable music metadata; invalid drafts reject explicitly', async () => {
  const { parseRecordingAudio } = await api();
  assert.deepEqual(parseRecordingAudio(audio, 4000), audio);
  const value = { ...audio, music: { asset: music, volume: 0.25, start: 1000, offset: 500, fadeIn: 200, fadeOut: 300 } };
  assert.deepEqual(parseRecordingAudio(value, 4000), value);
  for (const bad of [{ ...audio, volume: 2.1 }, { ...audio, muted: 1 }, { ...audio, fadeIn: 3600 }, { ...audio, fadeOut: NaN },
    { ...value, music: { ...value.music, start: 4000 } }, { ...value, music: { ...value.music, asset: { ...music, path: '/tmp/music' } } }]) assert.throws(() => parseRecordingAudio(bad, 4000));
  const timeline = { ...defaultRecordingTimeline(project), audio: value, crop: { x: 10, y: 12, width: 160, height: 90 } };
  assert.deepEqual(parseRecordingTimeline(timeline, 4000, false, []), timeline);
});

test('audio parts roundtrip ordered output ranges and reject duplicate IDs or ranges beyond the asset', async () => {
  const { parseRecordingAudio } = await api();
  const parts = [
    { id: 'a', start: 0, offset: 0, duration: 800, volume: .5, fadeIn: 100, fadeOut: 0 },
    { id: 'b', start: 800, offset: 800, duration: 700, volume: .5, fadeIn: 0, fadeOut: 200 },
  ];
  const value = { ...audio, music: { asset: music, volume: .5, start: 0, offset: 0, fadeIn: 0, fadeOut: 0 }, musicParts: parts };
  assert.deepEqual(parseRecordingAudio(value, 4000), value);
  assert.throws(() => parseRecordingAudio({ ...value, musicParts: [parts[0], { ...parts[1], id: 'a' }] }, 4000), /音频.*标识|重复/);
  assert.throws(() => parseRecordingAudio({ ...value, musicParts: [{ ...parts[1], offset: 4400, duration: 100 }] }, 4000), /音频|范围/);
});
test('render graphs crop after independent layers, edit audio after ordered cuts, and mix finite delayed music without changing cut duration', async () => {
  const timeline = { ...defaultRecordingTimeline(project), crop: { x: 10, y: 12, width: 160, height: 90 }, audio: {
    ...audio, music: { asset: music, volume: 0.25, start: 1000, offset: 500, fadeIn: 200, fadeOut: 300 },
  } };
  const graph = recordingRenderGraph({ width: 320, height: 200, fps: 30 }, [], timeline, true);
  assert.match(graph.graph, /crop=w=160:h=90:x=10:y=12:exact=1/);
  assert.match(graph.graph, /volume=0.5/);assert.match(graph.graph, /afade=t=in/);assert.match(graph.graph, /afade=t=out/);
  assert.match(graph.graph, /amix=inputs=2:duration=first:normalize=0/);assert.match(graph.graph, /adelay=1000:all=1/);
  assert.equal(graph.seconds, 4);
  const muted = recordingRenderGraph({ width: 320, height: 200, fps: 30 }, [], { ...timeline, audio: { ...audio, muted: true } }, true);
  assert.match(muted.graph, /volume=0/);
});

test('main-track mute and hide state affect exported audio and picture', () => {
  const timeline = {
    ...defaultRecordingTimeline(project),
    track: { locked: false, muted: true, hidden: true },
  };
  assert.match(recordingAudioGraph({ source: '/does/not/need/to/exist.webm', video: project.video, events: [], timeline }).graph, /volume=0/);
  assert.match(recordingRenderGraph(project.video, [], timeline, true).graph, /volume=0/);
  assert.match(recordingRenderGraph(project.video, [], timeline, false).graph, /colorchannelmixer=rr=0:gg=0:bb=0/);
});

test('audio-track mute silences music and voiceover without muting the original recording', () => {
  const clip = { asset: music, volume: 0.8, start: 0, offset: 0, fadeIn: 0, fadeOut: 0 };
  const timeline = {
    ...defaultRecordingTimeline(project),
    audio: { volume: 1, muted: false, fadeIn: 0, fadeOut: 0, music: clip, voiceover: clip },
    audioTrack: { locked: false, muted: true },
  };
  const graph = recordingAudioGraph({ source: '/does/not/need/to/exist.webm', music: '/music.wav', voiceover: '/voice.wav', video: project.video, events: [], timeline }).graph;
  assert.match(graph, /volume=1,aresample/);
  assert.equal([...graph.matchAll(/volume=0(?:,|\])/g)].length, 2);
});

test('split audio parts share one source input and mix back at their output starts', () => {
  const base = { asset: music, volume: 1, start: 0, offset: 0, fadeIn: 0, fadeOut: 0 };
  const musicParts = [
    { id: 'a', start: 0, offset: 0, duration: 800, volume: .5, fadeIn: 0, fadeOut: 0 },
    { id: 'b', start: 800, offset: 800, duration: 700, volume: .5, fadeIn: 0, fadeOut: 0 },
  ];
  const timeline = { ...defaultRecordingTimeline(project), audio: { volume: 1, muted: false, fadeIn: 0, fadeOut: 0, music: base, musicParts } };
  const input = { source: '/does/not/need/to/exist.webm', music: '/music.wav', video: project.video, events: [], timeline };
  const audioGraph = recordingAudioGraph(input).graph, videoGraph = recordingRenderGraph(project.video, [], timeline, true).graph;
  for (const graph of [audioGraph, videoGraph]) {
    assert.match(graph, /musicIn0/);
    assert.match(graph, /delay=800/);
    assert.match(graph, /amix=inputs=3/);
  }
});
