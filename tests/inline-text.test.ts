import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as annotations from '../src/shared/annotations.ts';
import { commit, createTimeline, undo } from '../src/shared/editor.ts';
import type { Annotation, EditorDocument } from '../src/shared/model.ts';

const mark: Annotation = { id: 'text', type: 'text', x: 20, y: 30, width: 0, height: 0, color: '#ed5b45', stroke: 4, text: 'Old', rotation: 30, imageId: 'image' };
const document: EditorDocument = { source: 'source', width: 400, height: 300, crop: { x: 0, y: 0, width: 400, height: 300 }, annotations: [mark] };

test('inline text adds a fully editable mark without mutating the original document', () => {
  assert.equal(typeof annotations.applyTextEdit, 'function', 'inline text commit is missing');
  const candidate = { ...mark, id: 'new', text: '' };
  const next = annotations.applyTextEdit(document, candidate, '中文\nSecond line', false);
  assert.deepEqual(next.annotations, [mark, { ...candidate, text: '中文\nSecond line' }]);
  assert.equal(document.annotations.length, 1);
});

test('inline existing text preserves position, styling, rotation and image membership and commits one undo', () => {
  assert.equal(typeof annotations.applyTextEdit, 'function', 'inline text commit is missing');
  const next = annotations.applyTextEdit(document, mark, 'New\n文字', true);
  assert.deepEqual(next.annotations[0], { ...mark, text: 'New\n文字' });
  assert.strictEqual(undo(commit(createTimeline(document), next)).present, document);
  assert.strictEqual(annotations.applyTextEdit(document, mark, 'Old', true), document);
});

test('empty new drafts do not create marks; clearing existing text deletes it undoably', () => {
  assert.equal(typeof annotations.applyTextEdit, 'function', 'inline text commit is missing');
  assert.strictEqual(annotations.applyTextEdit(document, { ...mark, id: 'new' }, ' \n', false), document);
  const next = annotations.applyTextEdit(document, mark, '', true);
  assert.deepEqual(next.annotations, []);
  assert.strictEqual(undo(commit(createTimeline(document), next)).present, document);
});

test('text limits, duplicate IDs, stale edits and non-text candidates report explicit errors', () => {
  assert.equal(typeof annotations.applyTextEdit, 'function', 'inline text commit is missing');
  assert.throws(() => annotations.applyTextEdit(document, mark, 'a'.repeat(301), true), /300/);
  assert.throws(() => annotations.applyTextEdit(document, mark, 'New', false), /重复|存在/);
  assert.throws(() => annotations.applyTextEdit(document, { ...mark, id: 'missing' }, 'New', true), /不存在|未找到/);
  assert.throws(() => annotations.applyTextEdit(document, { ...mark, type: 'rectangle' }, 'New', true), /文字/);
  const full = { ...document, annotations: Array.from({ length: 2000 }, (_, i) => ({ ...mark, id: String(i) })) };
  assert.throws(() => annotations.applyTextEdit(full, { ...mark, id: 'new' }, 'New', false), /2000/);
});
