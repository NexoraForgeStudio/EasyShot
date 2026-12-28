import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import type { RecordingProjectEvent, RecordingTimeline, RecordingZoom } from '../src/shared/model.ts';

async function api() {
  const path = new URL('../src/shared/recording-composition.ts', import.meta.url);
  assert.ok(existsSync(path), 'the live preview zoom track is missing');
  return import(path.href);
}
const video = { width: 320, height: 180 };
const zoom = (over: Partial<RecordingZoom> = {}): RecordingZoom => ({ start: 200, end: 1800, scale: 2, transition: 400, x: 0.5, y: 0.5, follow: false, ...over });
const pointer = (at: number, x: number, y = 0.5): RecordingProjectEvent => ({ at, type: 'pointer', x, y });
const timeline = (zooms: RecordingZoom[], source: RecordingTimeline['source'] = 'screen'): Pick<RecordingTimeline, 'source' | 'composition'> => ({
  source, composition: { enabled: false, aspect: 'native', width: 320, frame: {} as never, zooms },
});

test('the preview track zooms the raw screen picture and leaves the baked master picture alone', async () => {
  const { buildRecordingPreviewZoom, recordingPreviewZoom } = await api();
  const track = buildRecordingPreviewZoom(timeline([zoom()]), []);
  const at = recordingPreviewZoom(track, video, 1000);
  assert.deepEqual(at, { x: 80, y: 45, width: 160, height: 90, scale: 2 });
  assert.equal(recordingPreviewZoom(buildRecordingPreviewZoom(timeline([zoom()], 'master'), []), video, 1000), undefined);
});

test('the preview holds the whole picture while the ramp is flat and reveals the crop as soon as it bites', async () => {
  const { buildRecordingPreviewZoom, recordingPreviewZoom } = await api();
  const track = buildRecordingPreviewZoom(timeline([zoom()]), []);
  for (const at of [0, 200, 1800, 2400]) assert.equal(recordingPreviewZoom(track, video, at), undefined);
  assert.equal(recordingPreviewZoom(track, video, 300)?.scale, 1.0625);
  assert.equal(recordingPreviewZoom(track, video, 1000)?.scale, 2);
});

test('a switched-off interval gives the preview nothing to crop', async () => {
  const { buildRecordingPreviewZoom, recordingPreviewZoom } = await api();
  const track = buildRecordingPreviewZoom(timeline([zoom({ enabled: false })]), []);
  assert.equal(recordingPreviewZoom(track, video, 1000), undefined);
});

test('a legacy follow interval centres on the last retained cursor position and a smooth one centres on its own path', async () => {
  const { buildRecordingPreviewZoom, recordingPreviewZoom } = await api();
  const events = [pointer(300, 0.9, 0.1)];
  const legacy = buildRecordingPreviewZoom(timeline([zoom({ follow: true })]), events);
  assert.deepEqual(recordingPreviewZoom(legacy, video, 1000), { x: 160, y: 0, width: 160, height: 90, scale: 2 });
  // The saved path owns a smooth interval, so the raw cursor it replaced must not move the crop.
  const smooth = buildRecordingPreviewZoom(timeline([zoom({ follow: true, followSpeed: 0.55, focusMargin: 0.2 })]), events);
  assert.deepEqual(recordingPreviewZoom(smooth, video, 1000, { x: 0.05, y: 0.9 }), recordingPreviewZoom(smooth, video, 1000));
  assert.ok(Math.abs((recordingPreviewZoom(smooth, video, 1000)?.x ?? 0) - 144) < 20, 'the smooth crop should sit near its eased centre');
});

test('an absent or malformed composition yields an empty track instead of throwing while the studio drafts', async () => {
  const { buildRecordingPreviewZoom, recordingPreviewZoom } = await api();
  const empty = buildRecordingPreviewZoom({ source: 'screen' } as never, []);
  assert.equal(recordingPreviewZoom(empty, video, 1000), undefined);
  assert.equal(recordingPreviewZoom(buildRecordingPreviewZoom({ source: 'screen', composition: undefined } as never, []), video, 1000), undefined);
});
