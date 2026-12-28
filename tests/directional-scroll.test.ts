import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as scroll from '../src/shared/scroll.ts';
import type { PixelFrame, ScrollAxis, ScrollPlacement } from '../src/shared/scroll.ts';

function frame(start: number, axis: ScrollAxis, width = 64, height = 120): PixelFrame {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const seed = Math.imul(y + (axis === 'vertical' ? start : 0) + 13, 2654435761)
      ^ Math.imul(x + (axis === 'horizontal' ? start : 0) + 11, 1597334677);
    data.set([(seed >>> 8) % 240, (seed >>> 16) % 240, (seed >>> 24) % 240, 255], (y * width + x) * 4);
  }
  return { width, height, data };
}

function plan(state: ScrollPlacement['state'] | undefined, next: PixelFrame, axis: ScrollAxis): ScrollPlacement {
  assert.equal(typeof scroll.planScrollFrame, 'function', 'bidirectional composition planning is not implemented');
  return scroll.planScrollFrame(state, next, axis);
}

function render(current: PixelFrame | undefined, next: PixelFrame, placement: ScrollPlacement): PixelFrame {
  if (!placement.added) return current!;
  const { width, height, previous, source, destination } = placement;
  const data = new Uint8ClampedArray(width * height * 4);
  if (current) for (let y = 0; y < current.height; y++) {
    data.set(current.data.subarray(y * current.width * 4, (y + 1) * current.width * 4), ((y + previous.y) * width + previous.x) * 4);
  }
  for (let y = 0; y < source.height; y++) {
    const start = ((source.y + y) * next.width + source.x) * 4;
    data.set(next.data.subarray(start, start + source.width * 4), ((destination.y + y) * width + destination.x) * 4);
  }
  return { width, height, data };
}

function withChrome(image: PixelFrame, axis: ScrollAxis): PixelFrame {
  const result = { ...image, data: new Uint8ClampedArray(image.data) };
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const position = axis === 'vertical' ? y : x, length = axis === 'vertical' ? image.height : image.width;
    if (position < 12 || position >= length - 12) result.data.set([32, 48, 64, 255], (y * image.width + x) * 4);
  }
  return result;
}

for (const axis of ['vertical', 'horizontal'] as const) {
  test(`${axis} matching detects signed motion and duplicates`, () => {
    assert.equal(typeof scroll.findDirectionalScrollOffset, 'function', 'signed-axis matching is not implemented');
    for (const start of [-43, -7, -1, 0, 1, 7, 43]) {
      assert.equal(scroll.findDirectionalScrollOffset(frame(0, axis), frame(start, axis), axis).offset, start);
    }
  });

  test(`${axis} reversal tracks the viewport without duplicating already captured content`, () => {
    let state: ScrollPlacement['state'] | undefined, output: PixelFrame | undefined;
    let min = 0, max = 0, extensions = 0;
    for (const start of [0, 43, 86, 43, 0, -43, -86, -43, 0, 43, 86, 129]) {
      const next = frame(start, axis), placement = plan(state, next, axis);
      const oldSpan = max - min;
      min = Math.min(min, start); max = Math.max(max, start);
      assert.equal(placement.added, state ? max - min - oldSpan : axis === 'vertical' ? 120 : 64);
      output = render(output, next, placement); state = placement.state;
      assert.equal(state.position, start);
      const expected = frame(min, axis, axis === 'horizontal' ? 64 + max - min : 64, axis === 'vertical' ? 120 + max - min : 120);
      assert.deepEqual(output, expected);
      if (placement.added) extensions++;
    }
    assert.equal(extensions, 6);
  });

  test(`${axis} rejects unrelated content and preserves the accepted state for retry`, () => {
    const first = plan(undefined, frame(0, axis), axis);
    const before = structuredClone(first.state);
    assert.throws(() => plan(first.state, frame(700, axis), axis), /重叠|匹配|重复/);
    assert.deepEqual(first.state, before);
    assert.equal(plan(first.state, frame(-43, axis), axis).added, 43);
    assert.throws(() => plan(first.state, frame(0, axis, 63), axis), /尺寸/);
    assert.throws(() => plan(first.state, frame(0, axis), axis === 'vertical' ? 'horizontal' : 'vertical'), /方向|轴/);
  });

  test(`${axis} rejects periodic content ambiguous in either direction`, () => {
    const previous = frame(0, axis), source = frame(0, axis, 10, 20);
    for (let y = 0; y < previous.height; y++) for (let x = 0; x < previous.width; x++) {
      previous.data.set(source.data.subarray(((y % 10) * 10 + x % 10) * 4, ((y % 10) * 10 + x % 10) * 4 + 4), (y * previous.width + x) * 4);
    }
    const next = { ...previous, data: new Uint8ClampedArray(previous.data) };
    for (let y = 0; y < next.height; y++) for (let x = 0; x < next.width; x++) {
      const sx = axis === 'horizontal' ? (x + 4) % 10 : x;
      const sy = axis === 'vertical' ? (y + 4) % 10 : y;
      next.data.set(previous.data.subarray((sy * next.width + sx) * 4, (sy * next.width + sx) * 4 + 4), (y * next.width + x) * 4);
    }
    assert.throws(() => plan(plan(undefined, previous, axis).state, next, axis), /重复|匹配/);
  });

  test(`${axis} bidirectional seams leave fixed edge bars only at the outside of the union`, () => {
    let state: ScrollPlacement['state'] | undefined, output: PixelFrame | undefined;
    for (const start of [0, 43, 0, -43, 0, 43, 86]) {
      const next = withChrome(frame(start, axis, 160, 240), axis), placement = plan(state, next, axis);
      output = render(output, next, placement); state = placement.state;
    }
    assert.deepEqual(output, withChrome(frame(-43, axis, axis === 'horizontal' ? 289 : 160, axis === 'vertical' ? 369 : 240), axis));
  });

  test(`${axis} directional matching tolerates small pixel noise`, () => {
    const previous = frame(0, axis), next = frame(-43, axis);
    for (let i = 0; i < next.data.length; i++) if (i % 4 !== 3) next.data[i] += 2;
    assert.equal(scroll.findDirectionalScrollOffset(previous, next, axis).offset, -43);
  });

  test(`${axis} refuses an ambiguous forward match even when reverse alignment is unique`, () => {
    function mixed(start: number): PixelFrame {
      const width = axis === 'horizontal' ? 120 : 64, height = axis === 'vertical' ? 120 : 64;
      const data = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const world = (axis === 'vertical' ? y : x) + start;
        const coordinate = world >= 0 && world <= 77 ? world : 1000 + ((world % 10) + 10) % 10;
        const seed = Math.imul(coordinate + 13, 2654435761) ^ Math.imul((axis === 'vertical' ? x : y) + 11, 1597334677);
        data.set([(seed >>> 8) % 240, (seed >>> 16) % 240, (seed >>> 24) % 240, 255], (y * width + x) * 4);
      }
      return { width, height, data };
    }
    assert.throws(() => scroll.findDirectionalScrollOffset(mixed(0), mixed(-43), axis), /重复|匹配/);
    assert.throws(() => scroll.findDirectionalScrollOffset(mixed(-43), mixed(0), axis), /重复|匹配/);
  });
}

