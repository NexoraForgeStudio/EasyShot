import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { CaptureStore } from '../electron/storage.ts';
import { assertPrivateMode } from './fixtures/file-privacy.ts';

// Two guards lean on mechanisms that only exist on POSIX: withholding the owner's write bit, and a
// reparse point that leaves the store. NTFS has no permission bit to withhold — chmod there sets only
// the read-only flag — and a file symlink needs elevated privileges or Developer Mode, while a
// junction can point at a directory alone. The store code itself is shared, so the guard is proven
// where the mechanism exists rather than faked here.
const posixOnlyMechanism = process.platform === 'win32'
  ? 'needs a POSIX permission bit or an unprivileged file symlink, neither of which NTFS offers' : false;

const defaults = { capture: { delaySeconds: 0, aspect: 'free', snapWindows: false }, retention: { maxCount: 30, maxAgeDays: 0 } };
const day = 86400000;
async function shared() {
  const path = new URL('../src/shared/history.ts', import.meta.url);
  assert.ok(existsSync(path), 'capture/history preference validation is missing');
  return import(path.href);
}
async function fixture(run: (store: CaptureStore, root: string, clock: { now: number }) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-retention-'));
  const clock = { now: Date.parse('2026-10-16T00:00:00Z') };
  const store = new CaptureStore(root, () => clock.now);
  try { await run(store, root, clock); }
  finally { await chmod(root, 0o700); await rm(root, { recursive: true, force: true }); }
}
async function preferences(store: CaptureStore) {
  assert.equal(typeof store.preferences, 'function', 'persistent capture/history preferences are missing');
  return store.preferences();
}
async function add(store: CaptureStore, name: string) { return store.add(Buffer.from(name), { name, width: 10, height: 10 }); }
async function save(store: CaptureStore, value = defaults) {
  const preview = await store.previewPreferences(value);
  return store.savePreferences(value, preview.token);
}

test('capture/history defaults preserve immediate/free capture, 30 items and no age expiry with defensive copies', async () => {
  const api = await shared();
  assert.deepEqual(api.defaultCapturePreferences(), defaults);
  const value = api.defaultCapturePreferences(); value.retention.maxCount = 1;
  assert.deepEqual(api.defaultCapturePreferences(), defaults);
});

test('capture/history validation rejects unbounded counts, invalid ages and incomplete or invalid capture defaults', async () => {
  const api = await shared();
  assert.deepEqual(api.parseCapturePreferences({ capture: { delaySeconds: 5, aspect: '16:9', snapWindows: true }, retention: { maxCount: 500, maxAgeDays: 3650 } }).retention, { maxCount: 500, maxAgeDays: 3650 });
  for (const retention of [{ maxCount: 0, maxAgeDays: 0 }, { maxCount: 501, maxAgeDays: 0 }, { maxCount: 3.5, maxAgeDays: 0 }, { maxCount: 30, maxAgeDays: -1 }, { maxCount: 30, maxAgeDays: 3651 }, { maxCount: 30, maxAgeDays: NaN }, null, {}]) {
    assert.throws(() => api.parseCapturePreferences({ ...defaults, retention }), /历史|数量|天/);
  }
  for (const value of [null, [], {}, { ...defaults, capture: {} }, { ...defaults, capture: { delaySeconds: 1, aspect: 'free', snapWindows: false } }]) assert.throws(() => api.parseCapturePreferences(value));
});

test('legacy array history is read without rewriting and migrates atomically with identical IDs, bytes and order', async () => {
  await fixture(async (store, root) => {
    await preferences(store);
    const first = await add(store, 'first'), second = await add(store, 'second');
    const legacy = JSON.stringify([second, first]);
    await writeFile(join(root, 'index.json'), legacy);
    assert.deepEqual(await preferences(store), defaults);
    assert.equal(await readFile(join(root, 'index.json'), 'utf8'), legacy);
    const next = { ...defaults, capture: { delaySeconds: 3, aspect: '1:1', snapWindows: false } };
    const result = await save(store, next);
    assert.equal(result.removedCount, 0);
    assert.deepEqual(await new CaptureStore(root).preferences(), next);
    assert.deepEqual((await store.list()).map(item => item.id), [second.id, first.id]);
    assert.equal((await store.read(first.id)).toString(), 'first');
    assertPrivateMode((await stat(join(root, 'index.json'))).mode, 0o600, 'a stored capture index');
    assert.equal(JSON.parse(await readFile(join(root, 'index.json'), 'utf8')).version, 2);
  });
});

