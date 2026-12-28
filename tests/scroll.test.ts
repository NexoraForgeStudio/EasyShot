import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findScrollOffset, planBandRestart, validateLongImage } from '../src/shared/scroll.ts';

function frame(start: number, width = 64, height = 120, noise = 0) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    const seed = Math.imul(y + start + 13, 2654435761) ^ Math.imul(x + 11, 1597334677);
    data[i] = ((seed >>> 8) % 240) + noise;
    data[i + 1] = ((seed >>> 16) % 240) + noise;
    data[i + 2] = ((seed >>> 24) % 240) + noise;
    data[i + 3] = 255;
  }
  return { width, height, data };
}

function documentFrame(start: number, chrome = false, animation = false) {
  const width = 640, height = 480, data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    if (chrome && (y < 56 || x < 136 || y >= height - 24)) {
      const seed = Math.imul(x + 19, 1597334677) ^ Math.imul(y + 5, 2654435761);
      data.set([32 + (seed >>> 8) % 100, 48 + (seed >>> 16) % 100, 64 + (seed >>> 24) % 100, 255], i);
      continue;
    }
    const docY = y + start - (chrome ? 56 : 0), line = Math.floor(docY / 27), glyphY = docY % 27;
    const contentX = x - (chrome ? 160 : 32), glyph = Math.floor(contentX / 9), glyphX = contentX % 9;
    const seed = Math.imul(line + 17, 2654435761) ^ Math.imul(glyph + 3, 1597334677);
    if (contentX >= 0 && glyph < 18 + (line * 7 % 28) && glyphY >= 5 && glyphY < 17 && glyphX < 6
      && ((seed >>> ((glyphY + glyphX * 3) % 24)) & 1)) data.set([30, 38, 46, 255], i);
    if (animation && x > 520 && y > 110 && y < 170) data.set([start % 255, 96, 180, 255], i);
  }
  return { width, height, data };
}

test('finds downward overlap and tolerates small pixel noise', () => {
  assert.equal(findScrollOffset(frame(0), frame(43, 64, 120, 2)).offset, 43);
});
test('identical frames do not add duplicate content', () => {
  assert.equal(findScrollOffset(frame(0), frame(0)).offset, 0);
});
test('refuses disjoint content and changes of capture dimensions', () => {
  assert.throws(() => findScrollOffset(frame(0), frame(240)), /重叠/);
  assert.throws(() => findScrollOffset(frame(0), frame(40, 63)), /尺寸/);
});
test('refuses ambiguous repeated content rather than guessing', () => {
  const a = frame(0);
  for (let y = 0; y < a.height; y++) a.data.copyWithin(y * a.width * 4, (y % 10) * a.width * 4, (y % 10 + 1) * a.width * 4);
  const b = { ...a, data: new Uint8ClampedArray(a.data) };
  for (let y = 0; y < b.height; y++) b.data.set(a.data.subarray(((y + 4) % 10) * a.width * 4, ((y + 4) % 10 + 1) * a.width * 4), y * a.width * 4);
  assert.throws(() => findScrollOffset(a, b), /重复|匹配/);
});
test('the requested travel picks the intended repeat, and an unconfirmed one is still refused', () => {
  const a = frame(0);
  for (let y = 0; y < a.height; y++) a.data.copyWithin(y * a.width * 4, (y % 10) * a.width * 4, (y % 10 + 1) * a.width * 4);
  const b = { ...a, data: new Uint8ClampedArray(a.data) };
  for (let y = 0; y < b.height; y++) b.data.set(a.data.subarray(((y + 4) % 10) * a.width * 4, ((y + 4) % 10 + 1) * a.width * 4), y * a.width * 4);
  // Every 10-row step confirms equally well on this tiled page; the distance the user just scrolled
  // is what tells 4 from 14, 24 and the rest. A hint that lands between repeats takes the nearest
  // confirmed one instead of forcing an unconfirmed distance.
  assert.equal(findScrollOffset(a, b, { expectedOffset: 4 }).offset, 4);
  assert.equal(findScrollOffset(a, b, { expectedOffset: 24 }).offset, 24);
  assert.equal(findScrollOffset(a, b, { expectedOffset: 33 }).offset, 34);
});
test('a block texture confirms one run of neighbours, and a stale travel hint still lands on the true offset', () => {
  // Random 6-pixel blocks, like a tiled wallpaper: offsets a pixel or two off still agree on most
  // rows, so several neighbours verify. They are one displacement, not a repeat, and the offset with
  // the smallest residual is the one where the rows line up exactly.
  const tile = (start: number) => {
    const width = 200, height = 300, data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const seed = Math.imul(Math.floor((y + start) / 6) + 13, 2654435761) ^ Math.imul(Math.floor(x / 6) + 11, 1597334677);
      const i = (y * width + x) * 4;
      data[i] = 30 + (seed >>> 8) % 190; data[i + 1] = 30 + (seed >>> 16) % 190; data[i + 2] = 30 + (seed >>> 24) % 190; data[i + 3] = 255;
    }
    return { width, height, data };
  };
  assert.equal(findScrollOffset(tile(0), tile(90)).offset, 90);
  // The last step of a page scrolls less than a full wheel notch; the hint is the previous, larger
  // travel. One confirmed run needs no tie-breaker, so it must not be reported as ambiguous.
  assert.equal(findScrollOffset(tile(0), tile(90), { expectedOffset: 150 }).offset, 90);
});
test('bounds long images by pixel count and height', () => {
  assert.doesNotThrow(() => validateLongImage(1200, 12000));
  assert.throws(() => validateLongImage(1200, 31000), /上限/);
  assert.throws(() => validateLongImage(5000, 20000), /上限/);
});

