import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as tools from '../src/shared/annotations.ts';
import { parseProject } from '../src/shared/project.ts';
import type { Annotation } from '../src/shared/model.ts';

const base: Annotation = { id: 'r', type: 'rectangle', x: 40, y: 40, width: 80, height: 40, color: '#ed5b45', stroke: 4 };
const highlight: Annotation = { ...base, type: 'highlight', opacity: 0.35 };
const counter: Annotation = { ...base, type: 'counter', width: 40, height: 40, counter: 1 };

test('new property edits are validated and immutable while legacy opaque masks still reject ordinary styles', () => {
  const edited = tools.editAnnotation(highlight, { opacity: 0.5 });
  assert.equal(edited.opacity, 0.5); assert.equal(highlight.opacity, 0.35);
  assert.equal(tools.editAnnotation(edited, { opacity: 0.5 }), edited);
  assert.equal(tools.editAnnotation(counter, { counter: 17 }).counter, 17);
  const mask: Annotation = { ...base, type: 'redact' };
  assert.equal(tools.editAnnotation(mask, { redaction: 'opaque' }), mask);
  const defaultHighlight = { ...highlight, opacity: undefined };
  assert.equal(tools.editAnnotation(defaultHighlight, { opacity: 0.35 }), defaultHighlight);
  const blurred = tools.editAnnotation(mask, { redaction: 'blur', strength: 12 });
  assert.equal(blurred.redaction, 'blur'); assert.equal(blurred.strength, 12);
  assert.equal(tools.editAnnotation(blurred, { redaction: 'pixelate' }).redaction, 'pixelate');
  assert.throws(() => tools.editAnnotation(mask, { color: '#ffffff' }), /打码/);
  for (const opacity of [0, 1, NaN]) assert.throws(() => tools.editAnnotation(highlight, { opacity }), /透明/);
  for (const value of [0, 1000, 1.2, NaN]) assert.throws(() => tools.editAnnotation(counter, { counter: value }), /计数/);
  for (const strength of [0, 65, 1.5, NaN]) assert.throws(() => tools.editAnnotation(mask, { redaction: 'blur', strength }), /强度/);
  assert.throws(() => tools.editAnnotation(base, { opacity: 0.5 }), /荧光/);
  assert.throws(() => tools.editAnnotation(base, { redaction: 'blur' }), /打码/);
  assert.throws(() => tools.editAnnotation(highlight, { counter: 2 }), /计数/);
});

test('counter placement uses next surviving maximum, clamps its circle, and has bounded explicit errors', () => {
  assert.equal(typeof tools.createCounter, 'function', 'click-to-place counter helper must exist');
  const a = tools.createCounter([counter, { ...counter, id: 'other', counter: 9 }], { x: 399, y: 299 }, 40, '#ffffff', 400, 300);
  assert.equal(a.counter, 10);
  assert.deepEqual({ x: a.x, y: a.y, width: a.width, height: a.height }, { x: 360, y: 260, width: 40, height: 40 });
  assert.equal(tools.createCounter([], { x: 0, y: 0 }, 40, '#171717', 400, 300).counter, 1);
  assert.throws(() => tools.createCounter([{ ...counter, counter: 999 }], { x: 10, y: 10 }, 40, '#171717', 400, 300), /999/);
  assert.throws(() => tools.createCounter([], { x: NaN, y: 10 }, 40, '#171717', 400, 300), /计数/);
  assert.throws(() => tools.createCounter([], { x: 10, y: 10 }, 40, '#171717', 20, 20), /计数/);
});

test('filled highlight and counter hit tests follow painted interiors and circular boundaries, including rotation', () => {
  assert.equal(tools.hitTestAnnotations([highlight], { x: 80, y: 60 }, 0)?.id, 'r');
  assert.equal(tools.hitTestAnnotations([counter], { x: 60, y: 60 }, 0)?.id, 'r');
  assert.equal(tools.hitTestAnnotations([counter], { x: 40, y: 40 }, 0), undefined);
  const rotated = tools.rotateAnnotation(highlight, 90);
  assert.equal(tools.hitTestAnnotations([rotated], { x: 80, y: 80 }, 0)?.id, 'r');
});

test('opaque masks always paint and hit last even after later blur, pixelation and ordinary marks', () => {
  assert.equal(typeof tools.annotationPaintOrder, 'function', 'shared visual stacking must exist');
  const opaque: Annotation = { ...base, type: 'redact', id: 'opaque' };
  const blur: Annotation = { ...opaque, id: 'blur', redaction: 'blur', strength: 8 };
  const pixel: Annotation = { ...opaque, id: 'pixel', redaction: 'pixelate', strength: 12 };
  const layers = [opaque, blur, highlight, pixel, counter];
  assert.deepEqual(tools.annotationPaintOrder(layers), [highlight, counter, blur, pixel, opaque]);
  assert.equal(tools.hitTestAnnotations(layers, { x: 70, y: 60 }, 0)?.id, 'opaque');
  assert.equal(layers[0], opaque);
});

test('counter resize remains circular and readable while new properties survive rigid movement and rotation', () => {
  assert.throws(() => tools.resizeAnnotation(counter, { x: 40, y: 40, width: 60, height: 40 }, 400, 300), /计数/);
  assert.throws(() => tools.resizeAnnotation(counter, { x: 40, y: 40, width: 8, height: 8 }, 400, 300), /计数/);
  const grown = tools.resizeFromHandle(counter, 'se', { x: 100, y: 90 }, 400, 300);
  assert.equal(grown.width, 60); assert.equal(grown.height, 60);
  const moved = tools.translateAnnotation(tools.rotateAnnotation(highlight, 37), 10, 10, 400, 300);
  assert.equal(moved.opacity, 0.35); assert.equal(moved.rotation, 37);
});

test('project v4 preserves tool properties and rejects unsupported-version loss, invalid bounds and mismatched fields', () => {
  const project = { format: 'easyshot', version: 4, name: 'Tools', document: {
    source: 'data:image/png;base64,iVBORw0KGgoAAA==', width: 400, height: 300, crop: { x: 0, y: 0, width: 400, height: 300 },
    annotations: [highlight, { ...counter, id: 'c' }, { ...base, id: 'b', type: 'redact', redaction: 'blur', strength: 10, rotation: 37 }],
  } };
  assert.deepEqual(parseProject(project), project);
  for (const version of [1, 2, 3]) assert.throws(() => parseProject({ ...project, version }), /版本/);
  for (const a of [
    { ...highlight, opacity: 1 }, { ...highlight, opacity: NaN }, { ...highlight, x: 390 },
    { ...counter, counter: 0 }, { ...counter, counter: 1000 }, { ...counter, height: 30 },
    { ...base, opacity: 0.4 }, { ...base, redaction: 'blur' }, { ...base, counter: 2 },
    { ...base, type: 'redact', redaction: 'unknown' }, { ...base, type: 'redact', strength: 100 },
  ]) assert.throws(() => parseProject({ ...project, document: { ...project.document, annotations: [a] } }), /项目|计数|荧光|打码/);
});
