import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRecordingTimeline, splitRecordingSegment } from '../src/shared/recording-timeline.ts';
import { parseRecordingProject, recordingProjectVersion } from '../src/shared/recording-project.ts';
import { recordingRenderGraph } from '../electron/recording-render.ts';

const video = { width: 320, height: 180, fps: 30 } as const;
const effects = { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } as const;
const timeline = {
  source: 'master' as const,
  segments: [{ start: 0, end: 2000, animation: { fadeIn: true, fadeOut: true, duration: 300 } }],
  camera: { visible: false, x: 0, y: 0, width: .2, height: .2 },
  cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' },
};
const asset = { bytes: 4, sha256: '0'.repeat(64) };
const project = {
  format: 'easyshot-recording', version: 1, id: '00000000-0000-4000-8000-000000000000', revision: 0,
  createdAt: '2026-10-22T00:00:00.000Z', durationMs: 2000, video, assets: { master: asset, screen: asset },
  events: [], edit: { trim: { start: 0, end: 2000 }, effects, timeline },
};

test('source clip fades are strict, bounded and split without silently losing animation', () => {
  assert.deepEqual(parseRecordingTimeline(timeline, 2000, false, []).segments[0].animation, { fadeIn: true, fadeOut: true, duration: 300 });
  for (const animation of [
    { fadeIn: false, fadeOut: false, duration: 300 },
    { fadeIn: true, fadeOut: false, duration: 99 },
    { fadeIn: true, fadeOut: false, duration: 2001 },
    { fadeIn: true, fadeOut: true, duration: 1100 },
    { fadeIn: true, fadeOut: false, duration: 300, extra: true },
  ]) assert.throws(() => parseRecordingTimeline({ ...timeline, segments: [{ start: 0, end: 2000, animation }] }, 2000, false, []), /片段动画/);
  const split = splitRecordingSegment(timeline.segments, 0, 1000);
  assert.deepEqual(split[0].animation, { fadeIn: true, fadeOut: true, duration: 300 });
  assert.deepEqual(split[1].animation, { fadeIn: true, fadeOut: true, duration: 300 });
  assert.throws(() => splitRecordingSegment(timeline.segments, 0, 400), /动画/);
  assert.deepEqual(timeline.segments[0].animation, { fadeIn: true, fadeOut: true, duration: 300 });
});

test('source clip fade is a per-branch filter before concat and remains part of graph timing', () => {
  const result = recordingRenderGraph(video, [], timeline, false);
  assert.match(result.graph, /fade@clip0=t=in:st=0:d=0\.3,fade@clip0=t=out:st=1\.7:d=0\.3/);
  assert.ok(result.graph.indexOf('fade@clip0') < result.graph.indexOf('concat='));
  assert.equal(result.seconds, 2);
  assert.equal(recordingRenderGraph(video, [], { ...timeline, segments: [{ start: 0, end: 2000 }] }, false).graph.includes('fade@clip0'), false);
});

test('animated source clips pin project v27 and older project versions refuse the field', () => {
  assert.equal(recordingProjectVersion(project.edit), 27);
  const parsed = parseRecordingProject({ ...project, version: 27 });
  assert.deepEqual(parsed.edit.timeline?.segments[0].animation, { fadeIn: true, fadeOut: true, duration: 300 });
  assert.throws(() => parseRecordingProject({ ...project, version: 26 }), /版本/);
});
