import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as styles from '../src/shared/text-style.ts';
import * as colors from '../src/shared/colors.ts';
import { annotationBounds, annotationFont, editAnnotation, applyTextEdit, resizeAnnotation, resizeFromHandle, hitTestAnnotations } from '../src/shared/annotations.ts';
import { transformAnnotationGroup } from '../src/shared/annotation-group.ts';
import { projectVersion, parseProject } from '../src/shared/project.ts';
import type { Annotation, EditorDocument } from '../src/shared/model.ts';

const a: Annotation = { id: 'text', type: 'text', x: 40, y: 40, width: 0, height: 0, stroke: 4, color: '#123456', text: 'AB\nC' };
const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const doc = (annotation: Annotation): EditorDocument => ({ source, width: 600, height: 600, crop: { x: 0, y: 0, width: 600, height: 600 }, annotations: [annotation] });
const measure = (line: string, size: number, visual?: string) => line.length * size * (visual === 'bold' ? 0.7 : 0.6);

test('seven exclusive visuals preserve the old font and keep named color/size presets strict', () => {
  assert.equal(typeof styles.parseTextVisual, 'function');
  assert.deepEqual(styles.textVisuals.map(item => item.value), ['plain', 'bold', 'italic', 'underline', 'outline', 'shadow', 'label']);
  assert.equal(annotationFont(20), '600 20px system-ui, sans-serif');
  assert.equal(annotationFont(20, 'bold'), '800 20px system-ui, sans-serif');
  assert.equal(annotationFont(20, 'italic'), 'italic 600 20px system-ui, sans-serif');
  assert.throws(() => styles.parseTextVisual('unknown'), /文字/);
  assert.throws(() => styles.parseTextStyle({ color: '#123456', fontSize: 20, textVisual: 'bold' }), /颜色和字号/);
});

test('contrast backgrounds choose black or white with at least WCAG 4.5:1 contrast for every grayscale value', () => {
  assert.equal(typeof colors.contrastColor, 'function');
  for (let gray = 0; gray <= 255; gray++) {
    const color = `#${gray.toString(16).padStart(2, '0').repeat(3)}`, background = colors.contrastColor(color);
    const channel = gray / 255, luminance = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    assert.ok(background === '#ffffff' || background === '#000000');
    assert.ok((background === '#ffffff' ? 1.05 / (luminance + 0.05) : (luminance + 0.05) / 0.05) >= 4.5);
  }
  assert.throws(() => colors.contrastColor('invalid'), /颜色/);
});

test('style edits are canonical, immutable and preserve body, position, color, size and rotation', () => {
  assert.equal(editAnnotation(a, { textVisual: 'plain' }), a);
  for (const visual of ['bold', 'italic', 'underline', 'outline', 'shadow', 'label'] as const) {
    const next = editAnnotation({ ...a, rotation: 17 }, { textVisual: visual });
    assert.equal(next.textVisual, visual);
    assert.deepEqual({ ...next, textVisual: undefined }, { ...a, rotation: 17, textVisual: undefined });
    assert.equal(editAnnotation(next, { textVisual: visual }), next);
    const original = editAnnotation(next, { textVisual: 'plain' });
    assert.equal(Object.hasOwn(original, 'textVisual'), false);
  }
  assert.throws(() => editAnnotation({ ...a, type: 'rectangle' }, { textVisual: 'bold' }), /文字/);
  assert.throws(() => Reflect.apply(editAnnotation, undefined, [a, { textVisual: 'unknown' }]), /文字/);
});

test('measured bounds include visual padding, lower decoration and shadow with multiline layout', () => {
  const expected = { plain: [24, 46], bold: [28, 46], italic: [34, 56], underline: [24, 50], outline: [28, 50], shadow: [26.4, 48.4], label: [34, 56] };
  for (const { value } of styles.textVisuals) {
    const styled = editAnnotation(a, { textVisual: value }), bounds = annotationBounds(styled, measure);
    assert.equal(bounds.x, 40); assert.equal(bounds.y, 40);
    assert.ok(Math.abs(bounds.width - expected[value][0]) < 1e-8);
    assert.ok(Math.abs(bounds.height - expected[value][1]) < 1e-8);
    assert.equal(hitTestAnnotations([styled], { x: bounds.x + bounds.width - 0.1, y: bounds.y + bounds.height - 0.1 }, 0, measure)?.id, a.id);
  }
});

test('visual dimensions scale with font size for numeric/corner resize and group transforms, retaining visual metadata', () => {
  for (const { value } of styles.textVisuals) {
    const styled = editAnnotation(a, { textVisual: value }), old = annotationBounds(styled, measure);
    const target = { x: 50, y: 60, width: old.width * 2, height: old.height * 2 };
    const next = resizeAnnotation(styled, target, 600, 600, measure);
    assert.equal(next.stroke, 8); assert.deepEqual(annotationBounds(next, measure), target);
    const handle = resizeFromHandle(styled, 'se', { x: old.x + old.width * 2, y: old.y + old.height * 2 }, 600, 600, false, measure);
    assert.equal(handle.stroke, 8);
    const group = transformAnnotationGroup([{ ...styled, x: 200, y: 200 }, { id: 'shape', type: 'rectangle', x: 350, y: 240, width: 30, height: 30, color: '#123456', stroke: 4 }],
      [styled.id, 'shape'], { scale: 2, degrees: 0 }, 600, 600, measure);
    assert.equal(group[0].textVisual, styled.textVisual);
    assert.equal(group[0].stroke, 8);
    const edited = applyTextEdit(doc(styled), styled, 'New\nBody', true);
    assert.equal(edited.annotations[0].textVisual, styled.textVisual);
  }
});

test('v12 roundtrips every visual and refuses new metadata in old versions or on non-text annotations', () => {
  for (const { value } of styles.textVisuals.filter(item => item.value !== 'plain')) {
    const document = doc(editAnnotation(a, { textVisual: value })), project = { format: 'easyshot', version: 12, name: 'Visual', document };
    assert.equal(projectVersion(document), 12);
    assert.deepEqual(parseProject(project), project);
    for (const version of [1, 9, 10, 11]) assert.throws(() => parseProject({ ...project, version }), /12/);
    assert.throws(() => parseProject({ ...project, document: doc({ ...document.annotations[0], type: 'rectangle' }) }), /文字/);
  }
  assert.equal(projectVersion(doc(a)), 1);
  assert.deepEqual(parseProject({ format: 'easyshot', version: 1, name: 'Legacy', document: doc(a) }).document, doc(a));
  assert.throws(() => parseProject({ format: 'easyshot', version: 12, name: 'Bad', document: doc({ ...a, textVisual: 'unknown' }) }), /文字/);
});
