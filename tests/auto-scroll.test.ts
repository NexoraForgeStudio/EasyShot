import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as scroll from '../src/shared/scroll.ts';
import type { PixelFrame } from '../src/shared/scroll.ts';

type Options = {
  signal: AbortSignal;
  capture: () => Promise<PixelFrame>;
  step: () => Promise<void>;
  append: (frame: PixelFrame, offset: number) => Promise<void>;
  wait: (ms: number, signal: AbortSignal) => Promise<void>;
  deadline?: number;
};
async function run(options: Options): Promise<string> {
  const action: unknown = Reflect.get(scroll, 'runAutoScroll');
  assert.equal(typeof action, 'function', 'bounded automatic capture loop is not implemented');
  return (action as (options: Options) => Promise<string>)(options);
}
function frame(start: number, height = 120): PixelFrame {
  const width = 64, data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const seed = Math.imul(y + start + 13, 2654435761) ^ Math.imul(x + 11, 1597334677);
    const i = (y * width + x) * 4;
    data.set([(seed >>> 8) % 240, (seed >>> 16) % 240, (seed >>> 24) % 240, 255], i);
  }
  return { width, height, data };
}
const wait = async () => {};

test('automatic selection validates exact source dimensions and crop boundaries', () => {
  const action: unknown = Reflect.get(scroll, 'scrollSelection');
  assert.equal(typeof action, 'function', 'automatic selection validation is missing');
  const parse = action as (rect: unknown, size: unknown) => { x: number; y: number; width: number; height: number };
  assert.deepEqual(parse({ x: 4, y: 8, width: 40, height: 80 }, { width: 64, height: 120 }), { x: 4 / 64, y: 8 / 120, width: 40 / 64, height: 80 / 120 });
  for (const rect of [{ x: -1, y: 0, width: 40, height: 80 }, { x: 40, y: 0, width: 40, height: 80 }, { x: 0, y: 0, width: 40.5, height: 80 }, { x: 0, y: 0, width: 40, height: NaN }]) {
    assert.throws(() => parse(rect, { width: 64, height: 120 }), /区域|选区/);
  }
  assert.throws(() => parse({ x: 0, y: 0, width: 40, height: 80 }, { width: 30001, height: 120 }), /上限/);
});

test('automatic capture appends only new rows and stops after three unchanged scrolls', async () => {
  let start = 0, steps = 0;
  const added: number[] = [];
  const result = await run({
    signal: new AbortController().signal, wait,
    capture: async () => frame(start),
    step: async () => { steps++; start = Math.min(90, start + 43); },
    append: async (_frame, offset) => { added.push(offset); },
  });
  assert.equal(result, 'unchanged');
  assert.deepEqual(added, [120, 43, 43, 4]);
  assert.equal(steps, 6);
});

test('canceling an in-flight capture does not append late pixels', async () => {
  const controller = new AbortController();
  const added: number[] = [];
  let stepping = false;
  await assert.rejects(run({
    signal: controller.signal, wait,
    capture: async () => { if (stepping) controller.abort(); return frame(stepping ? 43 : 0); },
    step: async () => { stepping = true; },
    append: async (_frame, offset) => { added.push(offset); },
  }), { name: 'AbortError' });
  assert.deepEqual(added, [120]);
});

test('unstable animation is rejected without adding an uncertain frame', async () => {
  let index = 0, appended = 0;
  await assert.rejects(run({
    signal: new AbortController().signal, wait,
    capture: async () => frame(43 * index++),
    step: async () => {},
    append: async () => { appended++; },
  }), /稳定|动画/);
  assert.equal(appended, 0);
});

// A whole-window selection: fixed title bar and status bar, a clock ticking inside the title bar, and
// only the middle strip scrolling. Captured frames are what the user actually framed.
function windowFrame(start: number, clock = 0, width = 480, height = 270, top = 100, bottom = 60) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    if (y < top || y >= height - bottom) { const value = (x * 5 + y * 3) % 70; data.set([36 + value, 48 + value, 62 + value, 255], i); continue; }
    const docY = y + start - top, line = Math.floor(docY / 18), glyphY = docY % 18;
    const contentX = x - 24, glyph = Math.floor(contentX / 7), glyphX = contentX % 7;
    const seed = Math.imul(line + 17, 2654435761) ^ Math.imul(glyph + 3, 1597334677);
    if (contentX >= 0 && glyph < 30 + (line * 5 % 40) && glyphY >= 3 && glyphY < 12 && glyphX < 5
      && ((seed >>> ((glyphY + glyphX * 2) % 24)) & 1)) data.set([28, 36, 44, 255], i);
  }
  for (let y = 10; y < 18; y++) for (let x = 300; x < 314; x++) data.set((x + y + clock) % 3 ? [20, 20, 20, 255] : [230, 230, 230, 255], (y * width + x) * 4);
  return { width, height, data };
}

type BandOptions = Options & { reset: () => void; narrowed: (band: { start: number; end: number }) => void };
async function runBanded(options: BandOptions): Promise<string> {
  const action = Reflect.get(scroll, 'runAutoScroll') as (options: BandOptions) => Promise<string>;
  assert.equal(typeof action, 'function');
  return action(options);
}

