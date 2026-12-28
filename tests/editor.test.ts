import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRect, toImagePoint, cropDocument, createTimeline, commit, undo, redo } from '../src/shared/editor.ts';
import type { EditorDocument } from '../src/shared/model.ts';

const doc: EditorDocument = {
  source: 'data:image/png;base64,fixture',
  width: 200, height: 100,
  crop: { x: 0, y: 0, width: 200, height: 100 },
  annotations: [],
};

test('normalizes reverse drags and clips selections to image boundaries', () => {
  assert.deepEqual(normalizeRect({ x: 190, y: 90 }, { x: -20, y: -30 }, 200, 100),
    { x: 0, y: 0, width: 190, height: 90 });
});

test('maps displayed coordinates to original Retina image pixels', () => {
  assert.deepEqual(toImagePoint({ x: 60, y: 45 }, { left: 10, top: 20, width: 100, height: 50 }, doc.crop),
    { x: 100, y: 50 });
});

test('crop uses image coordinates and keeps annotation coordinates stable', () => {
  const annotated = { ...doc, annotations: [{ id: 'a', type: 'rectangle' as const, x: 50, y: 30, width: 20, height: 20, color: '#ff0000', stroke: 4 }] };
  const result = cropDocument(annotated, { x: 40, y: 20, width: 100, height: 60 });
  assert.deepEqual(result.crop, { x: 40, y: 20, width: 100, height: 60 });
  assert.deepEqual(result.annotations, annotated.annotations);
  assert.equal(doc.crop.width, 200);
});

test('rejects empty crops rather than returning an invalid document', () => {
  assert.throws(() => cropDocument(doc, { x: 0, y: 0, width: 0, height: 10 }), /至少/);
});

test('crop is constrained to the currently visible region', () => {
  const cropped = cropDocument(doc, { x: 40, y: 20, width: 100, height: 60 });
  assert.deepEqual(cropDocument(cropped, { x: 0, y: 0, width: 200, height: 100 }).crop, cropped.crop);
});

test('undo and redo restore actual documents and new edits discard redo', () => {
  const changed = cropDocument(doc, { x: 10, y: 10, width: 80, height: 70 });
  const timeline = commit(createTimeline(doc), changed);
  assert.equal(undo(timeline).present, doc);
  assert.equal(redo(undo(timeline)).present, changed);
  const branch = commit(undo(timeline), { ...doc, width: 300 });
  assert.equal(branch.future.length, 0);
  assert.equal(redo(branch).present.width, 300);
});

test('undo history is bounded and an unchanged commit is ignored', () => {
  let timeline = createTimeline(doc);
  assert.equal(commit(timeline, doc), timeline);
  for (let i = 0; i < 120; i++) timeline = commit(timeline, { ...doc, width: i + 1 });
  assert.equal(timeline.past.length, 100);
});
