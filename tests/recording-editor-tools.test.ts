import { test } from 'node:test';
import assert from 'node:assert/strict';

async function timelineApi() {
  return import('../src/shared/recording-timeline.ts');
}

test('cut-left and cut-right trim only the selected segment while preserving the playhead boundary', async () => {
  const { trimRecordingSegmentLeft, trimRecordingSegmentRight } = await timelineApi();
  const segments = [{ start: 0, end: 1000 }, { start: 2000, end: 3000 }];

  assert.deepEqual(trimRecordingSegmentLeft(segments, 0, 400), [
    { start: 400, end: 1000 },
    { start: 2000, end: 3000 },
  ]);
  assert.deepEqual(trimRecordingSegmentRight(segments, 1, 2600), [
    { start: 0, end: 1000 },
    { start: 2000, end: 2600 },
  ]);
  assert.deepEqual(segments, [{ start: 0, end: 1000 }, { start: 2000, end: 3000 }]);
});

test('timeline snapping chooses the nearest in-range boundary without jumping unrelated times', async () => {
  const { snapTimelineTime } = await import('../src/shared/recording-timeline.ts');
  assert.equal(snapTimelineTime(970, [0, 1000, 1800], 40), 1000);
  assert.equal(snapTimelineTime(1041, [0, 1000, 1800], 40), 1041);
  assert.equal(snapTimelineTime(1786, [0, 1000, 1800], 12), 1786);
  assert.equal(snapTimelineTime(-20, [0, 1000], 40), 0);
});

test('timeline track lock, hide and mute state round-trips through strict parsing', async () => {
  const { parseRecordingTimeline } = await timelineApi();
  const timeline = {
    source: 'master', segments: [{ start: 0, end: 1000 }],
    camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
    cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' },
  };
  const track = { locked: true, hidden: false, muted: true, coverAt: 400 };
  assert.deepEqual(parseRecordingTimeline({ ...timeline, track }, 1000, false, []).track, track);
  assert.throws(() => parseRecordingTimeline({ ...timeline, track: { ...track, locked: 'yes' } }, 1000, false, []), /轨道/);
});

test('track state requires the version 31 project format', async () => {
  const { recordingProjectVersion } = await import('../src/shared/recording-project.ts');
  const edit = {
    trim: { start: 0, end: 1000 },
    effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false },
    timeline: {
      source: 'master', segments: [{ start: 0, end: 1000 }],
      camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
      cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' },
      track: { locked: false, hidden: false, muted: false },
    },
  } as const;
  assert.equal(recordingProjectVersion(edit), 31);
});

test('version 31 imported media projects embed a checksummed source without recording assets', async () => {
  const { parseRecordingProject } = await import('../src/shared/recording-project.ts');
  const media = {
    fileName: `source-${'a'.repeat(64)}.media`, name: 'example.mp4', bytes: 4096, sha256: 'a'.repeat(64),
    width: 1920, height: 1080, fps: 30, hasAudio: true,
  };
  const project = parseRecordingProject({
    format: 'easyshot-recording', version: 31, id: 'a91150f0-3bc9-4a56-8b45-fbcae94f6c39',
    revision: 0, createdAt: '2026-10-23T12:00:00.000Z', durationMs: 5000,
    video: { width: 1920, height: 1080, fps: 30 }, media, events: [],
    edit: {
      trim: { start: 0, end: 5000 },
      effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false },
      timeline: {
        source: 'master', segments: [{ start: 0, end: 5000 }],
        camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
        cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' },
        track: { locked: false, hidden: false, muted: false },
      },
    },
  });
  assert.deepEqual(project.media, media);
  assert.equal(project.assets, undefined);
  assert.equal(project.version, 31);
});

