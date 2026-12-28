import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runManualScroll as run } from '../src/shared/scroll.ts';
import type { PixelFrame, ScrollBand } from '../src/shared/scroll.ts';
function frame(start: number, height = 120): PixelFrame {
  const width = 64, data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const seed = Math.imul(y + start + 13, 2654435761) ^ Math.imul(x + 11, 1597334677);
    data.set([(seed >>> 8) % 240, (seed >>> 16) % 240, (seed >>> 24) % 240, 255], (y * width + x) * 4);
  }
  return { width, height, data };
}
// A whole window: fixed title bar on top, fixed status bar at the bottom, text scrolling between them.
function windowFrame(start: number): PixelFrame {
  const width = 200, height = 160, top = 40, bottom = 24, data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    if (y < top || y >= height - bottom) { const value = (x * 5 + y * 3) % 70; data.set([36 + value, 48 + value, 62 + value, 255], i); continue; }
    const docY = y + start - top, line = Math.floor(docY / 14), glyphY = docY % 14;
    const contentX = x - 12, glyph = Math.floor(contentX / 7), glyphX = contentX % 7;
    const seed = Math.imul(line + 17, 2654435761) ^ Math.imul(glyph + 3, 1597334677);
    if (contentX >= 0 && glyph < 14 + (line * 5 % 12) && glyphY >= 3 && glyphY < 11 && glyphX < 5
      && ((seed >>> ((glyphY + glyphX * 2) % 24)) & 1)) data.set([28, 36, 44, 255], i);
  }
  return { width, height, data };
}
const wait = async () => {};
const status = async (_message: string) => {};

test('continuous manual sampling tolerates pauses and appends only new rows without issuing scroll steps', async () => {
  const controller = new AbortController(), added: number[] = [];
  const offsets = [0, 0, 0, 0, 43, 43, 86, 90];
  let index = 0;
  await assert.rejects(run({
    signal: controller.signal, initial: frame(0), deadline: Date.now() + 120000, wait, status,
    capture: async () => { if (index === offsets.length) controller.abort(); return frame(offsets[index++] ?? 90); },
    append: async (_frame, offset) => { added.push(offset); },
  }), { name: 'AbortError' });
  assert.deepEqual(added, [120, 43, 43, 4]);
  assert.equal(index, offsets.length + 1);
});

test('manual cancellation discards an in-flight frame instead of appending late pixels', async () => {
  const controller = new AbortController(), added: number[] = [];
  await assert.rejects(run({
    signal: controller.signal, initial: frame(0), deadline: Date.now() + 120000, wait, status,
    capture: async () => { controller.abort(); return frame(43); },
    append: async (_frame, offset) => { added.push(offset); },
  }), { name: 'AbortError' });
  assert.deepEqual(added, [120]);
});

test('a transient unmatched moving frame reports waiting and recovers from the last accepted image', async () => {
  const controller = new AbortController(), added: number[] = [], messages: string[] = [];
  let index = 0;
  await assert.rejects(run({
    signal: controller.signal, initial: frame(0), deadline: Date.now() + 120000, wait,
    status: async message => { messages.push(message); },
    capture: async () => { if (index === 2) controller.abort(); return frame(index++ === 0 ? 700 : 43); },
    append: async (_frame, offset) => { added.push(offset); },
  }), { name: 'AbortError' });
  assert.deepEqual(added, [120, 43]);
  assert.match(messages[0], /稳定|等待|滚动/);
  assert.equal(messages.at(-1), '');
});

test('a brief repeated unmatched frame can settle and recover instead of stopping after two samples', async t => {
  const controller = new AbortController(), added: number[] = [];
  let now = 0, captures = 0;
  t.mock.method(Date, 'now', () => now);
  await assert.rejects(run({
    signal: controller.signal, initial: frame(0), deadline: 120000,
    wait: async ms => { now += ms; }, status,
    capture: async () => { if (captures === 4) controller.abort(); return frame(captures++ < 3 ? 700 : 43); },
    append: async (_frame, offset) => { added.push(offset); },
  }), { name: 'AbortError' });
  assert.deepEqual(added, [120, 43]);
});

// Losing the overlap is a scrolling state, not a failed capture: The app keeps the session alive so the
// user can pause, ease back and let the preview resume. The accepted rows stay, one message explains
// the wait, and only the deadline ends the session.
test('lost overlap keeps accepted rows and asks the user to realign until the deadline', async t => {
  const added: number[] = [], messages: string[] = [];
  let captures = 0, now = 0;
  t.mock.method(Date, 'now', () => now);
  assert.equal(await run({
    signal: new AbortController().signal, initial: frame(0), deadline: 120000,
    wait: async ms => { now += ms; },
    status: async message => { messages.push(message); },
    capture: async () => { captures++; return frame(700); },
    append: async (_frame, offset) => { added.push(offset); },
  }), 'limit');
  assert.deepEqual(added, [120]);
  assert.equal(messages.length, 1, 'the wait is explained once, not once per sampled frame');
  assert.match(messages[0], /重新对齐|暂停|回退/);
  assert.equal(now, 120000);
  assert.equal(captures, 1199);
});

test('continuous animation is never appended and cannot run past the deadline', async t => {
  const added: number[] = [], messages: string[] = [];
  let captures = 0, now = 0;
  t.mock.method(Date, 'now', () => now);
  assert.equal(await run({
    signal: new AbortController().signal, initial: frame(0), deadline: 120000,
    wait: async ms => { now += ms; },
    status: async message => { messages.push(message); },
    capture: async () => frame(700 + 200 * captures++),
    append: async (_frame, offset) => { added.push(offset); },
  }), 'limit');
  assert.deepEqual(added, [120]);
  assert.equal(messages.length, 1);
  assert.equal(now, 120000);
  assert.equal(captures, 1199);
});

