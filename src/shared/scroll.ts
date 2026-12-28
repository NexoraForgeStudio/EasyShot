import type { Point, Rect, ScrollAxis } from './model.js';
export type { ScrollAxis } from './model.js';

export interface PixelFrame { width: number; height: number; data: Uint8ClampedArray }
export const maxFixedScrollPixels = 16_000_000;
// The part of a frame that actually scrolls, in frame coordinates. A whole-screen selection usually
// carries fixed chrome (title bar, toolbar, status bar, taskbar) that never moves; stitching those
// rows would repeat them once per frame, so the caller narrows the capture to the moving band.
export interface ScrollBand { start: number; end: number }
interface ScrollMatch { offset: number; error: number; seam?: number; band?: ScrollBand; blank?: boolean }
export interface ScrollMatchOptions {
  // The travel the scroll was asked to perform, in pixels. It never overrides what the frames show:
  // it only picks between offsets a repeating layout proves equally well, and lets an empty page
  // advance by the distance its caller actually scrolled.
  expectedOffset?: number;
  allowBlank?: boolean;
}
interface ScrollState { axis: ScrollAxis; frame: PixelFrame; position: number; start: number; end: number }
export interface ScrollPlacement {
  state: ScrollState;
  match: ScrollMatch;
  width: number;
  height: number;
  added: number;
  previous: Point;
  source: Rect;
  destination: Point;
}

export function scrollSelection(value: unknown, size: unknown): Rect {
  if (!size || typeof size !== 'object' || !('width' in size) || !('height' in size)
    || typeof size.width !== 'number' || typeof size.height !== 'number') throw new Error('来源尺寸无效');
  validateLongImage(size.width, size.height);
  if (!value || typeof value !== 'object' || !('x' in value) || !('y' in value) || !('width' in value) || !('height' in value)) throw new Error('无效的滚动选区');
  const { x, y, width, height } = value;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number'
    || ![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 || width < 8 || height < 20
    || x + width > size.width || y + height > size.height) throw new Error('请选择图片范围内至少 8 × 20 像素的内容区域');
  return { x: x / size.width, y: y / size.height, width: width / size.width, height: height / size.height };
}

/** One capture step as the matcher saw it, for the diagnostic log. */
export interface ScrollTrace {
  offset: number; added: number; misses: number; expected: number; error?: string; note?: string;
  stats?: ScrollMatchDiagnostics;
  // The strip the caller is cropping every frame to, when it narrowed. A frame that carries no
  // content is a different bug depending on whether it was cropped first.
  band?: ScrollBand;
}

export interface AutoScrollOptions {
  signal: AbortSignal;
  capture: () => Promise<PixelFrame>;
  step: () => Promise<void>;
  append: (frame: PixelFrame, offset: number, seam?: number, placement?: ScrollPlacement) => Promise<void>;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  // Wall-clock budget for the whole session. The caller owns it because a window frame costs several
  // times more on macOS than on Windows, and the capture side enforces the same instant; mirroring it
  // here stops the loop from sending wheel steps the capture side has already given up on.
  deadline?: number;
  // Narrowing to the moving band is opt-in: `reset` says the caller can throw its accumulated pixels
  // away (manual capture has to restart the stitch on the first confirmed match), and `narrowed` is
  // how it learns which strip was kept. Automatic capture learns the band from its own first wheel
  // step, so it never needs to reset — it only needs to know the caller can start over.
  reset?: () => void;
  narrowed?: (band: ScrollBand) => Promise<void> | void;
  // Per-step diagnostics. A capture that never moves and a capture that moves but cannot be aligned
  // look identical in the preview, and only this tells the two apart after the fact.
  trace?: (info: ScrollTrace) => void;
}

export interface ManualScrollOptions extends Omit<AutoScrollOptions, 'step'> {
  axis?: ScrollAxis;
  initial: PixelFrame;
  deadline: number;
  status: (message: string) => Promise<void>;
}

/** What the matcher saw when it gave up. A blank capture and a lost overlap read the same in the
 *  message but need opposite fixes, so the numbers travel with the error. */
export type ScrollMatchDiagnostics = Record<string, number>;

class ScrollMatchError extends Error {
  readonly ambiguous: boolean;
  readonly stats: ScrollMatchDiagnostics;
  constructor(message: string, ambiguous = false, stats: ScrollMatchDiagnostics = {}) {
    super(message); this.ambiguous = ambiguous; this.stats = stats;
  }
}

