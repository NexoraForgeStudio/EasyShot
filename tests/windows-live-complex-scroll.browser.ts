import { detectFixedScrollEdges, planScrollFrame } from '../src/shared/scroll';
import type { PixelFrame, ScrollPlacement } from '../src/shared/scroll';
import type { CaptureFrame, Rect } from '../src/shared/model';
import { loadImage } from '../src/render';

function unwrap<T>(value: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!value.ok) throw new Error(value.error); return value.value;
}
let first: CaptureFrame, source: string, region: Rect;
let state: ScrollPlacement['state'] | undefined, combined: HTMLCanvasElement | undefined;
let count = 0;
async function pixels(frame: CaptureFrame, crop: Rect): Promise<PixelFrame> {
  const image = await loadImage(frame.dataUrl), canvas = document.createElement('canvas');
  canvas.width = crop.width; canvas.height = crop.height;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
  return context.getImageData(0, 0, crop.width, crop.height);
}
export async function prepare(id: string) {
  source = id; first = unwrap(await window.easyshot.captureFrame(id, true));
  return { width: first.width, height: first.height };
}
export async function detect() {
  const next = unwrap(await window.easyshot.captureFrame(source, true));
  const full = { x: 0, y: 0, width: first.width, height: first.height };
  const result = detectFixedScrollEdges(await pixels(first, full), await pixels(next, full), 'vertical');
  region = result.region;
  return result;
}
export async function begin() {
  state = undefined; combined = undefined; count = 0;
  const started = unwrap(await window.easyshot.startManualScroll(source, region, { width: first.width, height: first.height }));
  return append(await pixels(started.frame, region));
}
function append(frame: PixelFrame) {
  const placement = planScrollFrame(state, frame, 'vertical');
  state = placement.state;
  if (placement.added) {
    const tile = document.createElement('canvas'); tile.width = frame.width; tile.height = frame.height;
    tile.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(frame.data), frame.width, frame.height), 0, 0);
    const output = document.createElement('canvas'); output.width = placement.width; output.height = placement.height;
    const context = output.getContext('2d')!;
    if (combined) context.drawImage(combined, placement.previous.x, placement.previous.y);
    const { source: rect, destination } = placement;
    context.drawImage(tile, rect.x, rect.y, rect.width, rect.height, destination.x, destination.y, rect.width, rect.height);
    combined = output; count++;
  }
  return { width: placement.width, height: placement.height, count, added: placement.added, offset: placement.match.offset };
}
export async function next() {
  const frame = unwrap(await window.easyshot.autoScrollFrame());
  return append(await pixels(frame, region));
}
export async function finish() {
  unwrap(await window.easyshot.stopAutoScroll());
  if (!combined) throw new Error('No accepted content');
  const captured = unwrap(await window.easyshot.retainImage(combined.toDataURL('image/png'), 'Owned embedded reverse long screenshot', true));
  return { captured, count, region };
}
