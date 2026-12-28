import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertRecordingCompoundTimeline, defaultRecordingTimeline, parseRecordingTimeline, recordingOutputTime, timelineDuration } from '../src/shared/recording-timeline.ts';
import { recordingProjectVersion } from '../src/shared/recording-project.ts';
import type { RecordingEdit, RecordingProject } from '../src/shared/model.ts';

const project: RecordingProject = {
  format: 'easyshot-recording', version: 1, id: '12345678-1234-4234-8234-123456789abc', revision: 0, createdAt: '2026-10-15T00:00:00.000Z',
  durationMs: 4000, video: { width: 320, height: 200, fps: 30 },
  assets: { master: { bytes: 4, sha256: 'a'.repeat(64) }, screen: { bytes: 4, sha256: 'a'.repeat(64) } },
  edit: { trim: { start: 0, end: 4000 }, effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } }, events: [],
};
const voice = { bytes: 4096, sha256: 'b'.repeat(64), durationMs: 3000, name: '旁白.wav' };
const clip = (start: number) => ({ asset: voice, volume: 1, start, offset: 0, fadeIn: 0, fadeOut: 0 });

test('applying an audition maps the source playhead onto the first matching output position', () => {
  const plain = { ...defaultRecordingTimeline(project), segments: [{ start: 0, end: 4000 }] };
  assert.equal(recordingOutputTime(plain, 1500), 1500);

  const reordered = { ...plain, segments: [{ start: 400, end: 900 }, { start: 0, end: 500 }], speed: 2 };
  assert.equal(timelineDuration(reordered), 500);
  assert.equal(recordingOutputTime(reordered, 650), 125);
  // Source 200 is not in a cut: the segment that actually plays it is the second one, after 250 ms
  // of output, so the playhead belongs there rather than at the head of the timeline.
  assert.equal(recordingOutputTime(reordered, 200), 350);
  assert.equal(recordingOutputTime(reordered, 3000), 500);

  const cut = { ...plain, segments: [{ start: 0, end: 400 }, { start: 900, end: 1300 }] };
  assert.equal(timelineDuration(cut), 800);
  assert.equal(recordingOutputTime(cut, 650), 400, 'a source instant inside a cut clamps to the preceding segment');

  const looped = { ...plain, segments: [{ start: 0, end: 2000 }], repeat: 2 };
  assert.equal(timelineDuration(looped), 4000);
  assert.equal(recordingOutputTime(looped, 1500), 1500);

  const reversed = { ...plain, segments: [{ start: 0, end: 4000 }], reverse: true };
  assert.equal(recordingOutputTime(reversed, 1500), 2500);
});

test('a voiceover clip lives beside the music clip and stays inside the output range', () => {
  const base = { ...defaultRecordingTimeline(project), segments: [{ start: 0, end: 4000 }] };
  const audio = { volume: 1, muted: false, fadeIn: 0, fadeOut: 0, music: clip(0), voiceover: clip(1200) };
  const timeline = { ...base, audio };
  assert.deepEqual(parseRecordingTimeline(timeline, 4000, false, []), timeline);
  assert.equal(timelineDuration(parseRecordingTimeline(timeline, 4000, false, [])), 4000);
  for (const bad of [
    { ...audio, voiceover: clip(3901) },
    { ...audio, voiceover: { ...clip(1200), asset: { ...voice, name: '' } } },
    { ...audio, voiceover: { ...clip(1200), fadeOut: 2900 } },
    { ...audio, voiceover: { ...clip(1200), offset: 3000 } },
  ]) assert.throws(() => parseRecordingTimeline({ ...base, audio: bad }, 4000, false, []));
});

test('a saved voiceover raises the project to version 30 and works on compound projects', () => {
  const base = { ...defaultRecordingTimeline(project), segments: [{ start: 0, end: 4000 }] };
  const audio = { volume: 1, muted: false, fadeIn: 0, fadeOut: 0, voiceover: clip(0) };
  const edit = { trim: { start: 0, end: 4000 }, effects: project.edit.effects, timeline: { ...base, audio } } as unknown as RecordingEdit;
  assert.equal(recordingProjectVersion(edit), 30);
  const parsed = parseRecordingTimeline({ ...base, audio }, 4000, false, []);
  assert.equal(parsed.audio?.voiceover?.asset.name, '旁白.wav');
  assert.doesNotThrow(() => assertRecordingCompoundTimeline(parsed));
});
