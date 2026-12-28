import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

test('recording controls share one bottom-centered horizontal bar on the recorded display', async () => {
  const path = new URL('../src/shared/recording-desktop.ts', import.meta.url);
  assert.ok(existsSync(path), 'recording control placement must exist');
  const { recordingControlBounds, RECORDING_HUD_SIZE } = await import(path.href);
  const screen = { x: 0, y: 0, width: 1440, height: 900 };
  const full = recordingControlBounds([screen], screen);
  assert.deepEqual(full, { x: 310, y: 780, ...RECORDING_HUD_SIZE });
  const second = { x: -1440, y: -200, width: 1440, height: 900 };
  const onSecond = recordingControlBounds([screen, second], second);
  assert.ok(onSecond.x < 0 && onSecond.x + onSecond.width <= 0);
  assert.ok(onSecond.y >= second.y && onSecond.y + onSecond.height <= second.y + second.height);
  assert.equal(onSecond.y + onSecond.height, second.y + second.height - 24);
  const region = { x: 300, y: 200, width: 800, height: 400 };
  const controls = recordingControlBounds([screen], region);
  assert.equal(controls.x, 310);
  assert.ok(controls.x >= screen.x && controls.x + controls.width <= screen.x + screen.width);
  assert.deepEqual(recordingControlBounds([screen]), { x: 310, y: 780, ...RECORDING_HUD_SIZE });
  const tiny = recordingControlBounds([{ x: 5, y: 7, width: 100, height: 100 }]);
  assert.ok(tiny.x >= 5 && tiny.y >= 7 && tiny.width > 0 && tiny.height > 0
    && tiny.x + tiny.width <= 105 && tiny.y + tiny.height <= 107);
});

test('recording progress accepts only actual lifecycle states and bounded elapsed time', async () => {
  const path = new URL('../src/shared/recording-desktop.ts', import.meta.url);
  assert.ok(existsSync(path), 'recording progress validation must exist');
  const { parseRecordingProgress } = await import(path.href);
  for (const state of ['preparing', 'recording', 'paused', 'finishing']) {
    assert.deepEqual(parseRecordingProgress({ state, elapsedMs: 1234 }), { state, elapsedMs: 1234 });
  }
  for (const value of [null, {}, { state: 'done', elapsedMs: 0 }, { state: 'recording', elapsedMs: -1 }, { state: 'paused', elapsedMs: NaN }, { state: 'recording', elapsedMs: 1800001 }]) {
    assert.throws(() => parseRecordingProgress(value), /无效/);
  }
});