function abortableWait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function runManualScroll(options: ManualScrollOptions): Promise<'limit'> {
  const { signal, initial, deadline } = options, wait = options.wait ?? abortableWait;
  signal.throwIfAborted();
  if (!Number.isFinite(deadline)) throw new Error('连续采集截止时间无效');
  validateLongImage(initial.width, initial.height);
  findScrollOffset(initial, initial);
  const axis = options.axis ?? 'vertical';
  const length = (frame: PixelFrame) => axis === 'vertical' ? frame.height : frame.width;
  let band: ScrollBand | undefined;
  const crop = (frame: PixelFrame) => band ? cropScrollBand(frame, band, axis) : frame;
  let placement = planScrollFrame(undefined, initial, axis);
  // The last accepted travel is the best hint for the next pair: repeated rows and code lines verify
  // at several distances, and this is what tells the verifier which one the user actually scrolled.
  let state = placement.state, additions = 0, misses = 0, expected = 0, sampledAt = Date.now();
  await options.append(initial, length(initial), undefined, placement); signal.throwIfAborted();
  while (additions < 100 && Date.now() < deadline) {
    await wait(Math.max(0, 100 - (Date.now() - sampledAt)), signal); signal.throwIfAborted();
    if (Date.now() >= deadline) break;
    sampledAt = Date.now();
    const captured = await options.capture(); signal.throwIfAborted();
    if (Date.now() >= deadline) break;
    let frame = crop(captured);
    try {
      placement = planScrollFrame(state, frame, axis, undefined, { expectedOffset: expected || undefined });
      // A whole-screen or whole-window selection normally carries fixed chrome above and below the
      // content. Narrowing to the moving band keeps those rows from repeating once per frame, and it
      // is only safe before the first addition: the reset throws away everything already stitched.
      const narrowing = !band && !additions && options.reset && Math.abs(placement.match.offset) >= minimumScrolledPixels
        ? confirmScrollBand(placement.match.band, state.frame, frame, axis, placement.match.offset) : undefined;
      if (narrowing && options.reset) {
        band = narrowing;
        options.reset();
        const seed = crop(initial), seedPlacement = planScrollFrame(undefined, seed, axis);
        await options.append(seed, length(seed), undefined, seedPlacement); signal.throwIfAborted();
        state = seedPlacement.state; frame = crop(captured);
        await options.narrowed?.(band); signal.throwIfAborted();
        placement = planScrollFrame(state, frame, axis, undefined, { expectedOffset: expected || undefined });
      }
    }
    catch (error) {
      // Losing overlap is a scrolling state, not a failed capture: keep the session and its accepted
      // rows alive so the user can pause, ease back and let the preview resume. The deadline still
      // bounds the session.
      if (!(error instanceof ScrollMatchError)) throw error;
      options.trace?.({ offset: 0, added: 0, misses: misses + 1, expected, error: error.message, stats: error.stats, ...(band ? { band } : {}) });
      if (++misses === 1) await options.status('正在重新对齐，请先暂停滚动；必要时稍向刚才的方向回退，等待预览继续增长。');
      signal.throwIfAborted();
      continue;
    }
    if (misses) { await options.status(''); signal.throwIfAborted(); }
    misses = 0;
    const { offset, seam } = placement.match;
    options.trace?.({ offset, added: placement.added, misses: 0, expected, ...(band ? { band } : {}) });
    // A pixel or two of movement is a caret blinking or a glyph re-rasterised, not a scroll the user
    // made. Stitching it adds a one-pixel tear, and - far worse - it becomes the expected travel for
    // the rest of the session, which would then search for the wrong distance on every later frame.
    if (!offset || Math.abs(offset) < minimumScrolledPixels) continue;
    expected = Math.abs(offset);
    await options.append(frame, offset, seam, placement); signal.throwIfAborted();
    state = placement.state;
    if (placement.added) additions++;
  }
  return 'limit';
}

// A strip of a few pixels is an edge of the scan rather than fixed chrome, and it is not worth
// restarting the stitch for.
function narrowBand(band: ScrollBand | undefined, length: number): ScrollBand | undefined {
  if (!band) return undefined;
  return band.start >= 8 || band.end <= length - 8 ? band : undefined;
}

// Narrowing is only safe when the cropped pair still proves the very same offset. A band that happens
// to cut through the only distinctive rows would leave the stitch with no overlap left to check, so it
// is rejected here instead of after the caller has already thrown its pixels away.
export function confirmScrollBand(band: ScrollBand | undefined, previous: PixelFrame, next: PixelFrame, axis: ScrollAxis, offset: number): ScrollBand | undefined {
  if (!offset) return undefined;
  const narrowing = narrowBand(band, axis === 'vertical' ? next.height : next.width);
  if (!narrowing) return undefined;
  try {
    return findDirectionalScrollOffset(cropScrollBand(previous, narrowing, axis), cropScrollBand(next, narrowing, axis), axis, { expectedOffset: offset }).offset === offset
      ? narrowing : undefined;
  } catch { return undefined; }
}

export interface BandRestart { band: ScrollBand; seed: PixelFrame; next: PixelFrame }

// Frames mode restarts only while the stitch holds nothing but the untouched first frame, so narrowing
// can never throw captured content away; every later frame is then cropped the same way.
export function planBandRestart(seed: PixelFrame, previous: PixelFrame, next: PixelFrame, axis: ScrollAxis, match: { band?: ScrollBand; offset: number }): BandRestart | undefined {
  if (!match.offset) return undefined;
  const band = confirmScrollBand(match.band, previous, next, axis, match.offset);
  return band ? { band, seed: cropScrollBand(seed, band, axis), next: cropScrollBand(next, band, axis) } : undefined;
}

export function cropScrollBand(frame: PixelFrame, band: ScrollBand, axis: ScrollAxis): PixelFrame {
  if (axis === 'vertical') {
    const height = band.end - band.start, data = new Uint8ClampedArray(frame.width * height * 4);
    data.set(frame.data.subarray(band.start * frame.width * 4, band.end * frame.width * 4));
    return { width: frame.width, height, data };
  }
  const width = band.end - band.start, data = new Uint8ClampedArray(width * frame.height * 4);
  for (let y = 0; y < frame.height; y++) {
    const from = (y * frame.width + band.start) * 4;
    data.set(frame.data.subarray(from, from + width * 4), y * width * 4);
  }
  return { width, height: frame.height, data };
}

