import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { WindowFrames, validateWindowPixelFrame, windowSourceHandle } from '../electron/window-frames.ts';
import type { WindowFrameTarget, WindowPixelFrame } from '../electron/window-frames.ts';

function png(width = 32, height = 40): WindowPixelFrame {
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  const chunk = (kind: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(kind), data]), size = Buffer.alloc(4), sum = Buffer.alloc(4);
    size.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const bytes = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(height * (width * 4 + 1)))), chunk('IEND', Buffer.alloc(0))]);
  return { png: bytes, width, height };
}
const initial: WindowFrameTarget = { bounds: { x: 30, y: 40, width: 32, height: 40 },
  physical: { x: 45, y: 60, width: 48, height: 60 }, displays: 'primary-150' };
function fixture() {
  let geometry = structuredClone(initial), created = 0, disposed = 0, sampled = 0;
  const frames = new WindowFrames({
    inspect: async id => { assert.equal(id, '123'); return structuredClone(geometry); },
    create: async id => {
      assert.equal(id, 'window:123:0'); created++;
      let stopped = false;
      return { frame: async () => { sampled++; return png(); }, dispose: async () => { if (!stopped) { disposed++; stopped = true; } } };
    },
  });
  return { frames, setGeometry: (value: WindowFrameTarget) => { geometry = value; },
    counts: () => ({ created, disposed, sampled }) };
}

test('window frame selection rejects screens, malformed IDs and uint64 overflow before metadata or pixels', async () => {
  const frames = new WindowFrames({ inspect: async () => assert.fail('unexpected metadata'), create: async () => assert.fail('unexpected capture') });
  for (const id of ['screen:0:0', 'window:0:0', 'window:01:0', 'window:18446744073709551616:0', 'window:123;exit:0', 'window:123']) {
    await assert.rejects(frames.frame(id), /有效/);
  }
  assert.equal(windowSourceHandle('window:18446744073709551615:0'), '18446744073709551615');
});

test('window frame PNGs preserve exact dimensions and reject empty, mismatched or oversized results', () => {
  const frame = png();
  assert.doesNotThrow(() => validateWindowPixelFrame(frame));
  for (const invalid of [{ ...frame, width: 33 }, { ...frame, height: 0 }, { ...frame, png: Buffer.from('not PNG') },
    { ...frame, width: 8000, height: 8000 }]) assert.throws(() => validateWindowPixelFrame(invalid), /无效/);
});

test('window frames reuse only the chosen worker, refuse source switching and await stop before restart', async () => {
  const { frames, counts } = fixture();
  await frames.frame('window:123:0'); await frames.frame('window:123:0');
  assert.deepEqual(counts(), { created: 1, disposed: 0, sampled: 2 });
  await assert.rejects(frames.frame('window:124:0'), /更换来源/);
  await Promise.all([frames.stop(), frames.stop()]);
  assert.deepEqual(counts(), { created: 1, disposed: 1, sampled: 2 });
  assert.deepEqual(frames.status(), { active: false, taking: false, stopping: false });
  await frames.frame('window:123:0'); await frames.stop();
  assert.equal(counts().created, 2);
});

test('window movement or display changes fail before another worker sample and release the stream', async () => {
  for (const change of [
    { ...initial, bounds: { ...initial.bounds, x: 31 } },
    { ...initial, physical: { ...initial.physical, width: 49 } },
    { ...initial, displays: 'primary-100' },
  ]) {
    const { frames, counts, setGeometry } = fixture();
    await frames.frame('window:123:0'); setGeometry(change);
    await assert.rejects(frames.frame('window:123:0'), /配置已变化/);
    assert.equal(counts().sampled, 1); assert.equal(counts().disposed, 1);
  }
});

test('post-capture geometry changes and dimension mismatches discard the frame and close the worker', async () => {
  let read = 0, stopped = 0;
  const frames = new WindowFrames({
    inspect: async () => ({ ...initial, displays: ++read === 1 ? 'before' : 'after' }),
    create: async () => ({ frame: async () => png(), dispose: async () => { stopped++; } }),
  });
  await assert.rejects(frames.frame('window:123:0'), /当前帧未保留/);
  assert.ok(stopped >= 1);
  const sample = fixture();
  await assert.rejects(sample.frames.frame('window:123:0', { width: 99, height: 40 }), /尺寸发生变化/);
  assert.equal(sample.counts().disposed, 1);
});

test('window frame timeout cancels hung metadata without opening a renderer or waiting indefinitely', async () => {
  const frames = new WindowFrames({ inspect: () => new Promise(() => {}), create: async () => assert.fail('must not open renderer') }, 40);
  await assert.rejects(frames.frame('window:123:0'), /15 秒/);
  assert.equal(frames.status().active, false);
});

test('window frame cancellation cleans up a worker returned after cancellation and emits no pixels', async () => {
  let release!: (worker: any) => void, began!: () => void, disposed = false;
  const ready = new Promise<void>(resolve => { began = resolve; });
  const frames = new WindowFrames({ inspect: async () => initial, create: async () => {
    began(); return new Promise(resolve => { release = resolve; });
  } });
  const pending = frames.frame('window:123:0');
  await ready; const stopped = frames.stop();
  await Promise.all([assert.rejects(pending, /取消/), stopped]);
  release({ frame: async () => assert.fail('late pixel read'), dispose: async () => { disposed = true; } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(disposed, true); assert.equal(frames.status().active, false);
});

test('a graceful stop lets the capture in flight finish instead of rejecting it', async () => {
  let release!: (frame: WindowPixelFrame) => void, began!: () => void;
  const ready = new Promise<void>(resolve => { began = resolve; });
  let disposed = 0;
  const frames = new WindowFrames({ inspect: async () => initial, create: async () => ({
    frame: async () => { began(); return new Promise(resolve => { release = resolve; }); },
    dispose: async () => { disposed++; },
  }) });
  const pending = frames.frame('window:123:0'); await ready;
  // Stopping while a capture is running is what a user's "finish" click does; that frame belongs to
  // the session that is ending, so it is delivered instead of being turned into a rejection.
  const stopped = frames.stop(500);
  release(png());
  assert.equal((await pending).width, 32);
  await stopped;
  assert.equal(disposed, 1);
  assert.deepEqual(frames.status(), { active: false, taking: false, stopping: false });
});

test('a graceful stop still interrupts a capture that never answers', async () => {
  let began!: () => void;
  const ready = new Promise<void>(resolve => { began = resolve; });
  const frames = new WindowFrames({ inspect: async () => initial, create: async () => ({
    frame: () => { began(); return new Promise<WindowPixelFrame>(() => {}); },
    dispose: async () => {},
  }) });
  const pending = frames.frame('window:123:0'); await ready;
  await Promise.all([assert.rejects(pending, /停止或取消/), frames.stop(20)]);
  assert.equal(frames.status().active, false);
});

test('window frame concurrent reads are refused and failed cleanup does not look successful', async () => {
  let release!: (frame: WindowPixelFrame) => void, began!: () => void;
  const ready = new Promise<void>(resolve => { began = resolve; });
  const frames = new WindowFrames({ inspect: async () => initial, create: async () => ({
    frame: async () => { began(); return new Promise(resolve => { release = resolve; }); },
    dispose: async () => { throw new Error('cleanup failed'); },
  }) });
  const pending = frames.frame('window:123:0'); await ready;
  await assert.rejects(frames.frame('window:123:0'), /正在进行/);
  release(png()); await pending;
  await assert.rejects(frames.stop(), /cleanup failed/);
  assert.equal(frames.status().active, false);
});
