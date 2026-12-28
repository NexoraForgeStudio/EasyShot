import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { InboxWatcher, uniqueWatchFolders } from '../electron/inbox-watcher.ts';
import type { WatchFolder } from '../electron/inbox-watcher.ts';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate: () => boolean, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Inbox watcher expectation timed out');
    await sleep(40);
  }
}

test('watch folders are de-duplicated and explicit folder intake preserves originals', () => {
  const path = join(tmpdir(), 'easyshot-duplicates');
  assert.deepEqual(uniqueWatchFolders([
    { path, kind: 'system' }, { path: path + '/', kind: 'folder' }, { path, kind: 'desktop' },
  ]), [{ path, kind: 'folder' }]);
  assert.equal(uniqueWatchFolders([{ path, kind: 'system' }, { path: path.toUpperCase(), kind: 'system' }], 'win32').length, 1);
});

test('watcher skips pre-existing files, imports stable new images once and keeps source bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-inbox-watcher-'));
  const received: string[] = [], errors: unknown[] = [];
  const watcher = new InboxWatcher(() => [{ path: root, kind: 'system' }], async (_, path) => {
    received.push(await readFile(path, 'utf8'));
  }, () => false, undefined, error => errors.push(error));
  try {
    await writeFile(join(root, 'old.png'), 'old');
    await watcher.start();
    await writeFile(join(root, 'new.png'), 'new');
    await writeFile(join(root, 'not-image.txt'), 'not an image');
    await until(() => received.length === 1);
    await sleep(1700);
    assert.deepEqual(received, ['new']);
    assert.equal(await readFile(join(root, 'new.png'), 'utf8'), 'new');
    assert.deepEqual(errors, []);
  } finally { watcher.stop(); await watcher.settled(); await rm(root, { recursive: true, force: true }); }
});

test('missing screenshot folder begins intake when the system creates it later', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-inbox-new-folder-'));
  const folder = join(root, 'Screenshots'), received: string[] = [], errors: unknown[] = [];
  const watcher = new InboxWatcher(() => [{ path: folder, kind: 'system' }], async (_, __, name) => {
    received.push(name);
  }, () => false, undefined, error => errors.push(error));
  try {
    await watcher.start();
    await mkdir(folder);
    await writeFile(join(folder, 'first.png'), 'first');
    await until(() => received.length === 1);
    assert.deepEqual(received, ['first.png']);
    assert.deepEqual(errors, []);
  } finally { watcher.stop(); await watcher.settled(); await rm(root, { recursive: true, force: true }); }
});

test('watcher waits for the file-size/mtime confirmation window before delivering changed bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-inbox-stable-'));
  const received: string[] = [];
  const watcher = new InboxWatcher(() => [{ path: root, kind: 'system' }], async (_, path) => {
    received.push(await readFile(path, 'utf8'));
  }, () => false);
  try {
    await watcher.start();
    await writeFile(join(root, 'being-written.png'), 'partial');
    await sleep(250);
    await writeFile(join(root, 'being-written.png'), 'complete image bytes');
    await until(() => received.length > 0);
    assert.deepEqual(received, ['complete image bytes']);
  } finally { watcher.stop(); await watcher.settled(); await rm(root, { recursive: true, force: true }); }
});

test('watcher filters macOS desktop tags and suppresses own writes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-inbox-filter-'));
  const received: string[] = [];
  const watcher = new InboxWatcher(() => [{ path: root, kind: 'desktop' }], async (_, __, name) => {
    received.push(name);
  }, path => path.endsWith('own.png'), async path => path.endsWith('tagged.png'));
  try {
    await watcher.start();
    await writeFile(join(root, 'own.png'), 'own');
    await writeFile(join(root, 'ordinary.png'), 'ordinary');
    await writeFile(join(root, 'tagged.png'), 'tagged');
    await until(() => received.length === 1);
    await sleep(1700);
    assert.deepEqual(received, ['tagged.png']);
  } finally { watcher.stop(); await watcher.settled(); await rm(root, { recursive: true, force: true }); }
});

test('generation guards cancel pending intake after stop and ignore files created while disabled', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-inbox-stop-'));
  const received: string[] = [];
  let tagStarted = false, release!: () => void;
  const tag = new Promise<boolean>(resolve => { release = () => resolve(true); });
  const watcher = new InboxWatcher(() => [{ path: root, kind: 'desktop' }], async (_, __, name) => {
    received.push(name);
  }, () => false, async () => { tagStarted = true; return tag; });
  try {
    await watcher.start();
    await writeFile(join(root, 'pending.png'), 'pending');
    await until(() => tagStarted);
    watcher.stop(); release(); await watcher.settled();
    assert.deepEqual(received, []);
    await writeFile(join(root, 'disabled.png'), 'disabled');
    await watcher.start();
    await sleep(1800);
    assert.deepEqual(received, []);
  } finally { release?.(); watcher.stop(); await watcher.settled(); await rm(root, { recursive: true, force: true }); }
});

test('restarting waits for an in-flight delivery and does not import it twice', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-inbox-restart-'));
  let entered = false, calls = 0, release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const folders: WatchFolder[] = [{ path: root, kind: 'system' }];
  const watcher = new InboxWatcher(() => folders, async () => {
    calls++; entered = true; await pending;
  }, () => false);
  try {
    await watcher.start();
    await writeFile(join(root, 'inflight.png'), 'inflight');
    await until(() => entered);
    let restarted = false;
    const restart = watcher.start().then(() => { restarted = true; });
    await sleep(100);
    assert.equal(restarted, false);
    release(); await restart; await sleep(1700);
    assert.equal(calls, 1);
  } finally { release?.(); watcher.stop(); await watcher.settled(); await rm(root, { recursive: true, force: true }); }
});
