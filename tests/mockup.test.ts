import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultMockup, mockupForPreset, mockupPresets, parseMockupStyle } from '../src/shared/mockup.ts';
import { parseProject, projectVersion } from '../src/shared/project.ts';
import type { EditorDocument } from '../src/shared/model.ts';

const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const document: EditorDocument = {
  source, width: 1, height: 1, crop: { x: 0, y: 0, width: 1, height: 1 }, annotations: [],
};

test('mockup presets preserve rotation order values and strict ranges', () => {
  assert.deepEqual(mockupPresets.map(preset => preset.name), [
    'Flat', 'Left Tilt', 'Right Tilt', 'Top View',
    'Isometric Left', 'Isometric Right', 'Hero Shot', 'Dramatic',
  ]);
  assert.deepEqual(mockupForPreset(mockupPresets[6]), {
    presetId: 'hero-shot', rotationX: 8, rotationY: -25, rotationZ: 2, perspective: 0.25,
  });
  assert.deepEqual(parseMockupStyle(defaultMockup), defaultMockup);
  for (const invalid of [
    null,
    [],
    { ...defaultMockup, extra: true },
    { ...defaultMockup, rotationX: 46 },
    { ...defaultMockup, perspective: 0 },
    { ...defaultMockup, presetId: '../bad' },
  ]) assert.throws(() => parseMockupStyle(invalid), /样机/);
});

test('mockup settings roundtrip as version 17 projects and cannot appear in version 16', () => {
  const withMockup = { ...document, mockup: mockupForPreset(mockupPresets[1]) };
  assert.equal(projectVersion(withMockup), 17);
  const project = { format: 'easyshot', version: 17, name: 'Tilted', document: withMockup } as const;
  assert.deepEqual(parseProject(project), project);
  assert.throws(() => parseProject({ ...project, version: 16 }), /版本 17/);
});
