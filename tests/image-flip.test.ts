import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as editor from '../src/shared/editor.ts';
import { parseProject, projectVersion } from '../src/shared/project.ts';
import type { EditorDocument } from '../src/shared/model.ts';
import { highlightRecognitionDocument } from '../src/shared/smart-highlight.ts';

const document: EditorDocument = {
  source: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  width: 20, height: 12, crop: { x: 4, y: 2, width: 10, height: 8 },
  annotations: [{ id: 'mask', type: 'redact', x: 5, y: 3, width: 4, height: 2, color: '#171717', stroke: 4 }],
  frame: { background: 'gradient', color: '#ffffff', colorEnd: '#087f72', padding: 3, radius: 0, shadow: 'none' },
};

test('whole-document flips compose independently, preserve editable assets and undo to the exact original state', () => {
  assert.equal(typeof editor.flipDocument, 'function', 'whole-document flip operation is required');
  const original = structuredClone(document);
  const horizontal = editor.flipDocument(document, 'horizontal');
  assert.deepEqual(horizontal.flip, { horizontal: true, vertical: false });
  assert.equal(horizontal.annotations, document.annotations);
  assert.equal(horizontal.frame, document.frame);
  assert.equal(horizontal.source, document.source);
  const both = editor.flipDocument(horizontal, 'vertical');
  assert.deepEqual(both.flip, { horizontal: true, vertical: true });
  const restored = editor.flipDocument(editor.flipDocument(both, 'horizontal'), 'vertical');
  assert.deepEqual(restored, original);
  assert.deepEqual(document, original);
  const history = editor.commit(editor.createTimeline(document), horizontal);
  assert.deepEqual(editor.undo(history).present, original);
  assert.deepEqual(editor.redo(editor.undo(history)).present, horizontal);
  assert.throws(() => Reflect.apply(editor.flipDocument, undefined, [document, 'diagonal']), /翻转/);
});

test('mirrored pointer coordinates include crop, padding, CSS scale and outside clamping', () => {
  assert.equal(typeof editor.flipDocument, 'function', 'whole-document flip operation is required');
  const bounds = { left: 100, top: 40, width: 160, height: 140 };
  const horizontal = editor.flipDocument(document, 'horizontal');
  const both = editor.flipDocument(horizontal, 'vertical');
  assert.deepEqual(editor.documentPoint({ x: 140, y: 80 }, bounds, document), { x: 5, y: 3 });
  assert.deepEqual(editor.documentPoint({ x: 220, y: 80 }, bounds, horizontal), { x: 5, y: 3 });
  assert.deepEqual(editor.documentPoint({ x: 220, y: 140 }, bounds, both), { x: 5, y: 3 });
  assert.equal(editor.documentPoint({ x: 100, y: 40 }, bounds, both), null);
  assert.deepEqual(editor.documentPoint({ x: 100, y: 40 }, bounds, both, true), { x: 14, y: 10 });
  assert.deepEqual(editor.documentLayoutPoint({ x: 90, y: 40 }, bounds, horizontal), { x: 18, y: -1 });
});

test('visual movement is reflected once without modifying numeric original-image coordinates', () => {
  assert.equal(typeof editor.documentVector, 'function', 'visual movement mapping is required');
  assert.deepEqual(editor.documentVector({ x: 3, y: -2 }, document), { x: 3, y: -2 });
  const horizontal = editor.flipDocument(document, 'horizontal');
  assert.deepEqual(editor.documentVector({ x: 3, y: -2 }, horizontal), { x: -3, y: -2 });
  assert.deepEqual(editor.documentVector({ x: 3, y: -2 }, editor.flipDocument(horizontal, 'vertical')), { x: -3, y: 2 });
});

test('flip metadata requires v10, rejects malformed values and keeps legacy projects unchanged', () => {
  const legacy = { format: 'easyshot', version: 1, name: 'Flip fixture', document };
  assert.deepEqual(parseProject(legacy), legacy);
  const flipped = { ...document, flip: { horizontal: true, vertical: false } };
  assert.equal(projectVersion(flipped), 10);
  assert.deepEqual(parseProject({ ...legacy, version: 10, document: flipped }).document, flipped);
  for (const version of [1, 4, 8, 9]) {
    assert.throws(() => parseProject({ ...legacy, version, document: flipped }), /翻转.*10|10.*翻转/);
  }
  for (const flip of [null, [], {}, true, { horizontal: 1, vertical: false }, { horizontal: true },
    { horizontal: true, vertical: false, extra: 1 }]) {
    assert.throws(() => parseProject({ ...legacy, version: 10, document: { ...document, flip } }), /翻转/);
    assert.throws(() => Reflect.apply(editor.documentLayout, undefined, [{ ...document, flip }]), /翻转/);
  }
});

test('smart highlighter recognition keeps original-image coordinates and privacy masks instead of mirrored sampling', () => {
  const highlight = { id: 'highlight', type: 'highlight' as const, x: 6, y: 4, width: 4, height: 2, color: '#ffe066', stroke: 4, opacity: 0.35 };
  const flipped = { ...document, flip: { horizontal: true, vertical: true }, annotations: [...document.annotations, highlight] };
  const sample = highlightRecognitionDocument(flipped, highlight.id);
  assert.equal(sample.flip, undefined);
  assert.deepEqual(sample.annotations, document.annotations);
  assert.equal(sample.source, document.source);
  assert.deepEqual(flipped.flip, { horizontal: true, vertical: true });
});
