import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as editor from '../src/shared/editor.ts';
import type { EditorDocument } from '../src/shared/model.ts';

const doc: EditorDocument = {
  source: 'fixture', width: 400, height: 200,
  crop: { x: 50, y: 20, width: 200, height: 100 }, annotations: [],
};

test('frame layout preserves legacy dimensions and includes exact pixel padding', () => {
  assert.equal(typeof editor.documentLayout, 'function', 'framed document layout must exist');
  assert.deepEqual(editor.documentLayout(doc), { width: 200, height: 100, insetX: 0, insetY: 0, radius: 0 });
  assert.deepEqual(editor.documentLayout({ ...doc, width: 40000, height: 1, crop: { x: 0, y: 0, width: 40000, height: 1 } }),
    { width: 40000, height: 1, insetX: 0, insetY: 0, radius: 0 });
  const framed = { ...doc, frame: { background: 'solid', color: '#ffffff', colorEnd: '#087f72', padding: 40, radius: 12, shadow: 'soft' } };
  assert.deepEqual(editor.documentLayout(framed), { width: 280, height: 180, insetX: 40, insetY: 40, radius: 12 });
  assert.deepEqual(editor.documentLayout({ ...framed, frame: { ...framed.frame, padding: 512, radius: 128 } }),
    { width: 1224, height: 1124, insetX: 512, insetY: 512, radius: 50 });
});

test('framed pointer mapping ignores background and keeps crop source coordinates at Retina scale', () => {
  assert.equal(typeof editor.documentPoint, 'function', 'framed document coordinates must exist');
  const framed = { ...doc, frame: { background: 'solid', color: '#ffffff', colorEnd: '#087f72', padding: 40, radius: 12, shadow: 'soft' } };
  const bounds = { left: 10, top: 20, width: 140, height: 90 };
  assert.deepEqual(editor.documentPoint({ x: 80, y: 65 }, bounds, framed), { x: 150, y: 70 });
  assert.equal(editor.documentPoint({ x: 15, y: 25 }, bounds, framed), null);
  assert.deepEqual(editor.documentPoint({ x: 15, y: 25 }, bounds, framed, true), { x: 50, y: 20 });
});

test('every aspect and anchor layout keeps the content inside the framed output', () => {
  // The frame panel dropped the Horizontal content alignment/Vertical alignment pickers, but a saved project or preset still carries an
  // anchor layout and the renderer honours it. Only the centred anchors can be chosen in the UI now, so the
  // whole aspect × anchor grid is checked against the arithmetic the panel promises rather than a control.
  const frame = { background: 'solid', color: '#ffffff', colorEnd: '#087f72', padding: 40, radius: 12, shadow: 'soft' };
  for (const aspect of ['native', '1:1', '4:3', '3:4', '16:9', '9:16']) {
    const baseWidth = doc.crop.width + frame.padding * 2, baseHeight = doc.crop.height + frame.padding * 2;
    let width = baseWidth, height = baseHeight;
    if (aspect !== 'native') {
      const [ratioX, ratioY] = aspect.split(':').map(Number);
      const units = Math.ceil(Math.max(baseWidth / ratioX, baseHeight / ratioY));
      width = ratioX * units; height = ratioY * units;
    }
    const extraX = width - baseWidth, extraY = height - baseHeight;
    for (const horizontal of ['left', 'center', 'right']) for (const vertical of ['top', 'center', 'bottom']) {
      const layout = { aspect, horizontal, vertical } as const;
      assert.deepEqual(editor.documentLayout({ ...doc, frame: { ...frame, layout } }), {
        width, height, radius: frame.radius,
        insetX: frame.padding + (horizontal === 'left' ? 0 : horizontal === 'right' ? extraX : Math.floor(extraX / 2)),
        insetY: frame.padding + (vertical === 'top' ? 0 : vertical === 'bottom' ? extraY : Math.floor(extraY / 2)),
      }, `${aspect} ${horizontal}/${vertical}`);
    }
  }
});

test('frame validation rejects non-finite dimensions, invalid colors and oversized output', () => {
  assert.equal(typeof editor.documentLayout, 'function', 'frame limits must be enforced');
  const frame = { background: 'gradient', color: '#ffffff', colorEnd: '#087f72', padding: 40, radius: 12, shadow: 'soft' };
  for (const invalid of [{ padding: NaN }, { padding: -1 }, { padding: 513 }, { radius: 129 }, { color: 'url(https://example.com)' }, { shadow: 'unknown' }]) {
    assert.throws(() => editor.documentLayout({ ...doc, frame: { ...frame, ...invalid } }), /背景|留白|圆角|阴影/);
  }
  assert.throws(() => editor.documentLayout({ ...doc, crop: { x: 0, y: 0, width: 10000, height: 8000 }, frame }), /像素|尺寸/);
});
