import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as input from '../src/shared/recording-effects.ts';

test('native input messages permit only bounded pointer data and whitelisted shortcut labels', () => {
  assert.equal(typeof input.parseRecordingInput, 'function', 'input event validation must exist');
  assert.deepEqual(input.parseRecordingInput({ type: 'click', x: -10, y: 20, bounds: { x: -100, y: 0, width: 200, height: 100 } }),
    { type: 'click', x: -10, y: 20, bounds: { x: -100, y: 0, width: 200, height: 100 } });
  assert.deepEqual(input.parseRecordingInput({ type: 'shortcut', label: 'Cmd+Shift+9' }), { type: 'shortcut', label: 'Cmd+Shift+9' });
  for (const value of [{ type: 'shortcut', label: 'password' }, { type: 'text', text: 'private' }, { type: 'shortcut', label: 'A' },
    { type: 'pointer', x: NaN, y: 0, bounds: { x: 0, y: 0, width: 100, height: 100 } }]) assert.throws(() => input.parseRecordingInput(value), /输入/);
});

test('zoom geometry maps negative desktop coordinates and clamps viewport without exposing outside source', () => {
  assert.equal(typeof input.zoomViewport, 'function', 'bounded zoom must exist');
  assert.deepEqual(input.zoomViewport(800, 400, { x: 1, y: 1 }, 2), { x: 400, y: 200, width: 400, height: 200 });
  assert.deepEqual(input.zoomViewport(800, 400, { x: 0, y: 0 }, 2), { x: 0, y: 0, width: 400, height: 200 });
});

// The macOS input helper is a standalone easyshot-input binary. Windows routes every role through
// easyshot-win.exe, whose --self-test reports the same labelling contract in tests/windows-native.test.ts.
test('native helper self-test excludes typed text and modifier-free keys before IPC', { skip: process.platform !== 'darwin' }, () => {
  const result = execFileSync(`vendor/input/${process.platform}-${process.arch}/easyshot-input`, ['--self-test'], { encoding: 'utf8' });
  const data = JSON.parse(result);
  assert.equal(data.plain, null);
  assert.equal(data.shiftOnly, null);
  assert.equal(data.shortcut, 'Cmd+Shift+9');
  assert.equal(data.unknown, null);
});
