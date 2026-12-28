import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as frames from '../src/shared/frame.ts';
import { documentLayout, documentLayoutPoint, documentPoint, flipDocument } from '../src/shared/editor.ts';
import { parseProject, projectVersion } from '../src/shared/project.ts';
import { defaultRecordingComposition, parseRecordingComposition } from '../src/shared/recording-composition.ts';
import { FramePresetStore } from '../electron/frame-presets.ts';
import type { EditorDocument } from '../src/shared/model.ts';

const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const layout = { aspect: '16:9', horizontal: 'center', vertical: 'center' } as const;
const frame = { ...frames.defaultFrame, padding: 7, layout };
const doc: EditorDocument = {
  source, width: 400, height: 300, crop: { x: 20, y: 30, width: 201, height: 100 }, annotations: [], frame,
};

test('image frame metadata is strict, portable and leaves legacy frames unchanged', () => {
  assert.deepEqual(frames.parseFrameStyle(frame), frame);
  assert.deepEqual(frames.parseFrameStyle(frames.defaultFrame), frames.defaultFrame);
  for (const invalid of [null, [], {}, { ...layout, aspect: '2:1' }, { ...layout, horizontal: 'middle' },
    { ...layout, vertical: 'middle' }, { ...layout, offset: 1 }]) {
    assert.throws(() => frames.parseFrameStyle({ ...frame, layout: invalid }), /图片|比例|对齐/);
  }
});

test('all image aspects expand only and nine anchors distribute integer surplus after minimum padding', () => {
  assert.equal(typeof frames.imageFrameLayout, 'function', 'shared image composition geometry must exist');
  const before = structuredClone(doc);
  for (const [aspect, width, height] of [
    ['native', 215, 114], ['1:1', 215, 215], ['4:3', 216, 162],
    ['3:4', 216, 288], ['16:9', 224, 126], ['9:16', 216, 384],
  ] as const) {
    for (const horizontal of ['left', 'center', 'right'] as const) {
      for (const vertical of ['top', 'center', 'bottom'] as const) {
        const f = { ...frame, layout: { aspect, horizontal, vertical } };
        const extraX = width - 215, extraY = height - 114;
        const expected = {
          width, height,
          insetX: 7 + (horizontal === 'left' ? 0 : horizontal === 'right' ? extraX : Math.floor(extraX / 2)),
          insetY: 7 + (vertical === 'top' ? 0 : vertical === 'bottom' ? extraY : Math.floor(extraY / 2)),
          radius: 0,
        };
        assert.deepEqual(frames.imageFrameLayout(doc.crop, f), expected);
        assert.deepEqual(documentLayout({ ...doc, frame: f }), expected);
        assert.ok(expected.insetX >= 7 && width - expected.insetX - doc.crop.width >= 7);
        assert.ok(expected.insetY >= 7 && height - expected.insetY - doc.crop.height >= 7);
        if (aspect !== 'native') {
          const [a, b] = aspect.split(':').map(Number);
          assert.equal(width * b, height * a);
        }
      }
    }
  }
  assert.deepEqual(doc, before);
});

test('asymmetric content maps background, unclamped layout and flipped Retina pointers in source coordinates', () => {
  const framed = { ...doc, frame: { ...frame, layout: { ...layout, horizontal: 'right', vertical: 'bottom' } as const } };
  const bounds = { left: 10, top: 20, width: 112, height: 63 };
  // Output 224x126, content starts at (16,19), and remains exactly 201x100.
  assert.deepEqual(documentLayout(framed), { width: 224, height: 126, insetX: 16, insetY: 19, radius: 0 });
  for (const horizontal of [false, true]) for (const vertical of [false, true]) {
    const d = { ...framed, flip: { horizontal, vertical } };
    const screen = (x: number, y: number) => ({
      x: bounds.left + (horizontal ? 224 - x : x) / 2,
      y: bounds.top + (vertical ? 126 - y : y) / 2,
    });
    assert.deepEqual(documentPoint(screen(116, 69), bounds, d), { x: 120, y: 80 });
    assert.equal(documentPoint(screen(15, 18), bounds, d), null);
    assert.deepEqual(documentPoint(screen(15, 18), bounds, d, true), { x: 20, y: 30 });
    assert.deepEqual(documentLayoutPoint(screen(0, 0), bounds, d), { x: 4, y: 11 });
  }
  assert.deepEqual(flipDocument(flipDocument(framed, 'horizontal'), 'horizontal'), framed);
});

