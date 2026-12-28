import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

async function api() {
  const path = new URL('../src/shared/recording-video-overlays.ts', import.meta.url);
  assert.ok(existsSync(path), 'recording video overlay support is missing');
  return import(path.href);
}

async function renderApi() {
  const path = new URL('../electron/recording-render.ts', import.meta.url);
  assert.ok(existsSync(path), 'timeline renderer is missing');
  return import(path.href);
}

const asset = { fileName: `overlay-${'0'.repeat(64)}.video`, bytes: 100, sha256: '0'.repeat(64), durationMs: 2000, width: 640, height: 360, name: 'clip.webm' };
const layer = { id: 'overlay1', start: 0, end: 2000, x: .5, y: .5, width: .4, height: .4, opacity: 80, asset };

test('video overlay layers are strict, bounded and require a managed local asset', async () => {
  const { parseRecordingVideoOverlay } = await api();
  assert.deepEqual(parseRecordingVideoOverlay(layer, 3000), layer);
  for (const value of [
    { ...layer, start: -1 }, { ...layer, end: 3001 }, { ...layer, width: .01 }, { ...layer, opacity: 0 },
    { ...layer, asset: { ...asset, fileName: '../clip.webm' } }, { ...layer, asset: { ...asset, width: 9000 } }, { ...layer, extra: true },
  ]) assert.throws(() => parseRecordingVideoOverlay(value, 3000), /视频叠加|视频素材/);
  // Version 35 accepts integer lane IDs from 0 through 3. Omit the ID for automatic placement.
  assert.deepEqual(parseRecordingVideoOverlay({ ...layer, lane: 2 }, 3000), { ...layer, lane: 2 });
  for (const value of [{ ...layer, lane: 4 }, { ...layer, lane: -1 }, { ...layer, lane: 1.5 }, { ...layer, lane: '0' }]) {
    assert.throws(() => parseRecordingVideoOverlay(value, 3000), /视频叠加轨道/);
  }
});

test('overlay filter stage scales, times, positions and fades a looped local video', async () => {
  const { recordingVideoOverlayStage } = await api();
  const stage = recordingVideoOverlayStage(layer, 0, 320, 180, 'overlaySource');
  assert.match(stage, /setpts=PTS-STARTPTS/);
  assert.match(stage, /scale=w=128:h=72/);
  assert.match(stage, /colorchannelmixer=aa=0\.8/);
  assert.match(stage, /enable='between\(t,0,2\)'/);
  assert.match(stage, /overlay@video0=/);
});

test('a hidden video track is absent from the export graph and reports no overlay input', async () => {
  const { recordingRenderGraph } = await renderApi();
  const base = { source: 'master', segments: [{ start: 0, end: 2000 }],
    camera: { visible: false, x: 0, y: 0, width: .2, height: .2 },
    cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' }, videoOverlays: [layer] } as const;
  const shown = recordingRenderGraph({ width: 320, height: 180, fps: 30 }, [], { ...base, videoTrack: { locked: false, hidden: false } }, false);
  assert.match(shown.graph, /\[joined\]\[overlayVideo0\]overlay@video0=/);
  assert.equal(typeof shown.videoOverlayInput, 'number');
  const hidden = recordingRenderGraph({ width: 320, height: 180, fps: 30 }, [], { ...base, videoTrack: { locked: false, hidden: true } }, false);
  assert.equal(hidden.graph.includes('videoOverlay'), false);
  assert.equal(hidden.videoOverlayInput, undefined);
  // Locking the lane must not change a single exported frame.
  assert.equal(recordingRenderGraph({ width: 320, height: 180, fps: 30 }, [], { ...base, videoTrack: { locked: true, hidden: false } }, false).graph, shown.graph);
});
