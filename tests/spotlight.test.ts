import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as annotations from '../src/shared/annotations.ts';
import * as projects from '../src/shared/project.ts';
import { transformAnnotationGroup } from '../src/shared/annotation-group.ts';
import { commit, createTimeline, undo, redo, cropDocument } from '../src/shared/editor.ts';
import { writeProject, readProject } from '../electron/projects.ts';
import type { Annotation, EditorDocument } from '../src/shared/model.ts';

const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const spotlight: Annotation = { id: 'spot', type: 'spotlight', x: 40, y: 30, width: 80, height: 40, color: '#000000', stroke: 4 };
const document: EditorDocument = { source, width: 400, height: 300, crop: { x: 0, y: 0, width: 400, height: 300 }, annotations: [spotlight] };
const project = { format: 'easyshot', version: 8, name: 'Spotlight', document };

test('spotlight selects the whole bright region but not the dimmed exterior', () => {
  assert.equal(annotations.hitTestAnnotations([spotlight], { x: 80, y: 50 }, 0)?.id, 'spot');
  assert.equal(annotations.hitTestAnnotations([spotlight], { x: 10, y: 10 }, 0), undefined);
  const rotated = annotations.rotateAnnotation(spotlight, 90);
  assert.equal(annotations.hitTestAnnotations([rotated], { x: 80, y: 15 }, 0)?.id, 'spot');
  assert.equal(annotations.hitTestAnnotations([rotated], { x: 45, y: 50 }, 0), undefined);
});

test('spotlights form a fixed effect group below all redactions and above ordinary marks', () => {
  const ordinary = { ...spotlight, id: 'ordinary', type: 'rectangle' as const };
  const mask = { ...spotlight, id: 'private', type: 'redact' as const };
  const lossy = { ...mask, id: 'lossy', redaction: 'blur' as const };
  assert.deepEqual(annotations.annotationPaintOrder([mask, spotlight, ordinary, lossy]).map(a => a.id), ['ordinary', 'spot', 'lossy', 'private']);
  assert.throws(() => annotations.reorderAnnotation([ordinary, spotlight], spotlight.id, 'back'), /聚光|固定/);
  assert.deepEqual(annotations.reorderAnnotation([ordinary, spotlight, { ...ordinary, id: 'second' }, mask], ordinary.id, 'front').map(a => a.id), ['second', 'spot', 'ordinary', 'private']);
});

test('shared dimming opacity is finite, bounded, immutable and one undo step for all regions', () => {
  assert.equal(typeof annotations.setSpotlightOpacity, 'function', 'shared spotlight opacity is not implemented');
  const original = { ...document, annotations: [spotlight, { ...spotlight, id: 'other', x: 160 }] };
  assert.equal(annotations.setSpotlightOpacity(original, 0.6), original);
  for (const value of [NaN, Infinity, 0, 0.049, 0.951, 1]) assert.throws(() => annotations.setSpotlightOpacity(original, value), /聚光|压暗/);
  const changed = annotations.setSpotlightOpacity(original, 0.75);
  assert.equal(changed.spotlightOpacity, 0.75);
  assert.equal(changed.annotations, original.annotations);
  const timeline = commit(createTimeline(original), changed);
  assert.equal(undo(timeline).present, original);
  assert.equal(redo(undo(timeline)).present, changed);
});

test('spotlight geometry reuses move, resize, rotation, group transforms and deletion without scaling an unused stroke', () => {
  const resized = annotations.resizeAnnotation(spotlight, { x: 50, y: 40, width: 100, height: 60 }, 400, 300);
  assert.equal(annotations.translateAnnotation(resized, 10, 20, 400, 300).y, 60);
  const tiny = { ...spotlight, id: 'tiny', x: 160, width: 10, height: 10, stroke: 1 };
  const transformed = transformAnnotationGroup([tiny, { ...tiny, id: 'other', x: 180 }], ['tiny', 'other'], { scale: 0.5, degrees: 0 }, 400, 300);
  assert.equal(transformed[0].width, 5);
  assert.equal(transformed[0].stroke, 1);
  assert.equal(annotations.deleteAnnotations([spotlight], [spotlight.id]).length, 0);
  assert.throws(() => annotations.editAnnotation(spotlight, { color: '#ffffff' }), /聚光/);
});

test('version 8 roundtrips spotlight union regions and shared opacity without accepting them in older versions', () => {
  const value = { ...project, document: { ...document, spotlightOpacity: 0.75, annotations: [spotlight, { ...spotlight, id: 'other', rotation: 37 }] } };
  assert.deepEqual(projects.parseProject(value), value);
  for (let version = 1; version <= 7; version++) {
    assert.throws(() => projects.parseProject({ ...value, version }), /版本/);
    assert.throws(() => projects.parseProject({ ...project, version, document: { ...document, annotations: [], spotlightOpacity: 0.6 } }), /版本/);
  }
  for (const spotlightOpacity of [NaN, null, '0.6', 0, 1, Infinity]) {
    assert.throws(() => projects.parseProject({ ...project, document: { ...document, spotlightOpacity } }), /数值|聚光/);
  }
  assert.throws(() => projects.parseProject({ ...project, document: { ...document, annotations: [{ ...spotlight, width: 0 }] } }), /聚光|尺寸/);
  assert.throws(() => projects.parseProject({ ...project, document: { ...document, annotations: [{ ...spotlight, opacity: 0.6 }] } }), /不透明度/);
  for (let version = 1; version <= 7; version++) {
    assert.deepEqual(projects.parseProject({ ...project, version, document: { ...document, annotations: [] } }).document, { ...document, annotations: [] });
  }
});

test('saving selects the minimum supported version, including opacity retained after deleting the final region', () => {
  assert.equal(typeof projects.projectVersion, 'function', 'save-version selection does not know spotlight metadata');
  assert.equal(projects.projectVersion(document), 8);
  assert.equal(projects.projectVersion({ ...document, annotations: [], spotlightOpacity: 0.6 }), 8);
  assert.equal(projects.projectVersion({ ...document, annotations: [] }), 1);
  assert.equal(projects.projectVersion({ ...document, annotations: [{ ...spotlight, type: 'highlight', opacity: 0.35 }] }), 4);
  assert.equal(projects.projectVersion({ ...document, annotations: [{ ...spotlight, type: 'rectangle', rotation: 90 }] }), 3);
});

test('spotlight opacity and geometry survive crop, atomic disk save, offline reopen and undo', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-spotlight-'));
  try {
    const cropped = cropDocument({ ...document, spotlightOpacity: 0.5 }, { x: 60, y: 20, width: 180, height: 160 });
    const path = join(root, 'spotlight.easyshot');
    await writeProject(path, { ...project, document: cropped });
    assert.deepEqual((await readProject(path)).document, cropped);
    assert.equal(cropped.annotations, document.annotations);
    assert.deepEqual(undo(commit(createTimeline(document), cropped)).present, document);
  } finally { await rm(root, { recursive: true, force: true }); }
});
