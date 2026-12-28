import assert from 'node:assert/strict';
import test from 'node:test';
import { applyEditorOperations } from '../electron/ai-editor.ts';
import { parseProject, projectVersion } from '../src/shared/project.ts';
import type { Annotation, EditorDocument } from '../src/shared/model.ts';

const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
function document(): EditorDocument {
  return { source, width: 100, height: 80, crop: { x: 0, y: 0, width: 100, height: 80 }, annotations: [] };
}
function annotation(id: string): Annotation {
  return { id, type: 'rectangle', x: 10, y: 10, width: 20, height: 15, color: '#ff0000', stroke: 4 };
}

test('editor operations add update remove and clear annotations', () => {
  let current = document();
  current = applyEditorOperations(current, [{ type: 'annotation.add', annotation: annotation('one') }]);
  assert.equal(current.annotations[0].id, 'one');
  current = applyEditorOperations(current, [{ type: 'annotation.add', annotation: annotation('two') }]);
  current = applyEditorOperations(current, [{ type: 'annotation.update', id: 'one', patch: { color: '#00ff00', x: 20 } }]);
  assert.equal(current.annotations[0].color, '#00ff00');
  assert.equal(current.annotations[0].x, 20);
  current = applyEditorOperations(current, [{ type: 'annotation.remove', id: 'two' }]);
  assert.deepEqual(current.annotations.map(item => item.id), ['one']);
  current = applyEditorOperations(current, [{ type: 'annotation.clear' }]);
  assert.deepEqual(current.annotations, []);
});

test('editor operations reject duplicate IDs and unknown annotation updates', () => {
  const current = applyEditorOperations(document(), [{ type: 'annotation.add', annotation: annotation('one') }]);
  assert.throws(() => applyEditorOperations(current, [{ type: 'annotation.add', annotation: annotation('one') }]), /duplicate|重复/i);
  assert.throws(() => applyEditorOperations(current, [{ type: 'annotation.update', id: 'missing', patch: { x: 1 } }]), /not found|不存在/i);
  assert.throws(() => applyEditorOperations(current, [{ type: 'annotation.update', id: 'one', patch: { id: 'changed' } }]), /immutable|id/i);
});

test('editor operations update crop frame flip mockup and spotlight', () => {
  const current = applyEditorOperations(document(), [
    { type: 'crop.set', rect: { x: 5, y: 5, width: 80, height: 60 } },
    { type: 'frame.set', frame: { background: 'solid', color: '#ffffff', colorEnd: '#000000', padding: 12, radius: 8, shadow: 'soft' } },
    { type: 'flip.set', flip: { horizontal: true, vertical: false } },
    { type: 'mockup.set', mockup: { presetId: 'flat', rotationX: 0, rotationY: 0, rotationZ: 5, perspective: 0.8 } },
    { type: 'spotlight.set', opacity: 0.4 },
  ]);
  assert.deepEqual(current.crop, { x: 5, y: 5, width: 80, height: 60 });
  assert.equal(current.frame?.padding, 12);
  assert.equal(current.flip?.horizontal, true);
  assert.equal(current.mockup?.rotationZ, 5);
  assert.equal(current.spotlightOpacity, 0.4);
  const project = parseProject({ format: 'easyshot', version: projectVersion(current), name: 'Edited', document: current });
  assert.equal(project.document.frame?.radius, 8);
});

test('editor operations are validated by the project parser and never mutate input', () => {
  const original = document();
  const snapshot = structuredClone(original);
  assert.throws(() => applyEditorOperations(original, [{ type: 'crop.set', rect: { x: 90, y: 0, width: 20, height: 20 } }]), /crop|裁剪|范围/i);
  assert.deepEqual(original, snapshot);
  assert.throws(() => applyEditorOperations(original, [{ type: 'unknown' } as any]), /unknown|operation/i);
});