test('automatic capture drops fixed chrome before the first stitched frame', async () => {
  let start = 0, ticks = 0, resets = 0;
  const bands: { start: number; end: number }[] = [], added: { height: number; offset: number }[] = [];
  const result = await runBanded({
    signal: new AbortController().signal, wait,
    capture: async () => windowFrame(start, ticks++),
    step: async () => { start = Math.min(90, start + 43); },
    append: async (frame, offset) => { added.push({ height: frame.height, offset }); },
    reset: () => { resets++; },
    narrowed: band => { bands.push(band); },
  });
  assert.equal(result, 'unchanged');
  // One band for the session, announced before anything was appended: nothing had to be discarded.
  assert.equal(bands.length, 1);
  assert.ok(bands[0].start >= 100 && bands[0].start < 110 && bands[0].end <= 210 && bands[0].end > 200, JSON.stringify(bands[0]));
  assert.equal(resets, 0);
  // The stitch starts at the strip height, not the framed window height, and still walks the same steps.
  assert.deepEqual(added.map(item => item.offset), [bands[0].end - bands[0].start, 43, 43, 4]);
  assert.ok(added.every(item => item.height === bands[0].end - bands[0].start));
});

test('a resized source is rejected while preserving already accepted rows', async () => {
  let resized = false;
  const added: number[] = [];
  await assert.rejects(run({
    signal: new AbortController().signal, wait,
    capture: async () => resized ? { width: 63, height: 120, data: new Uint8ClampedArray(63 * 120 * 4) } : frame(0),
    step: async () => { resized = true; },
    append: async (_frame, offset) => { added.push(offset); },
  }), /尺寸/);
  assert.deepEqual(added, [120]);
});

test('an endless page stops at the bounded scroll count', async () => {
  let start = 0, steps = 0;
  assert.equal(await run({
    signal: new AbortController().signal, wait,
    capture: async () => frame(start),
    step: async () => { start += 43; steps++; },
    append: async () => {},
  }), 'limit');
  // Compact steps are a small share of the viewport, so the same 30000-pixel budget needs more
  // frames than the old half-viewport steps did; the deadline still bounds the wall clock.
  assert.equal(steps, 200);
});

// The allowance is owned by the capture side, which hands the same instant to the renderer's loop. A
// budget that is already spent must stop the loop before it sends a wheel step the capture side will
// refuse, so the failure is reported once instead of scrolling a page nothing is recording.
test('an exhausted deadline stops before the first wheel step', async () => {
  let steps = 0;
  assert.equal(await run({
    signal: new AbortController().signal, wait, deadline: Date.now() - 1,
    capture: async () => frame(0),
    step: async () => { steps++; },
    append: async () => {},
  }), 'limit');
  assert.equal(steps, 0);
});

test('a single unmatched frame is retried without another wheel step and still recovers', async () => {
  let start = 0, steps = 0;
  const overrides: number[] = [], added: number[] = [];
  assert.equal(await run({
    signal: new AbortController().signal, wait,
    capture: async () => frame(overrides.length ? overrides.shift()! : start),
    step: async () => { steps++; start = start === 0 ? 43 : 60; if (start === 43) overrides.push(700, 700); },
    append: async (_frame, offset) => { added.push(offset); },
  }), 'unchanged');
  // The page had already moved when the bad frame arrived, so the retry only recaptures it.
  assert.deepEqual(added, [120, 43, 17]);
});

test('automatic capture stops after three consecutive alignment failures and keeps accepted rows', async () => {
  let start = 0, steps = 0;
  const added: number[] = [];
  await assert.rejects(run({
    signal: new AbortController().signal, wait,
    capture: async () => frame(start),
    step: async () => { steps++; start = 700; },
    append: async (_frame, offset) => { added.push(offset); },
  }), /连续 3 次无法对齐/);
  assert.deepEqual(added, [120]);
  assert.equal(steps, 1, 'the retries recapture the moved page instead of scrolling it farther away');
});

test('a viewport that goes blank advances by the last step, then stops at one viewport of blank rows', async () => {
  let start = 0, blank = false, moved = false;
  const added: number[] = [];
  function page(): PixelFrame {
    if (!blank) return frame(start);
    const width = 64, data = new Uint8ClampedArray(width * 120 * 4).fill(255);
    return { width, height: 120, data };
  }
  assert.equal(await run({
    signal: new AbortController().signal, wait,
    capture: async () => page(),
    step: async () => { if (moved) blank = true; else { start = 43; moved = true; } },
    append: async (_frame, offset) => { added.push(offset); },
  }), 'unchanged');
  // 43 real rows, then blank page without content to align: The matcher borrows the last travel, but only
  // up to one viewport, so a page that ends in white space cannot grow to the height limit.
  assert.deepEqual(added, [120, 43, 43, 43]);
});

test('automatic capture refuses the row that would exceed the actual 30000-pixel bound', async () => {
  let start = 0, height = 0;
  await assert.rejects(run({
    signal: new AbortController().signal, wait,
    capture: async () => frame(start, 1000),
    step: async () => { start += 450; },
    append: async (_frame, offset) => { height += offset; },
  }), /30000/);
  assert.equal(height, 29800);
});
