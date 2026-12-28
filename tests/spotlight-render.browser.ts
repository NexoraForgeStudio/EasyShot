import { drawSpotlights } from '../src/render';
import { annotationPaintOrder } from '../src/shared/annotations';
import type { Annotation } from '../src/shared/model';

// Bundle with esbuild and inject into an isolated browser page.
const results: string[] = [];
function check(condition: boolean, message: string) { if (!condition) throw new Error(message); }
function same(a: readonly number[], b: readonly number[]) { return a.length === b.length && a.every((n, i) => n === b[i]); }
function pixel(canvas: HTMLCanvasElement, x: number, y: number) {
  return [...canvas.getContext('2d')!.getImageData(x, y, 1, 1).data];
}
function surface(width = 120, height = 100) {
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.fillStyle = '#ffffff'; context.fillRect(0, 0, width, height);
  return { canvas, context };
}

function run() {
  const { canvas, context } = surface();
  const a: Annotation = { id: 'a', type: 'spotlight', x: 20, y: 20, width: 40, height: 40, color: '#000000', stroke: 4 };
  const b: Annotation = { ...a, id: 'b', x: 40, y: 40 };
  const crop = { x: 0, y: 0, width: 120, height: 100 };
  drawSpotlights(context, [a, b], crop, 0.6);
  check(same(pixel(canvas, 5, 5), [102, 102, 102, 255]), 'Outside must be dimmed exactly once');
  for (const [x, y] of [[30, 30], [50, 50], [70, 70]]) check(same(pixel(canvas, x, y), [255, 255, 255, 255]), 'Union, including overlap, must remain fully bright');
  const expected = surface(); expected.context.fillStyle = '#666666'; expected.context.fillRect(0, 0, 120, 100);
  expected.context.fillStyle = '#ffffff'; expected.context.fillRect(20, 20, 40, 40); expected.context.fillRect(40, 40, 40, 40);
  check(same([...context.getImageData(0, 0, 120, 100).data], [...expected.context.getImageData(0, 0, 120, 100).data]), 'Every union pixel must match the independent reference');
  check(canvas.toDataURL('image/png') === expected.canvas.toDataURL('image/png'), 'Actual encoded PNG must match the reference canvas');
  results.push('union and overlap match all 12000 reference pixels and encoded PNG');
  const identical = surface(); drawSpotlights(identical.context, [a, { ...a, id: 'same' }], crop);
  check(same(pixel(identical.canvas, 30, 30), [255, 255, 255, 255]) && same(pixel(identical.canvas, 5, 5), [102, 102, 102, 255]), 'Identical holes must not cancel or double dim');
  results.push('duplicate holes do not cancel or accumulate dimming');
  const empty = surface(); drawSpotlights(empty.context, [], crop);
  check(same(pixel(empty.canvas, 5, 5), [255, 255, 255, 255]), 'No spotlight must preserve original pixels');
  drawSpotlights(empty.context, [{ ...a, width: 0 }], crop);
  check(same(pixel(empty.canvas, 5, 5), [255, 255, 255, 255]), 'A zero-size draft must not dim everything');
  results.push('no regions or zero-size draft preserves original pixels');
  const rotated = surface(); drawSpotlights(rotated.context, [{ ...a, width: 60, height: 20, rotation: 90 }], crop);
  check(same(pixel(rotated.canvas, 50, 10), [255, 255, 255, 255]) && same(pixel(rotated.canvas, 25, 30), [102, 102, 102, 255]), 'Rotated hole must match object geometry');
  results.push('rotated focus regions match transformed geometry');
  const cropped = surface(90, 80); cropped.context.translate(-10, -10);
  drawSpotlights(cropped.context, [a, b], { x: 10, y: 10, width: 90, height: 80 });
  check(same(pixel(cropped.canvas, 20, 20), [255, 255, 255, 255]) && same(pixel(cropped.canvas, 79, 9), [102, 102, 102, 255]), 'Crop coordinates must not shift focus regions');
  results.push('nonzero crop origin aligns the overlay correctly');
  const alpha = surface(); alpha.context.clearRect(0, 0, 120, 100);
  alpha.context.fillStyle = 'rgba(255,255,255,0.5)'; alpha.context.fillRect(0, 0, 120, 100); alpha.context.clearRect(0, 0, 8, 8);
  drawSpotlights(alpha.context, [a, b], crop);
  check(same(pixel(alpha.canvas, 2, 2), [0, 0, 0, 0]), 'Dimming must not paint transparent pixels');
  check(pixel(alpha.canvas, 10, 10)[3] === 128 && pixel(alpha.canvas, 30, 30)[3] === 128, 'Dimming must preserve alpha inside and outside focus');
  results.push('transparent and semitransparent content alpha is preserved');
  const privacy = surface();
  const mask: Annotation = { ...a, id: 'private', type: 'redact', x: 25, y: 25, width: 10, height: 10 };
  for (const mark of annotationPaintOrder([mask, a, b])) {
    if (mark.id === a.id) drawSpotlights(privacy.context, [a, b], crop);
    else if (mark.type === 'redact') { privacy.context.fillStyle = '#171717'; privacy.context.fillRect(mark.x, mark.y, mark.width, mark.height); }
  }
  check(same(pixel(privacy.canvas, 30, 30), [23, 23, 23, 255]), 'Bright holes must not erase privacy masks painted last');
  results.push('paint ordering leaves opaque privacy pixels unchanged');
  check(context.globalAlpha === 1 && context.globalCompositeOperation === 'source-over' && context.getTransform().isIdentity, 'Renderer must restore context state');
  results.push('drawing restores alpha, compositing and transformation state');
  document.body.textContent = JSON.stringify({ ok: true, scope: 'shared overlay renderer, not full editor integration', results });
}

try { run(); }
catch (error) { document.body.textContent = JSON.stringify({ ok: false, results, error: error instanceof Error ? error.message : String(error) }); }