test('expanded output enforces exact edge and pixel limits without silently shrinking content', () => {
  assert.equal(typeof frames.imageFrameLayout, 'function');
  const square = { ...frames.defaultFrame, layout: { ...layout, aspect: '1:1' } as const };
  const wide = { ...frames.defaultFrame, layout };
  assert.deepEqual(frames.imageFrameLayout({ width: 30000, height: 1 }, frames.defaultFrame),
    { width: 30000, height: 1, insetX: 0, insetY: 0, radius: 0 });
  assert.equal(frames.imageFrameLayout({ width: 10000, height: 8000 }, frames.defaultFrame).width, 10000);
  assert.equal(frames.imageFrameLayout({ width: 8944, height: 1 }, square).height, 8944);
  assert.throws(() => frames.imageFrameLayout({ width: 8945, height: 1 }, square), /像素/);
  for (const crop of [{ width: 30001, height: 1 }, { width: 10000, height: 8001 }, { width: 0, height: 1 },
    { width: 1.1, height: 1 }, { width: NaN, height: 1 }]) {
    assert.throws(() => frames.imageFrameLayout(crop, frames.defaultFrame), /像素|尺寸/);
  }
  assert.throws(() => frames.imageFrameLayout({ width: 30000, height: 1 }, wide), /像素/);
  const narrow = { ...frames.defaultFrame, layout: { ...layout, aspect: '9:16' } as const };
  assert.throws(() => frames.imageFrameLayout({ width: 1, height: 30000 }, narrow), /像素/);
});

test('auto balance respects expanded output limits and preserves ratio, anchor and source', () => {
  const square = { ...frame, layout: { ...layout, aspect: '1:1', horizontal: 'right', vertical: 'top' } as const };
  const before = structuredClone(square);
  const balanced = frames.autoBalanceFrame({ width: 8900, height: 100 }, square);
  assert.equal(balanced.padding, 22);
  assert.equal(balanced.shadow, 'none');
  assert.deepEqual(balanced.layout, square.layout);
  assert.equal(frames.imageFrameLayout({ width: 8900, height: 100 }, balanced).width, 8944);
  assert.deepEqual(square, before);
  assert.throws(() => frames.autoBalanceFrame({ width: 9000, height: 100 }, square), /像素|尺寸/);
});

test('image layout uses v15 and every older project explicitly rejects it while old versions stay unchanged', () => {
  const project = { format: 'easyshot', version: 15, name: 'Image layout', document: doc };
  assert.equal(projectVersion(doc), 15);
  assert.deepEqual(parseProject(project), project);
  for (let version = 1; version < 15; version++) {
    assert.throws(() => parseProject({ ...project, version }), /版本 15/);
  }
  assert.equal(projectVersion({ ...doc, frame: frames.defaultFrame }), 1);
  assert.throws(() => parseProject({ ...project, version: 19 }), /版本/);
  for (const invalid of [{ ...layout, aspect: 'arbitrary' }, { ...layout, vertical: null }]) {
    assert.throws(() => parseProject({ ...project, document: { ...doc, frame: { ...frame, layout: invalid } } }), /图片|比例|对齐/);
  }
});

test('saved layout presets reopen exactly in v2 and invalid legacy metadata is never silently discarded', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-image-layout-'));
  try {
    const store = new FramePresetStore(root);
    await store.save('Legacy', frames.defaultFrame);
    const path = join(root, 'frame-presets.json');
    assert.equal(JSON.parse(await readFile(path, 'utf8')).version, 1);
    await store.save('Aligned', frame);
    const saved = await new FramePresetStore(root).list();
    assert.deepEqual(saved[1].frame, frame);
    const persisted = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(persisted.version, 2);
    await writeFile(path, JSON.stringify({ ...persisted, version: 1 }));
    await assert.rejects(new FramePresetStore(root).list(), /预设.*版本 2/);
    await writeFile(path, JSON.stringify(persisted));
    await store.remove(saved[1].id);
    assert.equal(JSON.parse(await readFile(path, 'utf8')).version, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('video composition rejects image-only layout metadata instead of accepting settings it cannot render', () => {
  const composition = defaultRecordingComposition({ width: 400, height: 300 });
  assert.throws(() => parseRecordingComposition({ ...composition, frame }, 1000, []), /无效字段|图片/);
  assert.deepEqual(parseRecordingComposition(composition, 1000, []), composition);
});