test('matches sparse document text instead of scoring mostly white margins', () => {
  for (const offset of [1, 7, 53, 151, 319]) {
    assert.equal(findScrollOffset(documentFrame(0), documentFrame(offset)).offset, offset);
  }
});

test('stationary toolbars and sidebars do not prevent matching the scrolling content', () => {
  for (const offset of [7, 73, 181, 283]) {
    assert.equal(findScrollOffset(documentFrame(0, true), documentFrame(offset, true)).offset, offset);
  }
});

test('a local animated panel does not outweigh consistent document motion', () => {
  assert.equal(findScrollOffset(documentFrame(0, true, true), documentFrame(73, true, true)).offset, 73);
});

// A whole-window selection: fixed title bar and status bar, a small clock ticking inside the title bar,
// and the mouse cursor resting somewhere on the chrome. Only the middle strip scrolls.
function windowFrame(start: number, clock = 0) {
  const width = 480, height = 270, top = 100, bottom = 60, data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    if (y < top || y >= height - bottom) {
      const value = (x * 5 + y * 3) % 70;
      data.set([36 + value, 48 + value, 62 + value, 255], i);
      continue;
    }
    const docY = y + start - top, line = Math.floor(docY / 18), glyphY = docY % 18;
    const contentX = x - 24, glyph = Math.floor(contentX / 7), glyphX = contentX % 7;
    const seed = Math.imul(line + 17, 2654435761) ^ Math.imul(glyph + 3, 1597334677);
    if (contentX >= 0 && glyph < 30 + (line * 5 % 40) && glyphY >= 3 && glyphY < 12 && glyphX < 5
      && ((seed >>> ((glyphY + glyphX * 2) % 24)) & 1)) data.set([28, 36, 44, 255], i);
  }
  // A ticking clock and a caret blink in the fixed title bar: a few pixels of change, far from the band.
  for (let y = 10; y < 18; y++) for (let x = 300; x < 314; x++) data.set((x + y + clock) % 3 ? [20, 20, 20, 255] : [230, 230, 230, 255], (y * width + x) * 4);
  for (let y = 20; y < 30; y++) data.set([0, 0, 0, 255], (y * width + 39) * 4);
  return { width, height, data };
}

test('a fixed title bar that animates elsewhere cannot abort a whole-window scroll', () => {
  // The offset is a large share of the scrolling strip, which is exactly the case where the old
  // "first changed row" ceiling made every clipped anchor count as a failed match.
  for (const offset of [30, 50, 70]) {
    const match = findScrollOffset(windowFrame(0, 0), windowFrame(offset, 1));
    assert.equal(match.offset, offset);
    // The strip is the scrolled area: it must not reach into the title bar or the status bar.
    assert.ok(match.band && match.band.start >= 100 && match.band.start < 110, `band start ${match.band?.start}`);
    assert.ok(match.band && match.band.end <= 210 && match.band.end > 200, `band end ${match.band?.end}`);
  }
});

test('the reported band excludes the fixed chrome that would otherwise repeat every frame', () => {
  const match = findScrollOffset(windowFrame(0, 0), windowFrame(40, 1));
  assert.ok(match.band && match.band.start >= 100 && match.band.end <= 210);
  // Content that occupies the whole frame keeps the band off the match: nothing is cropped.
  assert.equal(findScrollOffset(frame(0), frame(43)).band, undefined);
});

test('frames mode restarts on the moving strip instead of repeating fixed chrome', () => {
  const seed = windowFrame(0, 0), next = windowFrame(40, 1), match = findScrollOffset(seed, next);
  const restarted = planBandRestart(seed, seed, next, 'vertical', match);
  assert.ok(restarted);
  assert.ok(restarted.band.start >= 100 && restarted.band.end <= 210);
  assert.equal(restarted.seed.height, restarted.band.end - restarted.band.start);
  // The cropped pair must still prove the same offset, so the restart cannot lose the alignment.
  assert.equal(findScrollOffset(restarted.seed, restarted.next).offset, 40);
  // A still frame has no motion to narrow on, and a band that is only the edge of the scan is dropped.
  assert.equal(planBandRestart(seed, seed, windowFrame(0, 0), 'vertical', { band: match.band, offset: 0 }), undefined);
  assert.equal(planBandRestart(seed, seed, next, 'vertical', { band: { start: 2, end: 268 }, offset: 40 }), undefined);
});

test('distinctive content can match a larger scroll while retaining ten percent overlap', () => {
  assert.equal(findScrollOffset(frame(0, 160, 480), frame(420, 160, 480)).offset, 420);
});

test('unrelated sparse documents cannot be stitched just because their backgrounds match', () => {
  for (const chrome of [false, true]) {
    assert.throws(() => findScrollOffset(documentFrame(0, chrome), documentFrame(14000, chrome)), /重叠|匹配|重复/);
  }
});

test('minimum-size valid capture regions still match real motion instead of being treated as a blinking cursor', () => {
  for (const [width, height, offset] of [[8, 20, 4], [16, 32, 9], [32, 20, 4]]) {
    assert.equal(findScrollOffset(frame(0, width, height), frame(offset, width, height)).offset, offset);
  }
});

test('upward motion is rejected instead of appending a made-up downward seam', () => {
  assert.throws(() => findScrollOffset(frame(43), frame(0)), /重叠|匹配|重复/);
});

test('a local blinking cursor does not turn an otherwise unchanged frame into a new addition', () => {
  const previous = frame(0, 320, 240), next = { ...previous, data: new Uint8ClampedArray(previous.data) };
  for (let y = 70; y < 84; y++) for (let x = 40; x < 43; x++) next.data.fill(0, (y * next.width + x) * 4, (y * next.width + x) * 4 + 3);
  assert.equal(findScrollOffset(previous, next).offset, 0);
});