test('the audio track has an independently persisted lock and mute state in version 32', async () => {
  const { parseRecordingTimeline } = await timelineApi();
  const { recordingProjectVersion } = await import('../src/shared/recording-project.ts');
  const timeline = {
    source: 'master', segments: [{ start: 0, end: 1000 }],
    camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
    cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' },
    audioTrack: { locked: true, muted: true },
  } as const;
  assert.deepEqual(parseRecordingTimeline(timeline, 1000, false, []).audioTrack, { locked: true, muted: true });
  assert.equal(recordingProjectVersion({
    trim: { start: 0, end: 1000 },
    effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false },
    timeline,
  }), 32);
});

test('the inserted-video track has an independently persisted lock and hide state in version 34', async () => {
  const { parseRecordingTimeline } = await timelineApi();
  const { recordingProjectVersion } = await import('../src/shared/recording-project.ts');
  const timeline = {
    source: 'master', segments: [{ start: 0, end: 1000 }],
    camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
    cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' },
    videoTrack: { locked: true, hidden: true },
  } as const;
  assert.deepEqual(parseRecordingTimeline(timeline, 1000, false, []).videoTrack, { locked: true, hidden: true });
  assert.throws(() => parseRecordingTimeline({ ...timeline, videoTrack: { locked: 'yes', hidden: false } }, 1000, false, []), /视频轨/);
  assert.equal(recordingProjectVersion({
    trim: { start: 0, end: 1000 },
    effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false },
    timeline,
  }), 34);
});

test('an inserted video keeps its display lane in version 35', async () => {
  const { parseRecordingTimeline } = await timelineApi();
  const { recordingProjectVersion } = await import('../src/shared/recording-project.ts');
  const sha = '0'.repeat(64);
  const asset = { fileName: `overlay-${sha}.video`, bytes: 4096, sha256: sha, durationMs: 1000, width: 320, height: 180, name: 'clip.webm' };
  const overlay = (id: string, lane?: number) => ({ id, start: 0, end: 900, ...(lane === undefined ? {} : { lane }), x: .5, y: .5, width: .4, height: .4, opacity: 100, asset });
  const timeline = {
    source: 'master', segments: [{ start: 0, end: 1000 }],
    camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
    cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' },
    videoTrack: { locked: false, hidden: false },
    videoOverlays: [overlay('a', 0), overlay('b', 1)],
  } as const;
  const withOverlays = (videoOverlays: unknown) => ({ ...timeline, videoOverlays });
  const edit = (videoOverlays: unknown) => ({
    trim: { start: 0, end: 1000 },
    effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false },
    timeline: withOverlays(videoOverlays),
  });
  assert.deepEqual(parseRecordingTimeline(timeline, 1000, false, []).videoOverlays?.map(layer => layer.lane), [0, 1]);
  assert.throws(() => parseRecordingTimeline(withOverlays([{ ...timeline.videoOverlays[0], lane: 4 }]), 1000, false, []), /视频叠加轨道/);
  assert.equal(recordingProjectVersion(edit([overlay('a', 0), overlay('b', 1)])), 35);
  // Legacy timelines without lane IDs stay at v34 and use automatic placement.
  assert.equal(recordingProjectVersion(edit([overlay('a'), overlay('b')])), 34);
});

test('a music part can be split on the output clock while preserving source offsets and fades', async () => {
  const { splitRecordingAudioPart } = await timelineApi();
  const part = { id: 'music-a', start: 1000, offset: 250, duration: 1000, volume: .6, fadeIn: 200, fadeOut: 300 };
  assert.deepEqual(splitRecordingAudioPart([part], 0, 1700, 'music-b'), [
    { ...part, duration: 700, fadeOut: 0 },
    { id: 'music-b', start: 1700, offset: 950, duration: 300, volume: .6, fadeIn: 0, fadeOut: 300 },
  ]);
  assert.throws(() => splitRecordingAudioPart([part], 0, 1000, 'music-b'), /100/);
  assert.throws(() => splitRecordingAudioPart([part], 0, 2100, 'music-b'), /100|越界|范围/);
});
