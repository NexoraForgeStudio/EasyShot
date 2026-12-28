import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as editor from '../src/shared/editor.ts';

test('image export defaults preserve original PNG size and never mutate the supplied settings', () => {
  assert.ok('parseImageExport' in editor, 'validated image export settings must exist');
  const natural = { width: 368, height: 288 };
  assert.deepEqual(editor.parseImageExport(undefined, natural), { format: 'png', ...natural, quality: 90, matte: '#ffffff' });
  const settings = { format: 'jpeg', width: 184, height: 144, quality: 95, matte: '#2060a0' }, before = structuredClone(settings);
  assert.deepEqual(editor.parseImageExport(settings, natural), settings);
  assert.deepEqual(settings, before);
  assert.deepEqual(natural, { width: 368, height: 288 });
});

test('image export rejects invalid formats, incomplete dimensions and malformed quality or matte', () => {
  assert.ok('parseImageExport' in editor);
  for (const quality of [1, 100]) assert.equal(editor.parseImageExport({ format: 'jpeg', quality }, { width: 400, height: 300 }).quality, quality);
  for (const settings of [null, [], { format: 'gif' }, { width: 20 }, { height: 20 },
    { width: 0, height: 1 }, { width: 1.2, height: 2 }, { width: NaN, height: 2 },
    { width: 2, height: Infinity }, { quality: 0 }, { quality: 101 }, { quality: 40.5 }, { matte: 'transparent' }]) {
    assert.throws(() => editor.parseImageExport(settings, { width: 400, height: 300 }), /导出|尺寸|格式|质量|底色/);
  }
});

test('image export accepts exact 30000-side and 80-million-pixel limits and rejects the next step', () => {
  assert.ok('parseImageExport' in editor);
  assert.equal(editor.parseImageExport({ width: 30000, height: 1 }, { width: 1, height: 1 }).width, 30000);
  assert.equal(editor.parseImageExport({ width: 10000, height: 8000 }, { width: 1, height: 1 }).height, 8000);
  assert.throws(() => editor.parseImageExport({ width: 30001, height: 1 }, { width: 1, height: 1 }), /30000/);
  assert.throws(() => editor.parseImageExport({ width: 10000, height: 8001 }, { width: 1, height: 1 }), /8000 万/);
  assert.throws(() => editor.parseImageExport(undefined, { width: 0, height: 1 }), /尺寸/);
});
