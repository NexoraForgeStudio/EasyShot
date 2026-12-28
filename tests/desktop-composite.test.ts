import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

async function api() {
  const path = new URL('../src/shared/desktop-composite.ts', import.meta.url);
  assert.ok(existsSync(path), 'cross-display logical-pixel compositor is missing');return import(path.href);
}
const displays = [
  { id: 2, bounds: { x: 0, y: 10, width: 2, height: 2 }, scaleFactor: 2 },
  { id: 1, bounds: { x: -2, y: 10, width: 2, height: 2 }, scaleFactor: 1 },
];
test('desktop composition maps negative origins/mixed DPI onto one stable logical-pixel canvas', async () => {
  const { desktopCompositeLayout, composeDesktopBitmaps } = await api();
  const layout = desktopCompositeLayout(displays);
  assert.deepEqual(layout.bounds, { x: -2, y: 10, width: 4, height: 2 });
  assert.equal(layout.signature, desktopCompositeLayout([...displays].reverse()).signature);
  assert.notEqual(layout.signature, desktopCompositeLayout(displays.map(d => ({ ...d, scaleFactor: 1 }))).signature);
  const one = new Uint8Array(16).fill(100), two = new Uint8Array(64).fill(200);
  const output = composeDesktopBitmaps(layout, [{ id: 1, width: 2, height: 2, data: one }, { id: 2, width: 4, height: 4, data: two }]);
  assert.equal(output.length, 32);assert.deepEqual([...output.slice(0, 16)], [...one.slice(0, 8), ...two.slice(0, 8)]);
});
test('desktop gaps are opaque black; invalid displays, missing sources and excessive buffers fail explicitly', async () => {
  const { desktopCompositeLayout, composeDesktopBitmaps } = await api();
  const layout = desktopCompositeLayout([displays[0], { ...displays[1], bounds: { ...displays[1].bounds, x: -4 } }]);
  const output = composeDesktopBitmaps(layout, displays.map(d => ({ id: d.id, width: 2, height: 2, data: new Uint8Array(16).fill(200) })));
  assert.deepEqual([...output.slice(8, 16)], [0, 0, 0, 255, 0, 0, 0, 255]);
  assert.throws(() => desktopCompositeLayout([]));assert.throws(() => desktopCompositeLayout([displays[0], displays[0]]));
  assert.throws(() => desktopCompositeLayout([{ ...displays[0], bounds: { x: 0, y: 0, width: 5000, height: 5000 } }]), /2000|像素/);
  assert.throws(() => composeDesktopBitmaps(layout, []), /来源/);
  assert.throws(() => composeDesktopBitmaps(layout, [{ id: 2, width: 2, height: 2, data: new Uint8Array(2) }]), /像素|来源/);
});

test('vertical placement and mirrored overlap use deterministic display-ID layering; configuration signatures track every coordinate', async () => {
  const { desktopCompositeLayout, composeDesktopBitmaps } = await api();
  const vertical = displays.map(d => ({ ...d, bounds: { ...d.bounds, x: -2, y: d.id === 1 ? -2 : 0 } }));
  const layout = desktopCompositeLayout(vertical);
  assert.deepEqual(layout.bounds, { x: -2, y: -2, width: 2, height: 4 });
  const frames = displays.map(d => ({ id: d.id, width: 2, height: 2, data: new Uint8Array(16).fill(d.id * 50) }));
  assert.deepEqual([...composeDesktopBitmaps(layout, frames)], [...frames[1].data, ...frames[0].data]);
  const mirrored = desktopCompositeLayout(displays.map(d => ({ ...d, bounds: { x: 0, y: 0, width: 2, height: 2 } })));
  assert.deepEqual(composeDesktopBitmaps(mirrored, frames), frames[0].data);
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    assert.notEqual(layout.signature, desktopCompositeLayout(vertical.map((d, i) => i ? d : { ...d, bounds: { ...d.bounds, [key]: d.bounds[key] + 1 } })).signature);
  }
});
