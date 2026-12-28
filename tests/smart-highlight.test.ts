import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createTimeline, commit, undo, redo } from '../src/shared/editor.ts';
import { parseProject, projectVersion } from '../src/shared/project.ts';
import type { Annotation, EditorDocument } from '../src/shared/model.ts';

async function feature() {
  assert.ok(existsSync(new URL('../src/shared/smart-highlight.ts', import.meta.url)), 'Smart highlight height matching is implemented');
  return import('../src/shared/smart-highlight.ts');
}
const mark: Annotation = { id: 'highlight', type: 'highlight', x: 80, y: 100, width: 160, height: 10, color: '#ffe066', stroke: 4, opacity: 0.35, imageId: 'image' };
const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const document = (): EditorDocument => ({
  source, width: 400, height: 300, crop: { x: 20, y: 30, width: 350, height: 240 },
  imageStack: [{ id: 'image', name: 'First', width: 400, height: 150 }, { id: 'second', name: 'Second', width: 400, height: 150 }],
  annotations: [mark, { ...mark, id: 'private', type: 'redact', x: 180, y: 90, width: 40, height: 30, opacity: undefined }],
  frame: { background: 'solid', color: '#ffffff', colorEnd: '#ffffff', padding: 24, radius: 12, shadow: 'soft' },
});

test('recognition uses bounded integer context in source pixels, removes only target highlight and preserves privacy layers', async () => {
  const { highlightRecognitionDocument } = await feature();
  const current = document(), sample = highlightRecognitionDocument(current, mark.id);
  assert.deepEqual(sample.crop, { x: 48, y: 68, width: 224, height: 74 });
  assert.equal(sample.frame, undefined);
  assert.deepEqual(sample.annotations, [current.annotations[1]]);
  assert.equal(sample.annotations[0], current.annotations[1]);
  assert.equal(current.annotations.length, 2);
  assert.equal(current.frame?.padding, 24);
});

test('single confident line fits exact padded height, preserves x/width/style/ownership and is one undoable edit', async () => {
  const { highlightRecognitionDocument, matchHighlightHeight } = await feature();
  const current = document(), sample = highlightRecognitionDocument(current, mark.id);
  const next = matchHighlightHeight(current, mark.id, sample.crop, [{ x: 10, y: 22, width: 200, height: 24, confidence: 92, angle: 0 }]);
  assert.deepEqual(next, { ...mark, y: 88, height: 28 });
  const changed = { ...current, annotations: [next, current.annotations[1]] };
  const timeline = commit(createTimeline(current), changed);
  assert.equal(undo(timeline).present, current);
  assert.equal(redo(undo(timeline)).present, changed);
  assert.equal(projectVersion(changed), projectVersion(current));
  assert.equal(parseProject({ format: 'easyshot', version: projectVersion(changed), name: 'Fit', document: changed }).document.annotations[0].height, 28);
  const repeated = matchHighlightHeight(changed, mark.id, sample.crop, [{ x: 10, y: 22, width: 200, height: 24, confidence: 92, angle: 0 }]);
  assert.equal(repeated, next, 'No-op fit preserves object identity');
});

test('no text, weak confidence, multi-line overlap, sloped text and clipped text fail without changing the document', async () => {
  const { highlightRecognitionDocument, matchHighlightHeight } = await feature();
  const current = document(), before = structuredClone(current), sample = highlightRecognitionDocument(current, mark.id);
  const line = { x: 10, y: 22, width: 200, height: 24, confidence: 60, angle: 0 };
  assert.equal(matchHighlightHeight(current, mark.id, sample.crop, [line]).height, 28, 'Exact confidence threshold is accepted');
  assert.equal(matchHighlightHeight(current, mark.id, sample.crop, [{ ...line, angle: 5 }]).height, 28, 'Exact slope threshold is accepted');
  for (const [lines, message] of [
    [[], /未识别|没有/],
    [[{ ...line, x: 215, width: 5 }], /重叠|没有/],
    [[{ ...line, confidence: 59.99 }], /置信度/],
    [[line, { ...line, y: 35, height: 12 }], /多行|不确定/],
    [[{ ...line, angle: 5.01 }], /倾斜|水平/],
    [[{ ...line, y: 0, height: 40 }], /边界/],
  ] as const) assert.throws(() => matchHighlightHeight(current, mark.id, sample.crop, [...lines]), message);
  assert.deepEqual(current, before);
});

test('invalid or missing OCR layout is explicit; non-target lines are ignored but malformed boxes never produce geometry', async () => {
  const { highlightRecognitionDocument, matchHighlightHeight } = await feature();
  const current = document(), sample = highlightRecognitionDocument(current, mark.id);
  const valid = { x: 10, y: 22, width: 200, height: 24, confidence: 90, angle: 0 };
  for (const bad of [undefined, null, {}, [{ ...valid, height: NaN }], [{ ...valid, width: -1 }], [{ ...valid, confidence: 101 }], [{ ...valid, angle: Infinity }], [{ ...valid, x: 223 }]]) {
    assert.throws(() => matchHighlightHeight(current, mark.id, sample.crop, bad), /文字|识别/);
  }
  assert.equal(matchHighlightHeight(current, mark.id, sample.crop, [valid, { ...valid, y: 5, height: 10 }]).height, 28);
});

test('unsupported targets, rotated/partially cropped highlights and excessive sampling areas fail explicitly', async () => {
  const { highlightRecognitionDocument } = await feature();
  assert.throws(() => highlightRecognitionDocument(document(), 'missing'), /荧光/);
  assert.throws(() => highlightRecognitionDocument(document(), 'private'), /荧光/);
  assert.throws(() => highlightRecognitionDocument({ ...document(), annotations: [{ ...mark, rotation: 20 }] }, mark.id), /旋转/);
  assert.throws(() => highlightRecognitionDocument({ ...document(), annotations: [{ ...mark, x: 0 }] }, mark.id), /裁剪/);
  const huge = { ...document(), width: 30000, height: 1000, crop: { x: 0, y: 0, width: 30000, height: 1000 },
    annotations: [{ ...mark, x: 0, y: 300, width: 30000, height: 200 }] };
  assert.throws(() => highlightRecognitionDocument(huge, mark.id), /400 万|范围过大/);
  const exact = { ...huge, width: 25000, crop: { ...huge.crop, width: 25000 }, annotations: [{ ...mark, x: 0, y: 300, width: 25000, height: 32 }] };
  const sample = highlightRecognitionDocument(exact, mark.id);
  assert.equal(sample.crop.width * sample.crop.height, 4_000_000);
  assert.throws(() => highlightRecognitionDocument({ ...exact, width: 25001, crop: { ...exact.crop, width: 25001 },
    annotations: [{ ...exact.annotations[0], width: 25001 }] }, mark.id), /400 万/);
});

test('OCR layout extraction flattens real engine blocks, keeps confidence/baseline direction and rejects absent or malformed layout', async () => {
  const { ocrTextLines } = await feature();
  const line = { bbox: { x0: 10, y0: 20, x1: 130, y1: 44 }, confidence: 87,
    baseline: { x0: 10, y0: 40, x1: 130, y1: 40 } };
  assert.deepEqual(ocrTextLines([{ paragraphs: [{ lines: [line] }] }]), [
    { x: 10, y: 20, width: 120, height: 24, confidence: 87, angle: 0 },
  ]);
  assert.deepEqual(ocrTextLines([]), []);
  for (const bad of [null, {}, [{ paragraphs: null }], [{ paragraphs: [{ lines: [{ ...line, bbox: {} }] }] }]]) {
    assert.throws(() => ocrTextLines(bad), /识别|文字/);
  }
});
