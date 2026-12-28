import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FramePresetStore } from '../electron/frame-presets.ts';
import { defaultFrame, builtinFrames } from '../src/shared/frame.ts';

test('saved presets reopen exact frames, serialize concurrent writes and reject duplicates and missing IDs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-presets-'));
  try {
    const store = new FramePresetStore(root);
    assert.deepEqual(await store.list(), []);
    await Promise.all([store.save(' One ', builtinFrames[2].frame), store.save('Two', defaultFrame)]);
    const saved = await new FramePresetStore(root).list();
    assert.equal(saved.length, 2);
    assert.equal(saved[0].name, 'One');
    assert.deepEqual(saved[0].frame, builtinFrames[2].frame);
    await assert.rejects(store.save('One', defaultFrame), /名称|重名/);
    await assert.rejects(store.save(' ', defaultFrame), /名称/);
    await assert.rejects(store.remove('unknown'), /预设/);
    assert.equal((await store.remove(saved[0].id)).length, 1);
    assert.deepEqual((await new FramePresetStore(root).list()).map(p => p.name), ['Two']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('preset rename failure preserves old bytes and removes temporary file; queue recovers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-presets-atomic-'));
  try {
    const store = new FramePresetStore(root);
    await store.save('Keep', defaultFrame);
    const path = join(root, 'frame-presets.json'), before = await readFile(path);
    await rm(path); await mkdir(path);
    await assert.rejects(store.save('Do not commit', defaultFrame));
    assert.deepEqual(await readdir(root), ['frame-presets.json']);
    await rm(path, { recursive: true }); await writeFile(path, before);
    assert.deepEqual((await store.list()).map(p => p.name), ['Keep']);
    assert.equal((await store.save('Recovered', defaultFrame)).length, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('preset count and corrupt persisted schema are explicit and never silently reset', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-presets-limits-'));
  try {
    const store = new FramePresetStore(root);
    for (let i = 0; i < 20; i++) await store.save(`Preset ${i}`, defaultFrame);
    await assert.rejects(store.save('Overflow', defaultFrame), /20/);
    const path = join(root, 'frame-presets.json');
    for (const value of ['{bad JSON', '{"version":9,"presets":[]}', '{"version":1,"presets":[{"id":"x","name":"bad","frame":{}}]}']) {
      await writeFile(path, value);
      const corrupt = new FramePresetStore(root);
      await assert.rejects(corrupt.list(), /预设|背景/);
      await assert.rejects(corrupt.save('No reset', defaultFrame), /预设|背景/);
      assert.equal(await readFile(path, 'utf8'), value);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('preset aggregate size accepts exactly 32 MiB and rejects overflow without changing disk', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-presets-bytes-'));
  try {
    const store = new FramePresetStore(root), limit = 32 * 1024 * 1024;
    const header = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');
    const source = (size: number) => `data:image/png;base64,${Buffer.concat([header, Buffer.alloc(size - header.length)]).toString('base64')}`;
    const frame = { ...defaultFrame, background: 'image', image: { source: source(8 * 1024 * 1024), width: 1, height: 1 } };
    await store.save('A', frame); await store.save('B', frame);
    const entries = await store.list();
    let label = 'C';
    const overhead = () => Buffer.byteLength(JSON.stringify({ version: 1, presets: [...entries,
      { id: '0'.repeat(36), name: label, frame: { ...frame, image: { ...frame.image, source: '' } } }] }));
    while ((limit - overhead() - 22) % 4) label += 'C';
    const bytes = (limit - overhead() - 22) / 4 * 3;
    await store.save(label, { ...frame, image: { ...frame.image, source: source(bytes) } });
    const path = join(root, 'frame-presets.json'), exact = await readFile(path);
    assert.equal(exact.length, limit);
    await assert.rejects(store.save('Overflow', defaultFrame), /32 MB/);
    assert.ok((await readFile(path)).equals(exact));
    assert.equal((await store.list()).length, 3);
  } finally { await rm(root, { recursive: true, force: true }); }
});