test('a resized or malformed manual frame is not treated as recoverable animation', async () => {
  for (const invalid of [{ width: 63, height: 120, data: new Uint8ClampedArray(63 * 120 * 4) }, { ...frame(43), data: new Uint8ClampedArray(1) }]) {
    const added: number[] = [];
    await assert.rejects(run({
      signal: new AbortController().signal, initial: frame(0), deadline: Date.now() + 120000, wait, status,
      capture: async () => invalid,
      append: async (_frame, offset) => { added.push(offset); },
    }), /尺寸/);
    assert.deepEqual(added, [120]);
  }
});

test('manual sampling stops at the exact two-minute deadline even if the user never scrolls', async t => {
  let now = 0, captures = 0;
  t.mock.method(Date, 'now', () => now);
  assert.equal(await run({
    signal: new AbortController().signal, initial: frame(0), deadline: 120000, status,
    wait: async ms => { now += ms; },
    capture: async () => { captures++; return frame(0); },
    append: async () => {},
  }), 'limit');
  assert.equal(now, 120000);
  assert.equal(captures, 1199);
});

test('manual sampling includes capture cost in its cadence instead of adding another fixed delay', async t => {
  let now = 0;
  const controller = new AbortController(), waits: number[] = [], starts: number[] = [];
  t.mock.method(Date, 'now', () => now);
  await assert.rejects(run({
    signal: controller.signal, initial: frame(0), deadline: 120000, status,
    wait: async ms => { waits.push(ms); now += ms; },
    capture: async () => {
      starts.push(now); now += 170;
      if (starts.length === 3) controller.abort();
      return frame(0);
    },
    append: async () => {},
  }), { name: 'AbortError' });
  assert.deepEqual(waits, [100, 0, 0]);
  assert.deepEqual(starts, [100, 270, 440]);
});

test('manual sampling stops after 100 additions without exceeding the monitor frame limit', async () => {
  let offset = 0, appended = 0;
  assert.equal(await run({
    signal: new AbortController().signal, initial: frame(0), deadline: Date.now() + 120000, wait, status,
    capture: async () => frame(offset += 43),
    append: async () => { appended++; },
  }), 'limit');
  assert.equal(appended, 101);
});

test('a manual frame returning after the deadline is not appended', async t => {
  let now = 0;
  const added: number[] = [];
  t.mock.method(Date, 'now', () => now);
  assert.equal(await run({
    signal: new AbortController().signal, initial: frame(0), deadline: 250, status,
    wait: async () => { now = 200; },
    capture: async () => { now = 300; return frame(43); },
    append: async (_frame, offset) => { added.push(offset); },
  }), 'limit');
  assert.deepEqual(added, [120]);
});

test('manual sampling refuses the addition that would exceed 30000 pixels without changing accepted height', async () => {
  let start = 0, height = 0;
  await assert.rejects(run({
    signal: new AbortController().signal, initial: frame(0, 1000), deadline: Date.now() + 120000, wait, status,
    capture: async () => frame(start += 450, 1000),
    append: async (_frame, offset) => { height += offset; },
  }), /30000/);
  assert.equal(height, 29800);
});

test('a whole-window selection narrows to the scrolling strip once the motion reveals it', async () => {
  const controller = new AbortController(), appends: { height: number; offset: number }[] = [];
  const offsets = [0, 30, 60, 90];
  let resets = 0, band: ScrollBand | undefined, index = 0;
  await assert.rejects(run({
    signal: controller.signal, initial: windowFrame(0), deadline: Date.now() + 120000, wait, status,
    capture: async () => { if (index === offsets.length) controller.abort(); return windowFrame(offsets[index++] ?? 90); },
    append: async (next, offset) => { appends.push({ height: next.height, offset }); },
    reset: () => { resets++; appends.length = 0; },
    narrowed: value => { band = value; },
  }), { name: 'AbortError' });
  assert.equal(resets, 1, 'the strip is found once, and the stitch is rebuilt from it exactly once');
  assert.ok(band && band.start >= 40 && band.start < 50, `strip start ${band?.start}`);
  assert.ok(band && band.end <= 136 && band.end > 126, `strip end ${band?.end}`);
  const strip = band!.end - band!.start;
  // Everything handed to the renderer after the reset is the strip: the fixed bars are gone, so they
  // cannot be repeated once per captured frame.
  assert.deepEqual(appends.map(item => item.height), appends.map(() => strip));
  assert.equal(appends[0]?.offset, strip);
  assert.deepEqual(appends.slice(1).map(item => item.offset), [30, 30, 30]);
});

test('without a renderer that can restart, a manual capture keeps the whole window instead of cropping it', async () => {
  const controller = new AbortController(), heights: number[] = [];
  const offsets = [0, 30, 60];
  let index = 0, narrowed = 0;
  await assert.rejects(run({
    signal: controller.signal, initial: windowFrame(0), deadline: Date.now() + 120000, wait, status,
    capture: async () => { if (index === offsets.length) controller.abort(); return windowFrame(offsets[index++] ?? 60); },
    append: async next => { heights.push(next.height); },
    narrowed: () => { narrowed++; },
  }), { name: 'AbortError' });
  assert.equal(narrowed, 0);
  assert.deepEqual(heights, heights.map(() => 160));
});