export async function runAutoScroll(options: AutoScrollOptions): Promise<'unchanged' | 'limit'> {
  const { signal } = options;
  const check = () => signal.throwIfAborted();
  const wait = options.wait ?? abortableWait;
  async function stable(): Promise<PixelFrame> {
    check();
    let previous = await options.capture(); check();
    for (let attempt = 0; attempt < 8; attempt++) {
      await wait(250, signal); check();
      const next = await options.capture(); check();
      if (previous.width !== next.width || previous.height !== next.height) throw new Error('截图尺寸发生变化，请重新开始');
      const { width, height } = next;
      if (next.data.length !== width * height * 4 || previous.data.length !== next.data.length) throw new Error('截图像素尺寸无效');
      let difference = 0;
      for (let row = 0; row < 80; row++) for (let col = 0; col < 28; col++) {
        const index = (Math.floor((row + 0.5) * height / 80) * width + Math.floor((col + 0.5) * width / 28)) * 4;
        for (let channel = 0; channel < 3; channel++) difference += Math.abs(next.data[index + channel] - previous.data[index + channel]);
      }
      if (difference / (80 * 28 * 3) < 0.8) return next;
      previous = next;
    }
    throw new Error('画面无法稳定，请排除动画、闪烁光标和悬浮控件后重试');
  }
  let band: ScrollBand | undefined;
  const crop = (frame: PixelFrame) => band ? cropScrollBand(frame, band, 'vertical') : frame;
  const first = await stable();
  // The first wheel step is free evidence: a whole-window or whole-screen selection usually carries a
  // fixed title bar, toolbar or status bar, and learning the moving strip from that one step keeps
  // those rows out of the very first stitched frame. Manual capture has to restart a drawn stitch to
  // get the same answer, which is why only callers that can start over (reset) opt in.
  let pending: PixelFrame | undefined;
  if (options.reset) {
    // The probe is only an optimisation: the wheel step it sends is the one the first loop iteration
    // would have sent anyway. A probe that fails - the window resized, the screen never settled, the
    // two frames match nothing - therefore costs the band and nothing else. Swallowing it here keeps
    // the frame the caller has already shown: an aborted probe must never leave the user with an
    // error and an empty stitch when a usable picture was captured a moment earlier.
    let probe: PixelFrame | undefined;
    try {
      await options.step(); check();
      probe = await stable();
    } catch (error) {
      // A cancelled capture is still a cancellation, not a probe that found nothing.
      if (signal.aborted) throw error;
    }
    if (probe) {
      let narrowing: ScrollBand | undefined;
      if (first.width === probe.width && first.height === probe.height) {
        try {
          const match = findScrollOffset(first, probe);
          if (match.offset) narrowing = confirmScrollBand(match.band, first, probe, 'vertical', match.offset);
        } catch (error) { if (!(error instanceof ScrollMatchError) || error.ambiguous) throw error; }
      }
      if (narrowing) {
        band = narrowing;
        await options.narrowed?.(band); check();
      }
      pending = crop(probe);
    }
  }
  let previous = crop(first), height = previous.height, unchanged = 0, failures = 0, retry = false, expected = 0, blankRows = 0;
  validateLongImage(previous.width, height);
  await options.append(previous, height); check();
  const deadline = options.deadline ?? Date.now() + 120_000;
  for (let count = 0; count < 200 && Date.now() < deadline; count++) {
    let next: PixelFrame;
    if (pending) { next = pending; pending = undefined; }
    // A frame that failed to align is retried as it settles instead of scrolling the page again: the
    // page has already moved, and another step would only take it farther from the last accepted row.
    else if (retry) { retry = false; check(); next = crop(await stable()); }
    else { check(); await options.step(); check(); next = crop(await stable()); }
    let match: ScrollMatch;
    try { match = findScrollOffset(previous, next, { expectedOffset: expected || undefined, allowBlank: true }); }
    catch (error) {
      if (!(error instanceof ScrollMatchError)) throw error;
      if (++failures >= 3) throw new Error(`连续 3 次无法对齐，已停止自动滚动；已拼内容仍可完成并编辑。${error.message}`);
      retry = true;
      continue;
    }
    failures = 0;
    const { offset, seam, blank } = match;
    if (!offset || (!blank && offset < minimumScrolledPixels)) { if (++unchanged === 3) return 'unchanged'; continue; }
    // A page that ends in white space still scrolls invisibly. Let it advance, but never past one
    // viewport of blank rows, so a stopped page cannot grow blank output to the height limit.
    if (blank) {
      if (blankRows + offset > previous.height) { if (++unchanged === 3) return 'unchanged'; continue; }
      blankRows += offset;
    } else blankRows = 0;
    unchanged = 0;
    validateLongImage(next.width, height + offset);
    check(); await options.append(next, offset, seam); check();
    previous = next; height += offset; expected = offset;
  }
  return 'limit';
}

export function validateLongImage(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
    || height > 30000 || width > 30000 || width * height > 80_000_000) {
    throw new Error('长截图超过上限（最长 30000 像素、最多 8000 万像素）或尺寸无效');
  }
}

function validateAxisFrame(frame: PixelFrame, axis: ScrollAxis): void {
  if (axis !== 'vertical' && axis !== 'horizontal') throw new Error('无效的拼接方向');
  validateLongImage(frame.width, frame.height);
  const width = axis === 'vertical' ? frame.width : frame.height, height = axis === 'vertical' ? frame.height : frame.width;
  if (width < 8 || height < 20 || frame.data.length !== frame.width * frame.height * 4) {
    throw new Error('截图像素尺寸无效：滚动方向至少 20 像素，另一方向至少 8 像素');
  }
}

function transpose(frame: PixelFrame): PixelFrame {
  const { width, height, data } = frame, output = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const from = (y * width + x) * 4, to = (x * height + y) * 4;
    output[to] = data[from]; output[to + 1] = data[from + 1]; output[to + 2] = data[from + 2]; output[to + 3] = data[from + 3];
  }
  return { width: height, height: width, data: output };
}

