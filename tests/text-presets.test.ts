import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertPrivateMode } from './fixtures/file-privacy.ts';

const style = { color: '#3478d4', fontSize: 32 };
async function store(root: string) {
  assert.ok(existsSync(new URL('../electron/text-presets.ts', import.meta.url)), 'persistent text preset store must exist');
  const { TextPresetStore } = await import('../electron/text-presets.ts');
  return new TextPresetStore(root);
}

test('named text styles serialize concurrent writes, reopen exactly and return isolated copies', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-text-presets-'));
  try {
    const presets = await store(root);
    assert.deepEqual(await presets.list(), []);
    await Promise.all([presets.save(' Heading ', { color: '#ED5B45', fontSize: 48 }), presets.save('Caption', style)]);
    const entries = await presets.list();
    assert.equal(entries.length, 2);
    assert.deepEqual(entries.map(p => [p.name, p.style]), [['Heading', { color: '#ed5b45', fontSize: 48 }], ['Caption', style]]);
    assert.deepEqual(await (await store(root)).list(), entries);
    entries[0].style.fontSize = 200; entries[0].name = 'Mutated';
    assert.equal((await presets.list())[0].name, 'Heading');
    assert.equal((await presets.list())[0].style.fontSize, 48);
    assertPrivateMode((await stat(join(root, 'text-presets.json'))).mode, 0o600, 'a stored text preset file');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('style validation accepts existing text-size bounds but refuses text, geometry or unsupported properties', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-text-style-'));
  try {
    const presets = await store(root);
    for (const size of [16, 16.5, 320]) await presets.save(`Size ${size}`, { ...style, fontSize: size });
    for (const invalid of [undefined, null, [], {}, { ...style, color: 'red' }, { ...style, color: '#1234' },
      ...[0, 15.99, 320.01, NaN, Infinity, '32'].map(fontSize => ({ ...style, fontSize })),
      ...['text', 'x', 'rotation', 'fontFamily', 'background'].map(key => ({ ...style, [key]: 'private body must never persist' }))]) {
      await assert.rejects(presets.save('Invalid', invalid), /文字|颜色|字号|样式/);
    }
    assert.equal((await presets.list()).length, 3);
    assert.ok(!(await readFile(join(root, 'text-presets.json'), 'utf8')).includes('private body'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('count, names and removal follow bounded background-preset conventions without overwriting duplicates', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-text-limits-'));
  try {
    const presets = await store(root);
    for (const title of ['', ' ', 'a'.repeat(41), undefined, 1]) await assert.rejects(presets.save(title, style), /名称/);
    await presets.save('Keep', style);
    await assert.rejects(presets.save(' Keep ', { ...style, fontSize: 100 }), /名称/);
    for (let i = 1; i < 20; i++) await presets.save(i === 19 ? '界'.repeat(40) : `Preset ${i}`, style);
    assert.equal((await presets.list())[19].name.length, 40);
    const before = await readFile(join(root, 'text-presets.json'));
    await assert.rejects(presets.save('Overflow', style), /20/);
    await assert.rejects(presets.remove('../text-presets.json'), /不存在/);
    assert.ok((await readFile(join(root, 'text-presets.json'))).equals(before));
    const first = (await presets.list())[0];
    assert.equal((await presets.remove(first.id)).length, 19);
    assert.equal((await (await store(root)).list()).length, 19);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('atomic save and delete failure preserve the in-memory catalog and allow a later retry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-text-atomic-'));
  try {
    const presets = await store(root), [entry] = await presets.save('Keep', style);
    const path = join(root, 'text-presets.json'), before = await readFile(path);
    await rm(path); await mkdir(path);
    await assert.rejects(presets.save('Not committed', style));
    await assert.rejects(presets.remove(entry.id));
    assert.deepEqual((await presets.list()).map(p => p.name), ['Keep']);
    assert.deepEqual(await readdir(root), ['text-presets.json']);
    await rm(path, { recursive: true }); await writeFile(path, before);
    assert.equal((await presets.save('Retry', style)).length, 2);
    assert.equal((await presets.remove(entry.id)).length, 1);
    assert.deepEqual((await (await store(root)).list()).map(p => p.name), ['Retry']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('corrupt schemas, duplicate identities and unsupported stored properties fail without resetting disk', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-text-corrupt-'));
  try {
    const [entry] = await (await store(root)).save('Keep', style);
    const path = join(root, 'text-presets.json');
    const state = (presets: unknown[]) => JSON.stringify({ version: 1, presets });
    for (const bytes of ['{bad json', '{"version":9,"presets":[]}', state([entry, entry]),
      state([entry, { ...entry, id: '1'.repeat(36) }]), state([{ ...entry, id: 'bad' }]),
      state([{ ...entry, style: { ...style, text: 'secret' } }]), state([{ ...entry, name: '' }])]) {
      await writeFile(path, bytes);
      const corrupt = await store(root);
      await assert.rejects(corrupt.list(), /文字|预设|样式/);
      await assert.rejects(corrupt.save('No reset', style), /文字|预设|样式/);
      assert.equal(await readFile(path, 'utf8'), bytes);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the file reader accepts exactly 16 KiB and refuses overflow before parsing or rewriting it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-text-bytes-'));
  try {
    const [entry] = await (await store(root)).save('Keep', style);
    const path = join(root, 'text-presets.json'), exact = JSON.stringify({ version: 1, presets: [entry] }).padEnd(16 * 1024);
    await writeFile(path, exact);
    assert.deepEqual(await (await store(root)).list(), [entry]);
    await writeFile(path, `${exact} `);
    const oversized = await store(root);
    await assert.rejects(oversized.list(), /16 KB/);
    await assert.rejects(oversized.save('No reset', style), /16 KB/);
    assert.equal(await readFile(path, 'utf8'), `${exact} `);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('read errors other than a missing file remain visible and recover after repair', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-text-read-error-'));
  try {
    const path = join(root, 'text-presets.json'); await mkdir(path);
    const presets = await store(root);
    await assert.rejects(presets.list());
    await assert.rejects(presets.save('No silent reset', style));
    await rm(path, { recursive: true });
    assert.equal((await presets.save('Repaired', style)).length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
