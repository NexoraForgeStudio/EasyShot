import test from 'node:test';
import assert from 'node:assert/strict';
import { editAnnotation } from '../src/shared/annotations.ts';
import { parseProject, projectVersion } from '../src/shared/project.ts';
import type { Annotation, ProjectFile } from '../src/shared/model.ts';

const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const rectangle: Annotation = {
  id: 'shape', type: 'rectangle', x: 4, y: 6, width: 80, height: 50,
  color: '#0a84ff', stroke: 4,
};

test('rectangle corners and line styles are validated editable annotation properties', () => {
  const rounded = editAnnotation(rectangle, { cornerRadius: 18, lineStyle: 'dashed' });
  assert.equal(rounded.cornerRadius, 18);
  assert.equal(rounded.lineStyle, 'dashed');
  assert.equal(editAnnotation(rounded, { cornerRadius: 0, lineStyle: 'solid' }).id, rectangle.id);
  assert.throws(() => editAnnotation(rectangle, { cornerRadius: 65 }), /圆角/);
  assert.throws(() => editAnnotation({ ...rectangle, type: 'text', text: 'x' }, { cornerRadius: 8 }), /圆角/);
  assert.throws(() => editAnnotation({ ...rectangle, type: 'text', text: 'x' }, { lineStyle: 'dotted' }), /线型/);
});

test('rounded and dashed annotations require and round-trip project version 16', () => {
  const annotation = editAnnotation(rectangle, { cornerRadius: 18, lineStyle: 'dotted' });
  const project: ProjectFile = {
    format: 'easyshot', version: 16, name: 'shape style',
    document: { source, width: 100, height: 120, crop: { x: 0, y: 0, width: 100, height: 120 }, annotations: [annotation] },
  };
  assert.equal(projectVersion(project.document), 16);
  assert.deepEqual(parseProject(project), project);
  assert.throws(() => parseProject({ ...project, version: 15 }), /版本 16/);
});
