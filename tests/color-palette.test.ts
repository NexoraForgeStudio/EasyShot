import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, readdir, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

async function storeModule() {
  assert.ok(existsSync(new URL('../electron/color-palette.ts', import.meta.url)), 'Persistent color palette is implemented');
  return import('../electron/color-palette.ts');
}
async function pickerModule() {
  assert.ok(existsSync(new URL('../src/shared/colors.ts', import.meta.url)), 'Screen color picker is implemented');
  return import('../src/shared/colors.ts');
}

test('favorites normalize case, deduplicate, serialize mutations and survive restart without leaking arrays', async () => {
  const { ColorPaletteStore } = await storeModule();
  const root = await mkdtemp(join(tmpdir(), 'easyshot-colors-'));
  try {
    const store = new ColorPaletteStore(root);
    assert.deepEqual(await store.list(), []);
    await Promise.all([store.save('#AaBBcc'), store.save('#112233'), store.save('#aabbcc')]);
    const saved = await store.list();
    assert.deepEqual(saved, ['#aabbcc', '#112233']);
    saved.push('#ffffff');
    assert.deepEqual(await new ColorPaletteStore(root).list(), ['#aabbcc', '#112233']);
    assert.deepEqual(await store.remove('#AABBCC'), ['#112233']);
    assert.deepEqual(await new ColorPaletteStore(root).list(), ['#112233']);
    await assert.rejects(store.remove('#aabbcc'), /不存在/);
    for (const value of ['red', '#fff', '#11223344', ' #112233', null, 12]) {
      await assert.rejects(store.save(value), /颜色/);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('palette accepts exactly 24 colors and duplicate at capacity; overflow preserves disk', async () => {
  const { ColorPaletteStore } = await storeModule();
  const root = await mkdtemp(join(tmpdir(), 'easyshot-colors-limit-'));
  try {
    const store = new ColorPaletteStore(root);
    for (let i = 0; i < 24; i++) await store.save(`#${i.toString(16).padStart(6, '0')}`);
    const path = join(root, 'color-palette.json'), before = await readFile(path);
    assert.equal((await store.save('#000000')).length, 24);
    await assert.rejects(store.save('#ffffff'), /24/);
    assert.deepEqual(await readFile(path), before);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('failed atomic palette write retains memory, cleans temporary files and allows retry', async () => {
  const { ColorPaletteStore } = await storeModule();
  const root = await mkdtemp(join(tmpdir(), 'easyshot-colors-atomic-'));
  try {
    const store = new ColorPaletteStore(root);
    await store.save('#123456');
    const path = join(root, 'color-palette.json'), before = await readFile(path);
    await rm(path); await mkdir(path);
    await assert.rejects(store.save('#abcdef'));
    assert.deepEqual(await store.list(), ['#123456']);
    assert.deepEqual(await readdir(root), ['color-palette.json']);
    await rm(path, { recursive: true }); await writeFile(path, before);
    assert.deepEqual(await store.save('#abcdef'), ['#123456', '#abcdef']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('corrupt, duplicate, oversized and unsupported palette files fail explicitly without reset', async () => {
  const { ColorPaletteStore } = await storeModule();
  const root = await mkdtemp(join(tmpdir(), 'easyshot-colors-corrupt-'));
  try {
    const path = join(root, 'color-palette.json');
    for (const bytes of ['{', '{"version":2,"colors":[]}', '{"version":1,"colors":["red"]}',
      '{"version":1,"colors":["#abcdef","#ABCDEF"]}', JSON.stringify({ version: 1, colors: Array(25).fill('#ffffff') }), ' '.repeat(4097)]) {
      await writeFile(path, bytes);
      const store = new ColorPaletteStore(root);
      await assert.rejects(store.list(), /色板|颜色/);
      await assert.rejects(store.save('#123456'), /色板|颜色/);
      assert.equal(await readFile(path, 'utf8'), bytes);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('screen picker invokes open synchronously with the abort signal and normalizes sRGB', async () => {
  const { pickScreenColor } = await pickerModule();
  const controller = new AbortController();
  let opened = false;
  class Picker {
    open(options: { signal: AbortSignal }) {
      opened = true;
      assert.equal(options.signal, controller.signal);
      return Promise.resolve({ sRGBHex: '#AABBCC' });
    }
  }
  const pending = pickScreenColor(Picker, controller.signal);
  assert.equal(opened, true, 'Must not lose user activation before opening');
  assert.equal(await pending, '#aabbcc');
});

test('screen picker cancellation is distinct from unsupported, permission and invalid-result errors', async () => {
  const { pickScreenColor } = await pickerModule();
  const controller = new AbortController();
  class Cancelled { async open() { throw new DOMException('Cancelled', 'AbortError'); } }
  assert.equal(await pickScreenColor(Cancelled, controller.signal), null);
  await assert.rejects(pickScreenColor(undefined, controller.signal), /不支持/);
  class Denied { async open() { throw new DOMException('Permission denied', 'NotAllowedError'); } }
  await assert.rejects(pickScreenColor(Denied, controller.signal), /Permission denied/);
  class Invalid { async open() { return { sRGBHex: '#fff' }; } }
  await assert.rejects(pickScreenColor(Invalid, controller.signal), /颜色/);
  class Late {
    async open() { controller.abort(); return { sRGBHex: '#abcdef' }; }
  }
  assert.equal(await pickScreenColor(Late, controller.signal), null);
});