test('directional matching validates axis and frame pixels before transforming them', () => {
  assert.equal(typeof scroll.findDirectionalScrollOffset, 'function');
  assert.throws(() => scroll.findDirectionalScrollOffset(frame(0, 'vertical'), { ...frame(43, 'vertical'), data: new Uint8ClampedArray(1) }, 'horizontal'), /尺寸/);
  assert.throws(() => Reflect.apply(scroll.findDirectionalScrollOffset, null, [frame(0, 'vertical'), frame(43, 'vertical'), 'diagonal']), /方向|轴/);
  assert.throws(() => plan(undefined, frame(0, 'horizontal', 8), 'horizontal'), /20|尺寸/);
});

test('continuous horizontal sampling passes union placements, including covered reverse motion, without posting input', async () => {
  const controller = new AbortController();
  const placements: { offset: number; added: number; width: number }[] = [];
  const starts = [43, 0, -43, 0, 43, 86];
  let index = 0;
  await assert.rejects(scroll.runManualScroll({
    axis: 'horizontal', signal: controller.signal, initial: frame(0, 'horizontal'), deadline: Date.now() + 120000,
    wait: async () => {}, status: async () => {},
    capture: async () => { if (index === starts.length) controller.abort(); return frame(starts[index++] ?? 86, 'horizontal'); },
    append: async (_next, offset, _seam, placement) => {
      assert.ok(placement, 'manual sampling must pass the shared union layout to its renderer');
      placements.push({ offset, added: placement.added, width: placement.width });
    },
  }), { name: 'AbortError' });
  assert.deepEqual(placements, [
    { offset: 64, added: 64, width: 64 },
    { offset: 43, added: 43, width: 107 },
    { offset: -43, added: 0, width: 107 },
    { offset: -43, added: 43, width: 150 },
    { offset: 43, added: 0, width: 150 },
    { offset: 43, added: 0, width: 150 },
    { offset: 43, added: 43, width: 193 },
  ]);
});

test('bidirectional union bounds reject the first extension beyond 30000 pixels', async () => {
  for (const axis of ['vertical', 'horizontal'] as const) {
    const width = axis === 'horizontal' ? 1000 : 64, height = axis === 'vertical' ? 1000 : 64;
    let state = plan(undefined, frame(0, axis, width, height), axis).state;
    for (let start = -450; start >= -28800; start -= 450) state = plan(state, frame(start, axis, width, height), axis).state;
    assert.equal(state.end - state.start, 29800);
    assert.throws(() => plan(state, frame(-29250, axis, width, height), axis), /30000/);
    assert.equal(state.end - state.start, 29800);
  }
});
