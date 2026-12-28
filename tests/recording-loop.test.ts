import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { defaultFrame } from '../src/shared/frame.ts';

const timelineApi = async () => import('../src/shared/recording-timeline.ts');
const segments = [{ start: 0, end: 600 }, { start: 1600, end: 2200 }];
const timeline = { source: 'master' as const, segments,
  camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
  cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' } };
const video = { width: 320, height: 180, fps: 30 } as const;
const frame = { ...defaultFrame, background: 'solid' as const, padding: 0, color: '#163c54' };
const cuts = (count: number) => Array.from({ length: count }, (_, i) => ({ start: i * 100, end: i * 100 + 100 }));

test('the parser keeps a 1–6 cycle repeat verbatim and refuses every other value', async () => {
  const { parseRecordingRepeat, parseRecordingTimeline } = await timelineApi();
  for (const repeat of [1, 2, 3, 4, 5, 6]) {
    assert.equal(parseRecordingTimeline({ ...timeline, repeat }, 2600, false, []).repeat, repeat);
    assert.equal(parseRecordingRepeat(repeat), repeat);
  }
  assert.equal(parseRecordingTimeline(timeline, 2600, false, []).repeat, undefined, 'an untouched timeline stays loop-free');
  for (const value of [0, 7, 1.5, -1, 2 ** 53, Number.NaN, Number.POSITIVE_INFINITY, '2', true, null]) {
    assert.throws(() => parseRecordingRepeat(value), /循环次数/, String(value));
  }
  assert.throws(() => parseRecordingTimeline({ ...timeline, repeat: 2, repeats: 2 }, 2600, false, []), /字段/);
});

test('output duration is the retained total times the cycle count, and one cycle shifts no rounding', async () => {
  const { timelineDuration } = await timelineApi();
  assert.equal(timelineDuration(timeline), 1200);
  assert.equal(timelineDuration({ ...timeline, repeat: 3 }), 3600);
  assert.equal(timelineDuration({ ...timeline, repeat: 6, speed: 0.25 }), 28800);
  assert.equal(timelineDuration({ ...timeline, repeat: 3, speed: 2 }), 1800);
  assert.equal(timelineDuration({ ...timeline, repeat: 1 }), timelineDuration(timeline));
  assert.equal(timelineDuration({ ...timeline, repeat: 1, speed: 0.7 }), timelineDuration({ ...timeline, speed: 0.7 }));
});

test('the playback list repeats the whole cut order inside the 64-branch budget', async () => {
  const { recordingPlaybackSegments, parseRecordingTimeline, timelineDuration } = await timelineApi();
  const played = recordingPlaybackSegments({ ...timeline, repeat: 3 });
  assert.deepEqual(played, [...segments, ...segments, ...segments]);
  assert.notEqual(played[2], segments[0], 'cycles must not alias the draft segments');
  assert.deepEqual(recordingPlaybackSegments({ ...timeline, repeat: 1 }), segments);
  const many = Array.from({ length: 11 }, (_, i) => ({ start: i * 200, end: i * 200 + 100 }));
  assert.equal(recordingPlaybackSegments({ segments: many, repeat: 5 }).length, 55);
  assert.throws(() => recordingPlaybackSegments({ segments: many, repeat: 6 }), /64|分支/);
  assert.throws(() => parseRecordingTimeline({ ...timeline, segments: many, repeat: 6 }, 2600, false, []), /64|分支/,
    'the refusal happens in the parser, before ffmpeg is started');
  assert.equal(parseRecordingTimeline({ ...timeline, segments: many, repeat: 5 }, 2600, false, []).segments.length, 11);
  assert.equal(recordingPlaybackSegments({ segments: cuts(64), repeat: 1 }).length, 64, 'an unlooped full budget still renders');
  assert.throws(() => recordingPlaybackSegments({ segments: cuts(64), repeat: 2 }), /64|分支/);
  assert.throws(() => timelineDuration({ ...timeline, segments: many, repeat: 6 }), /64|分支/,
    'the status line reports an unrenderable loop instead of a length ffmpeg would refuse');
});

test('the output-to-source mapping restarts at the first retained cut for every cycle', async () => {
  const { timelineSourceTime } = await timelineApi();
  const looped = { ...timeline, repeat: 3 };
  assert.equal(timelineSourceTime(looped, 0), 0);
  assert.equal(timelineSourceTime(looped, 599), 599);
  assert.equal(timelineSourceTime(looped, 600), 1600);
  assert.equal(timelineSourceTime(looped, 1199), 2199);
  assert.equal(timelineSourceTime(looped, 1200), 0, 'the second cycle starts again at the first retained frame');
  assert.equal(timelineSourceTime(looped, 1799), 599);
  assert.equal(timelineSourceTime(looped, 3599), 2199);
  assert.equal(timelineSourceTime(looped, 3600), 2200, 'the final instant is the last source frame');
  assert.throws(() => timelineSourceTime(looped, 3601));
  const fast = { ...timeline, repeat: 2, speed: 2 };
  assert.equal(timelineSourceTime(fast, 299), 598);
  assert.equal(timelineSourceTime(fast, 300), 1600);
  assert.equal(timelineSourceTime(fast, 600), 0);
  assert.equal(timelineSourceTime(fast, 1199), 2198);
  assert.equal(timelineSourceTime(fast, 1200), 2200);
});

test('the render graph replays each retained cut as its own branch and keeps one cycle byte-identical', async () => {
  const path = new URL('../electron/recording-render.ts', import.meta.url);
  assert.ok(existsSync(path), 'timeline renderer is missing');
  const { recordingRenderGraph } = await import(path.href);
  const base = recordingRenderGraph(video, [], timeline, false);
  const once = recordingRenderGraph(video, [], { ...timeline, repeat: 1 }, false);
  assert.equal(once.graph, base.graph, 'a 1× loop must not perturb the graph');
  assert.equal(once.seconds, base.seconds);
  assert.equal(once.motionCommands, base.motionCommands);
  const looped = recordingRenderGraph(video, [], { ...timeline, repeat: 3, motionBlur: 50 }, false);
  const unlooped = recordingRenderGraph(video, [], { ...timeline, motionBlur: 50 }, false);
  assert.ok(looped.graph.includes('[composed]split=6[v0][v1][v2][v3][v4][v5]'), looped.graph);
  assert.ok(looped.graph.includes('asplit=6[a0][a1][a2][a3][a4][a5]'), looped.graph);
  assert.ok(looped.graph.includes('concat=n=6:v=1:a=1[joined][joinedAudio]'), looped.graph);
  const videoTrims = looped.graph.split('\n').filter(line => line.startsWith('[v') && line.includes('trim=start='));
  const audioTrims = looped.graph.split('\n').filter(line => line.startsWith('[a') && line.includes('atrim=start='));
  assert.deepEqual([videoTrims.length, audioTrims.length], [6, 6]);
  // Branch labels differ per cycle, so compare the window each branch keeps.
  const window = (line: string) => line.replace(/^\[(v|a)\d+\]/, '').replace(/\[(s|t)\d+\]/, '');
  const cycle = videoTrims.slice(0, 2).map(window);
  assert.deepEqual(videoTrims.map(window), [...cycle, ...cycle, ...cycle], 'every cycle re-trims the same windows in order');
  const audioCycle = audioTrims.slice(0, 2).map(window);
  assert.deepEqual(audioTrims.map(window), [...audioCycle, ...audioCycle, ...audioCycle]);
  assert.equal(looped.seconds, 3.6);
  assert.equal(base.seconds, 1.2);
  // Motion-blur cut resets are output-clock events, so every cycle needs its own pair of commands.
  assert.equal(looped.motionCommands.split('\n').length, unlooped.motionCommands.split('\n').length * 3);
  assert.equal(recordingRenderGraph(video, [], { ...timeline, repeat: 3, speed: 2 }, false).seconds, 1.8);
});

test('fade bounds follow the looped output and a repeat demands project v15 over every earlier version', async () => {
  const { parseRecordingTimeline } = await timelineApi();
  const { parseRecordingProject, recordingProjectVersion } = await import('../src/shared/recording-project.ts');
  const audio = { volume: 1, muted: false, fadeIn: 1500, fadeOut: 0 };
  assert.throws(() => parseRecordingTimeline({ ...timeline, audio }, 2600, false, []), /范围/);
  assert.equal(parseRecordingTimeline({ ...timeline, audio, repeat: 2 }, 2600, false, []).audio?.fadeIn, 1500);
  const asset = { bytes: 4, sha256: '0'.repeat(64) };
  const effects = { camera: false, cameraCorner: 'right' as const, clicks: false, shortcuts: false, zoom: false };
  const project = { format: 'easyshot-recording', version: 1, id: '00000000-0000-4000-8000-000000000000', revision: 0,
    createdAt: '2026-10-21T00:00:00.000Z', durationMs: 2600, video: { width: 320, height: 180, fps: 30 },
    assets: { master: asset, screen: asset }, events: [], edit: { trim: { start: 0, end: 2600 }, effects } };
  const edit = (value: Record<string, unknown>) => ({ ...project.edit, timeline: parseRecordingTimeline({ ...timeline, ...value }, 2600, false, []) });
  assert.equal(recordingProjectVersion(edit({})), 2, 'a loop-free timeline keeps its own version');
  assert.equal(recordingProjectVersion(edit({ repeat: 1 })), 15, 'a stored loop is a v15 field even at one cycle');
  assert.equal(parseRecordingProject({ ...project, version: 15, edit: edit({ repeat: 2 }) }).edit.timeline?.repeat, 2);
  assert.throws(() => parseRecordingProject({ ...project, version: 14, edit: edit({ repeat: 2 }) }), /版本/);
  const newest = edit({ repeat: 2, speed: 2, geometry: { rotation: 90, flipHorizontal: true, flipVertical: false },
    composition: { enabled: true, aspect: 'custom', width: 480, height: 360, frame, zooms: [] } });
  assert.equal(recordingProjectVersion(newest), 15);
  const saved = parseRecordingProject({ ...project, version: 15, edit: newest });
  assert.deepEqual([saved.edit.timeline?.repeat, saved.edit.timeline?.speed, saved.edit.timeline?.geometry?.rotation,
    saved.edit.timeline?.composition?.aspect], [2, 2, 90, 'custom']);
});