export function findDirectionalScrollOffset(previous: PixelFrame, next: PixelFrame, axis: ScrollAxis, options?: ScrollMatchOptions): ScrollMatch {
  validateAxisFrame(previous, axis); validateAxisFrame(next, axis);
  if (previous.width !== next.width || previous.height !== next.height) throw new Error('截图尺寸发生变化，请保持窗口大小不变并重新开始');
  const a = axis === 'horizontal' ? transpose(previous) : previous;
  const b = axis === 'horizontal' ? transpose(next) : next;
  // Both directions are searched with the requested travel as a tie-breaker: the sign of the motion
  // is unknown here, so only the distance carries over.
  const reverse = options?.expectedOffset ? { expectedOffset: options.expectedOffset } : undefined;
  let forward: ScrollMatch | undefined, backward: ScrollMatch | undefined, failure: ScrollMatchError | undefined;
  try { forward = findScrollOffset(a, b, options); }
  catch (error) { if (!(error instanceof ScrollMatchError) || error.ambiguous) throw error; failure = error; }
  if (forward?.offset === 0) return forward;
  try { backward = findScrollOffset(b, a, reverse); }
  catch (error) { if (!(error instanceof ScrollMatchError) || error.ambiguous) throw error; failure ??= error; }
  if (forward && backward?.offset) throw new ScrollMatchError('画面在两个方向均可匹配，请选择更有辨识度的内容区域，勿强行拼接');
  if (forward) return forward;
  if (backward?.offset) return { offset: -backward.offset, error: backward.error, seam: backward.seam === undefined ? undefined : backward.seam + backward.offset, ...(backward.band ? { band: backward.band } : {}) };
  throw new ScrollMatchError(`无法确定滚动方向或可靠重叠区域，请暂停并回退到上一帧附近。${failure?.message ?? ''}`);
}

export function detectFixedScrollEdges(previous: PixelFrame, next: PixelFrame, axis: ScrollAxis): { region: Rect; offset: number } {
  if (previous.width * previous.height > maxFixedScrollPixels || next.width * next.height > maxFixedScrollPixels) throw new Error('固定边缘检测最多支持 1600 万像素，请缩小框选区域');
  const match = findDirectionalScrollOffset(previous, next, axis);
  if (!match.offset) throw new Error('请先沿所选方向滚动一小段并保持重叠，再检测固定边缘；静止画面不能判断固定内容');
  const { width, height } = previous, rows = new Uint32Array(height), columns = new Uint32Array(width);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = (y * width + x) * 4;
    if ([0, 1, 2, 3].some(channel => Math.abs(previous.data[at + channel] - next.data[at + channel]) > 3)) { rows[y]++; columns[x]++; }
  }
  let left = 0, top = 0, right = width, bottom = height;
  while (left < right && !columns[left]) left++;
  while (right > left && !columns[right - 1]) right--;
  while (top < bottom && !rows[top]) top++;
  while (bottom > top && !rows[bottom - 1]) bottom--;
  const region = { x: left, y: top, width: right - left, height: bottom - top };
  scrollSelection(region, previous);
  const crop = (frame: PixelFrame): PixelFrame => {
    const data = new Uint8ClampedArray(region.width * region.height * 4);
    for (let y = 0; y < region.height; y++) {
      const at = ((region.y + y) * width + region.x) * 4;
      data.set(frame.data.subarray(at, at + region.width * 4), y * region.width * 4);
    }
    return { width: region.width, height: region.height, data };
  };
  if (findDirectionalScrollOffset(crop(previous), crop(next), axis).offset !== match.offset) throw new Error('候选内容区域的滚动匹配不一致，请手动框选，不自动裁切');
  return { region, offset: match.offset };
}

export function planScrollFrame(state: ScrollState | undefined, frame: PixelFrame, axis: ScrollAxis, knownMatch?: ScrollMatch, options?: ScrollMatchOptions): ScrollPlacement {
  validateAxisFrame(frame, axis);
  if (state && state.axis !== axis) throw new Error('拼接开始后不能切换方向轴，请重新开始');
  if (state && (state.frame.width !== frame.width || state.frame.height !== frame.height)) throw new Error('截图尺寸发生变化，请重新开始');
  const length = axis === 'vertical' ? frame.height : frame.width;
  const match = state ? knownMatch ?? findDirectionalScrollOffset(state.frame, frame, axis, options) : { offset: 0, error: 0 };
  const position = state ? state.position + match.offset : 0;
  const start = Math.min(state?.start ?? 0, position), end = Math.max(state?.end ?? length, position + length);
  const added = state ? end - start - (state.end - state.start) : length;
  const width = axis === 'horizontal' ? end - start : frame.width, height = axis === 'vertical' ? end - start : frame.height;
  validateLongImage(width, height);
  const growingBefore = state && position < state.start;
  const seam = match.seam ?? (growingBefore ? -match.offset : length - match.offset);
  const from = state && !growingBefore ? seam : 0, to = state && growingBefore ? seam : length;
  return {
    state: { axis, frame, position, start, end }, match, width, height, added,
    previous: axis === 'vertical' ? { x: 0, y: (state?.start ?? 0) - start } : { x: (state?.start ?? 0) - start, y: 0 },
    source: axis === 'vertical' ? { x: 0, y: from, width: frame.width, height: to - from } : { x: from, y: 0, width: to - from, height: frame.height },
    destination: axis === 'vertical' ? { x: 0, y: position - start + from } : { x: position - start + from, y: 0 },
  };
}

