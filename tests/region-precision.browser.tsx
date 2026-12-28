import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { DesktopWindow } from '../src/components/DesktopWindow';
import { drawRegionMagnifier } from '../src/region-precision';
import { regionMagnifierSample } from '../src/shared/region-precision';
import type { Rect, ToolWindowData } from '../src/shared/model';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
const host = document.createElement('div');
document.body.replaceChildren(host);
const root = createRoot(host), results: string[] = [];
function check(condition: unknown, message: string) { if (!condition) throw new Error(message); }
const source = document.createElement('canvas');
source.width = 800; source.height = 600;
const context = source.getContext('2d', { willReadFrequently: true })!, pixels = context.createImageData(800, 600);
for (let y = 0; y < 600; y++) for (let x = 0; x < 800; x++) pixels.data.set([x % 251, y % 251, (x + y) % 251, 255], (y * 800 + x) * 4);
context.putImageData(pixels, 0, 0);
const frame: ToolWindowData = { kind: 'region', dataUrl: source.toDataURL(), width: 400, height: 300, imageWidth: 800, imageHeight: 600,
  displayBounds: { x: -400, y: -100, width: 400, height: 300 },
  snapTargets: [{ id: 'window', name: 'Window', rect: { x: 100, y: 100, width: 120, height: 80 } }] };
let data = frame, selected: Rect | undefined, cancelled = 0, key = 0;
Object.defineProperty(window, 'easyshot', { configurable: true, value: {
  toolWindowData: async () => ({ ok: true, value: data }),
  selectRegion: async (rect: Rect) => { selected = rect; return { ok: true, value: undefined }; },
  cancelRegion: async () => { cancelled++; return { ok: true, value: undefined }; },
} });
const settle = () => act(async () => { await Promise.resolve(); });
async function mount(next = frame) {
  data = next;
  await act(async () => root.render(<DesktopWindow key={++key} />));
  const image = host.querySelector('img.region-snapshot')!;
  check(image instanceof HTMLImageElement, 'Region snapshot is present');
  await act(async () => {
    if (image.complete && image.naturalWidth) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Snapshot load timed out')), 5000);
      image.addEventListener('load', () => { clearTimeout(timer); resolve(); }, { once: true });
      image.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Snapshot failed to load')); }, { once: true });
    });
  });
  // Synthetic pointer events cannot establish native pointer capture.
  host.querySelector<HTMLElement>('.region-window')!.setPointerCapture = () => {};
}
function pointer(type: string, x: number, y: number, target = host.querySelector<HTMLElement>('.region-window')!) {
  const bounds = host.querySelector<HTMLElement>('.region-window')!.getBoundingClientRect();
  act(() => target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0,
    clientX: bounds.left + x / data.width * bounds.width, clientY: bounds.top + y / data.height * bounds.height })));
}
function input(label: string) { return host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!; }
function click(label: string) {
  // The primary action carries an Enter glyph in the pill; match on its caption alone.
  const button = [...host.querySelectorAll('button')].find(b => b.textContent?.replace('↵', '') === label)!;
  check(button, `Button exists: ${label}`);
  act(() => button.click());
}