test('retention preview is read-only and exact; confirming removes only named history copies and keeps newest entries', async () => {
  await fixture(async (store, root) => {
    await preferences(store);
    const records = [];
    for (const name of ['oldest', 'old', 'recent', 'newest']) records.push(await add(store, name));
    const untracked = `${randomUUID()}.png`;
    await writeFile(join(root, untracked), 'untracked');
    await writeFile(join(root, 'export.png'), 'export');
    const before = await readFile(join(root, 'index.json'));
    const next = { ...defaults, retention: { maxCount: 2, maxAgeDays: 0 } };
    const preview = await store.previewPreferences(next);
    assert.deepEqual(preview.remove.map(item => item.id), [records[1].id, records[0].id]);
    assert.equal(preview.bytes, Buffer.byteLength('old') + Buffer.byteLength('oldest'));
    assert.equal(preview.remainingCount, 2);
    assert.deepEqual(await readFile(join(root, 'index.json')), before);
    assert.equal((await store.list()).length, 4);
    const result = await store.savePreferences(next, preview.token);
    assert.equal(result.removedCount, 2); assert.equal(result.pendingCount, 0);
    assert.deepEqual((await store.list()).map(item => item.id), [records[3].id, records[2].id]);
    for (const record of records.slice(0, 2)) await assert.rejects(readFile(join(root, `${record.id}.png`)), { code: 'ENOENT' });
    assert.equal(await readFile(join(root, untracked), 'utf8'), 'untracked');
    assert.equal(await readFile(join(root, 'export.png'), 'utf8'), 'export');
  });
});

test('age expiry is deterministic at the exact day boundary, preserves future records and can be disabled', async () => {
  await fixture(async (store, root, clock) => {
    await preferences(store);
    const first = await add(store, 'boundary');
    clock.now += 1; const second = await add(store, 'inside');
    clock.now += day - 1;
    const future = { id: randomUUID(), name: 'future', width: 1, height: 1, createdAt: new Date(clock.now + day).toISOString() };
    const state = JSON.parse(await readFile(join(root, 'index.json'), 'utf8')); state.entries.unshift(future);
    await writeFile(join(root, `${future.id}.png`), 'future'); await writeFile(join(root, 'index.json'), JSON.stringify(state));
    const next = { ...defaults, retention: { maxCount: 30, maxAgeDays: 1 } };
    const preview = await store.previewPreferences(next);
    assert.deepEqual(preview.remove.map(item => item.id), [first.id]);
    await store.savePreferences(next, preview.token);
    assert.deepEqual((await store.list()).map(item => item.id), [future.id, second.id]);
    await save(store, defaults);
    clock.now += 10 * day; await store.maintain();
    assert.equal((await store.list()).length, 2);
  });
});

test('saved policy applies to later captures and to age maintenance across restart', async () => {
  await fixture(async (store, root, clock) => {
    await preferences(store);
    await save(store, { ...defaults, retention: { maxCount: 2, maxAgeDays: 1 } });
    await add(store, 'one'); await add(store, 'two'); await add(store, 'three');
    assert.deepEqual((await store.list()).map(item => item.name), ['three', 'two']);
    clock.now += day;
    const reopened = new CaptureStore(root, () => clock.now);
    const result = await reopened.maintain();
    assert.equal(result.removedCount, 2);
    assert.deepEqual(await reopened.list(), []);
    assert.equal((await readdir(root)).filter(name => name.endsWith('.png')).length, 0);
  });
});

test('stale, expired, changed-policy and replayed previews never delete additional history', async () => {
  await fixture(async (store, root, clock) => {
    await preferences(store);
    await add(store, 'one'); await add(store, 'two');
    const next = { ...defaults, retention: { maxCount: 1, maxAgeDays: 0 } };
    const preview = await store.previewPreferences(next);
    await add(store, 'three');
    await assert.rejects(store.savePreferences(next, preview.token), /变化|预览/);
    assert.equal((await store.list()).length, 3);
    const expired = await store.previewPreferences(next);
    clock.now += 5 * 60 * 1000;
    await assert.rejects(store.savePreferences(next, expired.token), /过期|预览/);
    const fresh = await store.previewPreferences(next), before = await readFile(join(root, 'index.json'));
    await assert.rejects(store.savePreferences(defaults, fresh.token), /变化|预览/);
    assert.deepEqual(await readFile(join(root, 'index.json')), before);
    await store.savePreferences(next, fresh.token);
    await assert.rejects(store.savePreferences(next, fresh.token), /预览/);
  });
});

test('atomic preference write failure retains exact old index and all originals, and a later retry works', { skip: posixOnlyMechanism }, async () => {
  await fixture(async (store, root) => {
    await preferences(store);
    const first = await add(store, 'one'); await add(store, 'two');
    const before = await readFile(join(root, 'index.json'));
    const next = { ...defaults, retention: { maxCount: 1, maxAgeDays: 0 } };
    const preview = await store.previewPreferences(next);
    await chmod(root, 0o500);
    try { await assert.rejects(store.savePreferences(next, preview.token)); }
    finally { await chmod(root, 0o700); }
    assert.deepEqual(await readFile(join(root, 'index.json')), before);
    assert.equal((await store.read(first.id)).toString(), 'one');
    assert.deepEqual(await store.preferences(), defaults);
    await save(store, next);
    assert.equal((await store.list()).length, 1);
    assert.equal((await readdir(root)).some(name => name.endsWith('.tmp')), false);
  });
});