// The verifier reads luma rather than RGB: a correct offset still differs where text was
// re-rasterised, a caret blinked or an image finished decoding, so samples vote individually and a
// generous level tolerance absorbs that noise instead of averaging it into a failure.
const lumaTolerance = 24;
const unchangedTolerance = 6;
const minimumContrast = 12;
const matchingSampleFraction = 0.8;
const matchingRowFraction = 0.5;
const minimumInformativeRows = 4;
// Mean luma difference (0..255) by which the chosen offset must beat a distant alternative before it
// is trusted over it; confirmed repeats of the same layout land within a few levels of each other.
const ambiguityMargin = 20;

function lumaAt(frame: PixelFrame, x: number, y: number): number {
  const index = (y * frame.width + x) * 4;
  return (frame.data[index] * 77 + frame.data[index + 1] * 150 + frame.data[index + 2] * 29) >> 8;
}

interface ScrollRow { y: number; content: boolean; informative: boolean; columns: number[]; values: number[] }
interface ScrollPlan { width: number; height: number; contentTop: number; contentBottom: number; rows: ScrollRow[]; informative: number }

// Fixed chrome is found in two stages: static side columns first, then fixed rows judged
// only outside those sides, because a sidebar makes ordinary content rows look frozen and a header
// makes every column look static when the two tests are applied to the whole frame at once.
const maximumChromeFraction = 0.3;
const maximumSideFraction = 0.45;
// The matcher votes chrome rows across several frame pairs, so it can accept a row that is only 40%
// unchanged and let the votes reject coincidences. A single pair has no such vote, and sparse text
// can coincidentally match half its few contrast samples, so the row has to be nearly identical.
const chromeRowFraction = 0.9;
const staticColumnFraction = 0.6;
const maximumUnknownRun = 24;
const minimumEdgeSamples = 6;
// A blank overlap can only borrow the previous travel when that travel is a real scroll step; the algorithm
// ignores expectations of 24 pixels or less for the same reason.
const minimumBlankStep = 24;
// Below this the frames agree better by accident than a real scroll would: text rows are 14-20 px
// apart, and a one-row slip lands inside the luma tolerance of the row above it.
const minimumScrolledPixels = 4;

// A row and column plan is a property of the frame pair, not of an offset: measured once, every
// candidate is judged on the same rows and columns. Side columns are judged over the middle rows
// only, where neither a header nor a footer can make them all look static.
function buildScrollPlan(previous: PixelFrame, next: PixelFrame): ScrollPlan {
  const { width, height } = next;
  // Every row is judged: a coarser step can fall on the same side of a block or line boundary for
  // several offsets at once, letting a neighbouring offset look exactly as good as the real one.
  const rowStep = 1;
  const columnStep = Math.max(1, Math.floor(width / 64));
  const sideLimit = Math.max(0, Math.floor(width * maximumSideFraction));
  const middleStart = Math.floor(height * maximumChromeFraction);
  const middleEnd = Math.ceil(height * (1 - maximumChromeFraction));
  const rowScan = Math.max(1, Math.floor(Math.max(1, middleEnd - middleStart) / 80));

  function sideColumn(x: number): boolean | undefined {
    let contrasty = 0, stayed = 0;
    for (let y = middleStart; y < middleEnd; y += rowScan) {
      const value = lumaAt(next, x, y);
      const neighbour = lumaAt(next, x, Math.min(middleEnd - 1, y + rowScan));
      if (Math.abs(value - neighbour) < minimumContrast) continue;
      contrasty++;
      if (Math.abs(value - lumaAt(previous, x, y)) <= unchangedTolerance) stayed++;
    }
    return contrasty >= minimumEdgeSamples ? stayed / contrasty >= staticColumnFraction : undefined;
  }

  // Static columns are only meaningful as a band anchored at a frame edge, and short gaps of pale
  // rows are spanned while a long run of moving content ends the measurement.
  function sideDepth(fromLeft: boolean): number {
    let depth = 0, unknown = 0;
    for (let index = 0; index < sideLimit; index += columnStep) {
      const verdict = sideColumn(fromLeft ? index : width - 1 - index);
      if (verdict === true) { depth = index + columnStep; unknown = 0; }
      else if (verdict === false) break;
      else if ((unknown += columnStep) > maximumUnknownRun) break;
    }
    return Math.min(depth, sideLimit);
  }

  let leading = sideDepth(true), trailing = sideDepth(false);
  if (leading + trailing >= width * 0.7) leading = trailing = 0;

  const chromeColumns: number[] = [];
  for (let x = leading; x < width - trailing; x += columnStep) chromeColumns.push(x);
  function chromeRow(y: number): boolean | undefined {
    let contrasty = 0, stayed = 0;
    for (let index = 0; index < chromeColumns.length; index++) {
      const x = chromeColumns[index], neighbour = chromeColumns[Math.min(index + 1, chromeColumns.length - 1)];
      const value = lumaAt(next, x, y);
      if (Math.abs(value - lumaAt(next, neighbour, y)) < minimumContrast) continue;
      contrasty++;
      if (Math.abs(value - lumaAt(previous, x, y)) <= unchangedTolerance) stayed++;
    }
    return contrasty >= Math.min(minimumEdgeSamples, chromeColumns.length)
      ? stayed / contrasty >= chromeRowFraction : undefined;
  }

  const chromeLimit = Math.max(0, Math.floor(height * maximumChromeFraction));
  // Chrome is taken as the contiguous band from the edge, with pale rows spanned but never a row that
  // moved: a single coincidental frozen row deep in the content must not drag the whole band with it.
  function chromeDepth(fromTop: boolean): number {
    let depth = 0, unknown = 0;
    for (let index = 0; index < chromeLimit; index += rowStep) {
      const verdict = chromeRow(fromTop ? index : height - 1 - index);
      if (verdict === true) { depth = index + rowStep; unknown = 0; }
      else if (verdict === false) break;
      else if ((unknown += rowStep) > maximumUnknownRun) break;
    }
    return depth;
  }

  let top = chromeDepth(true), bottom = chromeDepth(false);
  // A window capture can be mostly chrome. Keeping the measured bands but shrinking them together
  // preserves the content area the verifier needs, while a reset would make every chrome row look
  // like content and the bottom band impossible to tell from the page.
  if (top + bottom >= height * 0.5) {
    const scale = (height * 0.5) / (top + bottom);
    top = Math.floor(top * scale); bottom = Math.floor(bottom * scale);
  }
  const contentTop = top, contentBottom = height - bottom;

  interface Draft { y: number; content: boolean; columns: { x: number; value: number; unchanged: boolean }[] }
  const drafts: Draft[] = [];
  for (let y = 0; y < height; y += rowStep) {
    let low = 255, high = 0, vertical = 0;
    const columns: Draft['columns'] = [];
    for (let x = leading; x < width - trailing; x += columnStep) {
      const value = lumaAt(next, x, y);
      low = Math.min(low, value); high = Math.max(high, value);
      vertical = Math.max(vertical, Math.abs(value - lumaAt(next, x, Math.max(0, y - 1))));
      const neighbourX = x + columnStep < width - trailing ? x + columnStep : Math.max(leading, x - columnStep);
      if (Math.abs(value - lumaAt(next, neighbourX, y)) < minimumContrast) continue;
      columns.push({ x, value, unchanged: Math.abs(value - lumaAt(previous, x, y)) <= unchangedTolerance });
    }
    drafts.push({ y, content: Math.max(high - low, vertical) >= minimumContrast, columns });
  }

  const rows: ScrollRow[] = [];
  let informative = 0;
  for (const draft of drafts) {
    if (draft.y < top || draft.y >= height - bottom) { rows.push({ y: draft.y, content: draft.content, informative: false, columns: [], values: [] }); continue; }
    let stayed = 0;
    const columns = draft.columns.map(column => column.x), values = draft.columns.map(column => column.value);
    for (const column of draft.columns) if (column.unchanged) stayed++;
    // A row that did not move is fixed chrome: no offset makes it agree. A row whose fixed side
    // columns were filtered out has nothing left to judge and is dropped as well.
    const fixedRow = columns.length >= 2 && stayed / columns.length >= matchingSampleFraction;
    const row: ScrollRow = { y: draft.y, content: draft.content, informative: draft.content && columns.length >= 3 && !fixedRow, columns, values };
    if (row.informative) informative++;
    rows.push(row);
  }
  return { width, height, contentTop, contentBottom, rows, informative };
}

