import { planScrollFrame, runAutoScroll } from '../src/shared/scroll';
import type { PixelFrame, ScrollPlacement } from '../src/shared/scroll';
import type { Rect } from '../src/shared/model';
import { loadImage } from '../src/render';

function unwrap<T>(value: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!value.ok) throw new Error(value.error); return value.value;
}
function pixels(image: HTMLImageElement, rect: Rect): PixelFrame {
  const canvas = document.createElement('canvas'); canvas.width = rect.width; canvas.height = rect.height;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
  return context.getImageData(0, 0, rect.width, rect.height);
}
export async function stitchOwnedWindow(sourceId: string, marker?: { x: number; y: number }) {
  const preview = unwrap(await window.easyshot.captureFrame(sourceId, true));
  const previewImage = await loadImage(preview.dataUrl);
  let markerPixel: number[] | undefined;
  if (marker) {
    const patch = pixels(previewImage, { x: marker.x - 3, y: marker.y - 3, width: 7, height: 7 });
    markerPixel = [...patch.data.slice((3 * 7 + 3) * 4, (3 * 7 + 3) * 4 + 4)];
    for (let i = 0; i < patch.data.length; i += 4) {
      if (patch.data[i] > 240 && patch.data[i + 1] < 20 && patch.data[i + 2] > 240) throw new Error('目标窗口取帧包含了遮挡窗口，已中止');
    }
  }
  const region = { x: Math.floor(preview.width * .08), y: Math.floor(preview.height * .08),
    width: Math.floor(preview.width * .84), height: Math.floor(preview.height * .84) };
  const initial = pixels(previewImage, region);
  const controller = new AbortController();
  let state: ScrollPlacement['state'] | undefined, combined: HTMLCanvasElement | undefined;
  const offsets: number[] = [], samples: { dataUrl: string; width: number; height: number }[] = [];
  let cursorPixels = 0;
  try {
    unwrap(await window.easyshot.startAutoScroll(sourceId, region, { width: preview.width, height: preview.height }));
    const result = await runAutoScroll({
      signal: controller.signal,
      capture: async () => {
        const frame = unwrap(await window.easyshot.autoScrollFrame());
        if (frame.width !== preview.width || frame.height !== preview.height) throw new Error('Source dimensions changed');
        const image = await loadImage(frame.dataUrl);
        const result = pixels(image, region);
        // The owned texture contains only RGB values 30..219. Pure white/black
        // pixels inside this ROI reveal a cursor or invalid placeholder frame.
        let unexpected = 0;
        for (let i = 0; i < result.data.length; i += 4) {
          if ([0, 1, 2].every(c => result.data[i + c] > 240) || [0, 1, 2].every(c => result.data[i + c] < 16)) unexpected++;
        }
        cursorPixels = Math.max(cursorPixels, unexpected);
        if (unexpected) throw new Error(`窗口采集含光标或占位像素（${unexpected}），长图未保存`);
        return result;
      },
      step: async () => { unwrap(await window.easyshot.stepAutoScroll()); },
      append: async (frame, offset, seam) => {
        const placement = planScrollFrame(state, frame, 'vertical', { offset, seam, error: 0 });
        const tile = document.createElement('canvas'); tile.width = frame.width; tile.height = frame.height;
        tile.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(frame.data), frame.width, frame.height), 0, 0);
        const next = document.createElement('canvas'); next.width = placement.width; next.height = placement.height;
        const context = next.getContext('2d')!;
        if (combined) context.drawImage(combined, placement.previous.x, placement.previous.y);
        const { source, destination } = placement;
        context.drawImage(tile, source.x, source.y, source.width, source.height, destination.x, destination.y, source.width, source.height);
        combined = next; state = placement.state; offsets.push(offset);
        samples.push({ dataUrl: tile.toDataURL('image/png'), width: frame.width, height: frame.height });
        const thumb = document.createElement('canvas'); thumb.width = 180; thumb.height = Math.max(1, Math.round(180 / next.width * next.height));
        if (thumb.height > 280) { thumb.height = 280; thumb.width = Math.max(1, Math.round(280 / next.height * next.width)); }
        thumb.getContext('2d')!.drawImage(next, 0, 0, thumb.width, thumb.height);
        unwrap(await window.easyshot.updateAutoScroll({ dataUrl: thumb.toDataURL('image/png'), width: next.width, height: next.height, frames: offsets.length }));
      },
    });
    unwrap(await window.easyshot.stopAutoScroll());
    if (!combined) throw new Error('No stitched output');
    const captured = unwrap(await window.easyshot.retainImage(combined.toDataURL('image/png'), 'Windows owned long screenshot', true));
    return { result, captured, region, preview, offsets, samples, markerPixel, cursorPixels,
      initial: { width: initial.width, height: initial.height }, output: { width: combined.width, height: combined.height } };
  } finally { unwrap(await window.easyshot.stopAutoScroll()); }
}