async function run() {
  const tiny = document.createElement('canvas');
  tiny.width = 1; tiny.height = 1; tiny.getContext('2d')!.fillRect(0, 0, 1, 1);
  let compared = 0;
  for (const [image, viewport] of [[source, frame], [source, { width: 800, height: 600 }], [source, { width: 640, height: 400 }], [tiny, { width: 400, height: 300 }]] as const) {
  for (const cursor of [{ x: 20.3, y: 30.7 }, { x: 0, y: 0 }, { x: viewport.width, y: viewport.height }, { x: viewport.width - .1, y: 0 }]) {
    const sample = regionMagnifierSample(cursor, viewport, image), canvas = document.createElement('canvas');
    drawRegionMagnifier(canvas, image, sample);
    const actual = canvas.getContext('2d')!.getImageData(0, 0, 108, 108).data;
    for (let y = 0; y < 108; y++) for (let x = 0; x < 108; x++) {
      const sx = sample.pixel.x - 4 + Math.floor(x / 12), sy = sample.pixel.y - 4 + Math.floor(y / 12);
      const expected = sx >= 0 && sy >= 0 && sx < image.width && sy < image.height ? [sx % 251, sy % 251, (sx + sy) % 251, 255] : [0, 0, 0, 0];
      check(expected.every((value, channel) => value === actual[(y * 108 + x) * 4 + channel]), `Exact nearest-neighbor pixel at ${cursor.x},${cursor.y}: ${x},${y}`);
      compared++;
    }
  }
  }
  results.push(`all ${compared} magnifier pixels match at 1x, 2x, nonuniform ratios and padded one-pixel/edge snapshots`);
  await mount();
  check(!host.querySelector('.region-bar') && !input('显示像素放大镜') && !input('显示辅助十字线'), 'Screenshot selection has no card or precision controls');
  pointer('pointermove', 350, 280); await settle();
  check(!host.querySelector('.region-magnifier') && !host.querySelector('.region-crosshair'), 'Screenshot selection never shows a lens or crosshair');
  pointer('pointerdown', 101, 102); pointer('pointermove', 219, 178);
  check(host.textContent?.includes('240 × 160 px'), 'Bare drag previews the exact snapped pixel size');
  pointer('pointerup', 219, 178); await settle();
  check(selected?.x === 100 && selected.y === 100 && selected.width === 120 && selected.height === 80, 'Pointer release finishes the screenshot with the snapped rectangle');
  check(!host.querySelector('.region-bar'), 'Submitting never flashes a settings card');
  results.push('bare screenshot drag previews and submits the exact snapped rectangle without a card or aids');
  await mount({ ...frame, recording: true, recordingMode: 'region' });
  check(!input('显示像素放大镜').checked && input('显示辅助十字线').checked, 'Region recording guides default on and the lens defaults off');
  check(!host.querySelector('.region-magnifier'), 'No stale lens before pointer movement');
  pointer('pointermove', 350, 280); await settle();
  check(!host.querySelector('.region-magnifier') && Boolean(host.querySelector('.region-crosshair')), 'An unmodified region drag shows only the crosshair');
  act(() => input('显示像素放大镜').click());
  pointer('pointermove', 350, 280); await settle();
  const lens = host.querySelector<HTMLCanvasElement>('canvas[aria-label="选区像素放大镜"]')!;
  check(lens && [...lens.getContext('2d')!.getImageData(54, 54, 1, 1).data].join(',') === '198,58,5,255', 'Lens center samples undimmed actual image pixel');
  check(host.textContent?.includes('源像素 700, 560') && host.textContent?.includes('屏幕逻辑 -50, 180'), 'Local pixel and negative-origin logical coordinates are distinct');
  check(host.querySelector<HTMLElement>('.region-crosshair-v')?.style.left === '87.5%', 'Crosshair follows logical point');
  results.push('region recording opens with guides only and the lens samples exactly once switched on');
  act(() => input('显示像素放大镜').click());
  check(!host.querySelector('.region-magnifier') && host.querySelector('.region-crosshair'), 'Lens toggle does not change crosshair');
  act(() => input('显示辅助十字线').click());
  check(!host.querySelector('.region-crosshair'), 'Crosshair can be disabled independently');
  act(() => { input('显示像素放大镜').click(); input('显示辅助十字线').click(); });
  pointer('pointermove', 350, 280); await settle();
  pointer('pointermove', 20, 20, host.querySelector<HTMLElement>('.region-bar')!);
  check(!host.querySelector('.region-magnifier') && !host.querySelector('.region-crosshair'), 'Hovering the confirmation card hides precision aids');
  results.push('independent switches and the confirmation card do not interfere with pointer selection');
  click('居中');
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true })));
  click('使用此区域'); await settle();
  check(selected?.x === 81 && selected.y === 70 && selected.width === 240 && selected.height === 180, 'Recording region keyboard alternatives and finish payload are unchanged');
  check(!host.querySelector('.region-magnifier'), 'Submission hides precision aids');
  results.push('recording region keyboard alternatives and finish payload remain unchanged');
  await mount({ ...frame, imageWidth: 801 });
  pointer('pointermove', 350, 280);
  check(host.querySelector('[role="alert"]')?.textContent?.includes('屏幕快照尺寸不匹配') && !host.querySelector('canvas'), 'Mismatched snapshot dimensions are explicit and cannot supply lens pixels');
  await mount();
  act(() => host.querySelector('img.region-snapshot')!.dispatchEvent(new Event('error')));
  pointer('pointermove', 350, 280);
  check(host.querySelector('[role="alert"]')?.textContent?.includes('无法加载屏幕快照') && !host.querySelector('canvas'), 'Snapshot decoding failures are explicit and cannot supply stale lens pixels');
  results.push('snapshot dimensions and decoding failures are explicit without stale samples');
  await mount({ ...frame, recording: true, recordingMode: 'screen' });
  pointer('pointermove', 350, 280);
  check(!host.querySelector('.region-magnifier') && !host.querySelector('.region-crosshair') && !input('显示像素放大镜'), 'Full-screen recording selector has no free-region aids');
  await mount({ ...frame, recording: true, recordingMode: 'window' });
  pointer('pointermove', 350, 280);
  check(!host.querySelector('.region-magnifier') && !input('显示辅助十字线'), 'Window recording selector is unchanged');
  await mount({ ...frame, recording: true, recordingMode: 'region' });
  check(Boolean(input('显示像素放大镜')) && input('显示辅助十字线').checked, 'Region recording reopens the precision aids');
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))); await settle();
  check(cancelled === 1, 'Escape cancellation remains available');
  results.push('screen/window recording exclusion, region reuse and Escape cancellation');
  act(() => root.unmount());
  document.body.textContent = JSON.stringify({ passed: results.length, results });
}
run().catch(error => { document.body.textContent = JSON.stringify({ error: String(error), results }); });