interface RowComparison { samples: number; agree: number; error: number }

function compareRow(row: ScrollRow, previous: PixelFrame, offset: number, stride = 1): RowComparison {
  let samples = 0, agree = 0, total = 0;
  for (let index = 0; index < row.columns.length; index += stride) {
    const difference = Math.abs(row.values[index] - lumaAt(previous, row.columns[index], row.y + offset));
    samples++; total += difference;
    if (difference <= lumaTolerance) agree++;
  }
  return { samples, agree, error: samples ? total / samples : 0 };
}

interface ScrollEvidence { content: number; informative: number; matched: number; rows: number[]; error: number }

// Row y of the current frame must equal row y + offset of the previous one. Only rows that carry
// content and did not stay put have a say; the rest agree at every offset or never agree at all.
function evidenceAt(plan: ScrollPlan, previous: PixelFrame, offset: number): ScrollEvidence | undefined {
  // Rows past the content bottom of the previous frame map onto fixed chrome there, so the overlap
  // ends where the content area ends, not where the frame does.
  const upper = plan.contentBottom - offset;
  const minimumOverlap = Math.max(1, Math.min(16, Math.floor((plan.contentBottom - plan.contentTop) / 4)));
  if (offset < 1 || upper - plan.contentTop < minimumOverlap) return undefined;
  let content = 0, informative = 0, matched = 0, error = 0, errorRows = 0;
  const rows: number[] = [];
  for (const row of plan.rows) {
    if (row.y >= upper) break;
    if (!row.content) continue;
    content++;
    if (!row.informative) continue;
    informative++;
    const result = compareRow(row, previous, offset);
    error += result.error; errorRows++;
    if (result.agree / result.samples >= matchingSampleFraction) { matched++; rows.push(row.y); }
  }
  return { content, informative, matched, rows, error: errorRows ? error / errorRows : 0 };
}

function coarseSamples(plan: ScrollPlan): { row: ScrollRow; stride: number }[] {
  const informative = plan.rows.filter(row => row.informative);
  if (!informative.length) return [];
  const step = Math.max(1, Math.ceil(informative.length / 32));
  const samples: { row: ScrollRow; stride: number }[] = [];
  for (let index = 0; index < informative.length; index += step) {
    const row = informative[index];
    samples.push({ row, stride: Math.max(1, Math.ceil(row.columns.length / 16)) });
  }
  return samples;
}

function coarseScore(samples: { row: ScrollRow; stride: number }[], plan: ScrollPlan, previous: PixelFrame, offset: number): number | undefined {
  const upper = plan.contentBottom - offset;
  let rows = 0, matched = 0;
  for (const sample of samples) {
    if (sample.row.y >= upper) break;
    rows++;
    const result = compareRow(sample.row, previous, offset, sample.stride);
    if (result.samples && result.agree / result.samples >= matchingSampleFraction) matched++;
  }
  return rows >= 2 ? matched / rows : undefined;
}