test('persistent deletion journal recovers after a committed crash without deleting active or untracked files', async () => {
  await fixture(async (store, root) => {
    await preferences(store);
    const old = await add(store, 'old'), active = await add(store, 'active');
    const state = JSON.parse(await readFile(join(root, 'index.json'), 'utf8'));
    state.entries = state.entries.filter(item => item.id !== old.id); state.pendingDeletion = [old.id];
    await writeFile(join(root, 'index.json'), JSON.stringify(state));
    const reopened = new CaptureStore(root);
    assert.equal((await reopened.maintain()).pendingCount, 0);
    await assert.rejects(readFile(join(root, `${old.id}.png`)), { code: 'ENOENT' });
    assert.equal((await reopened.read(active.id)).toString(), 'active');
    assert.deepEqual(JSON.parse(await readFile(join(root, 'index.json'), 'utf8')).pendingDeletion, []);
  });
});

test('failed physical cleanup remains explicit and retryable across restart rather than being forgotten', async () => {
  await fixture(async (store, root) => {
    await preferences(store);
    const old = await add(store, 'old');
    const state = JSON.parse(await readFile(join(root, 'index.json'), 'utf8'));
    state.entries = []; state.pendingDeletion = [old.id];
    await writeFile(join(root, 'index.json'), JSON.stringify(state));
    const path = join(root, `${old.id}.png`); await rm(path); await mkdir(path);
    const result = await new CaptureStore(root).maintain();
    assert.equal(result.pendingCount, 1); assert.match(result.warning, /清理|删除/);
    assert.deepEqual(JSON.parse(await readFile(join(root, 'index.json'), 'utf8')).pendingDeletion, [old.id]);
    await rm(path, { recursive: true }); await writeFile(path, 'old');
    assert.equal((await new CaptureStore(root).maintain()).pendingCount, 0);
    await assert.rejects(readFile(path), { code: 'ENOENT' });
  });
});

test('corrupt/versioned/oversized/duplicate or active-deletion history never silently resets or deletes files', async () => {
  await fixture(async (store, root) => {
    await preferences(store);
    const item = await add(store, 'keep');
    const invalid = [
      '{bad', JSON.stringify({ version: 99 }), ' '.repeat(2 * 1024 * 1024 + 1),
      JSON.stringify([item, item]),
      JSON.stringify({ version: 2, preferences: defaults, entries: [item], pendingDeletion: [item.id] }),
      JSON.stringify({ version: 2, preferences: defaults, entries: [], pendingDeletion: ['../private'] }),
    ];
    for (const text of invalid) {
      await writeFile(join(root, 'index.json'), text);
      const reopened = new CaptureStore(root);
      await assert.rejects(reopened.preferences(), /历史|索引|2 MiB/);
      await assert.rejects(reopened.maintain());
      assert.equal(await readFile(join(root, 'index.json'), 'utf8'), text);
      assert.equal(await readFile(join(root, `${item.id}.png`), 'utf8'), 'keep');
    }
  });
});

test('symlinked history images fail before preview or cleanup and do not touch their external targets', { skip: posixOnlyMechanism }, async () => {
  await fixture(async (store, root) => {
    await preferences(store);
    const record = await add(store, 'keep'), target = join(root, 'source-original.png');
    await writeFile(target, 'original'); await rm(join(root, `${record.id}.png`));
    await symlink(target, join(root, `${record.id}.png`));
    await assert.rejects(store.previewPreferences({ ...defaults, retention: { maxCount: 1, maxAgeDays: 1 } }), /普通文件|链接/);
    await assert.rejects(store.read(record.id), /普通文件|链接/);
    assert.equal(await readFile(target, 'utf8'), 'original');
  });
});

test('concurrent captures, retention saves and maintenance stay serialized without losing the newest bytes', async () => {
  await fixture(async (store) => {
    await preferences(store);
    await save(store, { ...defaults, retention: { maxCount: 3, maxAgeDays: 0 } });
    await Promise.all(Array.from({ length: 12 }, (_, i) => add(store, `capture-${i}`)));
    await Promise.all([store.maintain(), store.maintain()]);
    assert.deepEqual((await store.list()).map(item => item.name), ['capture-11', 'capture-10', 'capture-9']);
    for (const item of await store.list()) assert.equal((await store.read(item.id)).toString(), item.name);
  });
});