export function findScrollOffset(previous: PixelFrame, next: PixelFrame, options?: ScrollMatchOptions): ScrollMatch {
  const { width, height } = previous;
  if (width !== next.width || height !== next.height || !Number.isInteger(width) || !Number.isInteger(height) || width < 8 || height < 20
    || previous.data.length !== width * height * 4 || next.data.length !== width * height * 4) {
    throw new Error('截图尺寸发生变化，请保持窗口大小不变并重新开始');
  }
  const radiusX = Math.min(8, Math.floor((width - 1) / 2)), radiusY = 3;
  const marginX = Math.max(radiusX, Math.floor(width * 0.025));
  // Only moving pixels vote; fixed chrome and white margins must not dominate the band.
  let changed = 0, sampled = 0, sampleRows = 0, minX = width, maxX = 0, minY = height, maxY = 0;
  const yStep = Math.max(1, Math.floor(height / 256)), xStep = Math.max(1, Math.floor(width / 160));
  const rowChanges = new Uint32Array(height), blockChanges = new Uint32Array(Math.ceil(height / yStep));
  for (let y = radiusY; y < height - radiusY; y += yStep) {
    sampleRows++;
    for (let x = marginX; x < width - marginX; x += xStep) {
      sampled++;
      const center = (y * width + x) * 4;
      if (Math.max(Math.abs(previous.data[center] - next.data[center]), Math.abs(previous.data[center + 1] - next.data[center + 1]), Math.abs(previous.data[center + 2] - next.data[center + 2])) <= 3) continue;
      changed++; rowChanges[y]++; blockChanges[Math.floor(y / yStep)]++;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  // Blank page and a paused page look identical, and both produce frames that never change. Only a
  // page that shows nothing at all may take the requested travel on credit, and only when that travel
  // is a real step: a few pixels left over at the end of a page must read as the end, not as a blank
  // screen scrolling by.
  if (!changed) {
    const expected = options?.expectedOffset;
    if (options?.allowBlank && expected && expected >= minimumBlankStep) {
      const plan = buildScrollPlan(previous, next);
      if (!plan.rows.some(row => row.content && row.y >= plan.contentTop && row.y < plan.contentBottom)) {
        return { offset: expected, error: 0, blank: true };
      }
    }
    return { offset: 0, error: 0 };
  }
  if (width >= 64 && height >= 64 && maxX - minX < 16 && maxY - minY < 24) return { offset: 0, error: 0 };
  // Rows are sampled every yStep, so a row counts as moved when any sample inside its block changed.
  const movedRows = new Uint8Array(height);
  for (let y = 0; y < height; y++) movedRows[y] = blockChanges[Math.floor(y / yStep)] ? 1 : 0;
  const band = movingBand(rowChanges, movedRows, sampled / Math.max(1, sampleRows), radiusY);
  const plan = buildScrollPlan(previous, next);
  const contentHeight = plan.contentBottom - plan.contentTop;
  const minimumOverlap = Math.max(1, Math.min(16, Math.floor(contentHeight / 4)));
  const maximumOffset = Math.min(Math.floor(contentHeight * 0.9), contentHeight - minimumOverlap);
  if (!plan.informative) {
    // A viewport of blank page carries nothing to judge: the rows agree however the frames are
    // aligned. Take the distance the last step actually travelled, so a gap between
    // sections does not stall the run; the caller caps how many blank rows may be added in a row.
    const expected = options?.expectedOffset;
    const content = plan.rows.some(row => row.content && row.y >= plan.contentTop && row.y < plan.contentBottom);
    if (options?.allowBlank && expected && expected >= minimumBlankStep && !content) return { offset: expected, error: 0, blank: true };
    // Rows are there but none of them moved: the page has reached a still viewport (an animating
    // header is what changed), so this is no movement rather than a lost overlap.
    if (content) return { offset: 0, error: 0 };
    throw new ScrollMatchError('无法找到可靠重叠区域。请先暂停，稍向上回退后继续；避免一次滚过整屏，或框选实际滚动的内容区域。',
      false, { changed, sampled, informative: plan.informative, contentRows: 0, top: plan.contentTop, bottom: plan.contentBottom,
        ...(band ? { bandFrom: band.start, bandTo: band.end } : {}) });
  }
  const samples = coarseSamples(plan);
  // Coarse pass over every offset: cheap strided rows propose candidates, the full-overlap verifier
  // decides. Runs of neighbouring offsets are collapsed to their peak before the dense check.
  const scores = new Float32Array(maximumOffset + 1);
  for (let offset = 1; offset <= maximumOffset; offset++) {
    const score = coarseScore(samples, plan, previous, offset);
    if (score !== undefined) scores[offset] = score;
  }
  const threshold = 0.55;
  const runs: { start: number; end: number; best: number; bestScore: number }[] = [];
  for (let offset = 1; offset <= maximumOffset; offset++) {
    if (scores[offset] < threshold) continue;
    const start = offset;
    let best = offset, bestScore = scores[offset];
    while (offset + 1 <= maximumOffset && scores[offset + 1] >= threshold) {
      offset++;
      if (scores[offset] > bestScore) { best = offset; bestScore = scores[offset]; }
    }
    runs.push({ start, end: offset, best, bestScore });
  }
  const candidates = new Set<number>();
  for (const run of [...runs].sort((a, b) => b.bestScore - a.bestScore).slice(0, 24)) {
    if (run.end - run.start <= 8) for (let offset = run.start; offset <= run.end; offset++) candidates.add(offset);
    else {
      candidates.add(run.best);
      if (run.best > 1) candidates.add(run.best - 1);
      if (run.best < maximumOffset) candidates.add(run.best + 1);
    }
  }
  const expected = options?.expectedOffset;
  if (expected && expected >= 1 && expected <= maximumOffset) {
    const peak = Math.round(expected);
    candidates.add(peak);
    if (peak > 1) candidates.add(peak - 1);
    if (peak < maximumOffset) candidates.add(peak + 1);
  }
  interface VerifiedOffset { offset: number; error: number; seam?: number }
  const verified: VerifiedOffset[] = [];
  for (const offset of [...candidates].sort((a, b) => a - b)) {
    const evidence = evidenceAt(plan, previous, offset);
    if (!evidence || evidence.informative < minimumInformativeRows) continue;
    if (evidence.matched / evidence.informative < matchingRowFraction) continue;
    // The seam sits in the middle of the confirmed overlap, so the two frames agree on both sides of
    // it and a one-pixel misalignment cannot leave a visible tear at the join.
    const aligned = [...evidence.rows].sort((a, b) => a - b);
    verified.push({ offset, error: evidence.error, ...(aligned.length ? { seam: aligned[Math.floor(aligned.length / 2)] } : {}) });
  }
  if (!verified.length) {
    throw new ScrollMatchError('无法找到可靠重叠区域。请先暂停，稍向上回退后继续；避免一次滚过整屏，或框选实际滚动的内容区域。',
      false, { changed, informative: plan.informative, contentRows: plan.rows.filter(row => row.content).length,
        candidates: candidates.size, verified: 0, top: plan.contentTop, bottom: plan.contentBottom,
        ...(band ? { bandFrom: band.start, bandTo: band.end } : {}) });
  }
  // One displacement almost never confirms a single pixel: block-aligned content and the luma
  // tolerance also confirm the offsets next to it. Those neighbours are one answer, not a repeat, so
  // ambiguity is judged on separated runs of confirmed offsets. The lowest residual inside a run is
  // the offset where rows actually line up.
  const clusters: VerifiedOffset[][] = [];
  for (const item of [...verified].sort((a, b) => a.offset - b.offset)) {
    const current = clusters[clusters.length - 1];
    if (current && item.offset - current[current.length - 1]!.offset <= 4) current.push(item);
    else clusters.push([item]);
  }
  const representative = (cluster: VerifiedOffset[]) => cluster.reduce((a, b) => (b.error < a.error ? b : a), cluster[0]!);
  let chosen: VerifiedOffset | undefined;
  if (expected) {
    // Several distances can confirm equally well on a repeating layout. The requested travel is what
    // tells the real one from a repeat; a single confirmed run needs no tie-breaker.
    const tolerance = Math.max(4, Math.round(expected * 0.25));
    const near = clusters.map(representative)
      .filter(item => Math.abs(item.offset - expected) <= tolerance)
      .sort((a, b) => Math.abs(a.offset - expected) - Math.abs(b.offset - expected) || a.error - b.error);
    if (near.length) chosen = near[0];
    else if (clusters.length === 1) chosen = representative(clusters[0]!);
    else throw new ScrollMatchError('画面重复或匹配不明确，请选择更有辨识度的内容区域，勿强行拼接', true);
  } else {
    // The true displacement leaves a much smaller residual than a coincidental repeat, so the frames
    // themselves rank the confirmed distances; only a close runner-up is reported as ambiguous.
    const confirmed = clusters.map(representative);
    const best = confirmed.reduce((a, b) => (b.error < a.error ? b : a), confirmed[0]!);
    const rival = confirmed.reduce<VerifiedOffset | undefined>(
      (a, item) => Math.abs(item.offset - best.offset) > 2 && (!a || item.error < a.error) ? item : a, undefined);
    if (rival && rival.error - best.error < ambiguityMargin) throw new ScrollMatchError('画面重复或匹配不明确，请选择更有辨识度的内容区域，勿强行拼接', true);
    chosen = best;
  }
  return { offset: chosen.offset, error: chosen.error, seam: chosen.seam, ...(band ? { band } : {}) };
}

// The band is the strip that actually scrolls: the rows that changed across a real share of the
// sampled width, relative to the busiest row. A caret, a clock or the mouse cursor changes only a few
// columns per row and stays outside it, so a still title bar, status bar or taskbar is dropped from the
// stitch instead of being repeated once per captured frame.
function movingBand(rowChanges: Uint32Array, movedRows: Uint8Array, rowSamples: number, edge: number): ScrollBand | undefined {
  const height = rowChanges.length;
  let peak = 0;
  for (let y = 0; y < height; y++) if (rowChanges[y] > peak) peak = rowChanges[y];
  if (!peak) return undefined;
  const threshold = Math.max(2, Math.ceil(peak * 0.3), Math.ceil(rowSamples * 0.02));
  let start = 0, end = height;
  while (start < end && rowChanges[start] < threshold) start++;
  while (end > start && rowChanges[end - 1] < threshold) end--;
  // Grow back over the sparse rows of the same strip (blank rows between lines of text) without ever
  // hopping across a blank band, which is what keeps a ticking clock or a caret out of the strip.
  while (start > 0 && movedRows[start - 1]) start--;
  while (end < height && movedRows[end]) end++;
  // Rows the sampler never visits look unchanged; that is a margin of the scan, not fixed chrome.
  return end - start >= 20 && (start > edge || end < height - edge) ? { start, end } : undefined;
}
