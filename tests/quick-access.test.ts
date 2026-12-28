import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, readdir, rm, stat, utimes, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { QuickAccessStore } from '../electron/quick-access.ts';
import { resolveWorkArea, taskbarEdge, taskbarThickness, type WorkAreaDisplay } from '../src/shared/quick-access.ts';
import { assertPrivateMode } from './fixtures/file-privacy.ts';

test('Quick Access is on for a fresh install and persists an explicit off', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-pref-'));
  try {
    // A fresh install now routes captures into the corner panel by default; the explicit off below
    // is what has to survive restarts. The previous opt-in default sent first-time users to settings.
    const store = new QuickAccessStore(root);
    await store.initialize();
    assert.equal(store.enabled, true);
    assert.deepEqual(JSON.parse(await readFile(join(root, 'settings.json'), 'utf8')), {
      enabled: true, recordingEnabled: false,
      preferences: { size: 'medium', autoCloseSeconds: 0, swipeToDismiss: false, panelDisplay: 'primary', showOverFullScreen: true, flightAnimation: true, actions: ['edit', 'copy', 'save', 'pin'], maxEntries: 5, anchor: 'bottom-right' },
    });
    await store.setEnabled(false);
    const reopened = new QuickAccessStore(root); await reopened.initialize();
    assert.equal(reopened.enabled, false);
    await reopened.setEnabled(true);
    const again = new QuickAccessStore(root); await again.initialize();
    assert.equal(again.enabled, true);
    await writeFile(join(root, 'settings.json'), '{"enabled":"yes"}');
    await assert.rejects(again.initialize(), /设置/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('drag snapshots are private immutable files, deduplicated and never accept arbitrary paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-files-'));
  try {
    const store = new QuickAccessStore(root); await store.initialize();
    const png = Buffer.from('snapshot pixels');
    const [a, b] = await Promise.all([store.prepare(png), store.prepare(png)]);
    assert.equal(a, b);
    const path = store.forDrag(a);
    assert.equal((await readFile(path)).toString(), 'snapshot pixels');
    assertPrivateMode((await stat(path)).mode, 0o600, 'a drag snapshot');
    assertPrivateMode((await stat(join(root, 'drag'))).mode, 0o700, 'the drag staging directory');
    assert.throws(() => store.forDrag('../../outside'), /无效/);
    await assert.rejects(store.prepare(Buffer.alloc(50 * 1024 * 1024 + 1)), /50 MB/);
    await assert.rejects(store.prepare(Buffer.alloc(0)), /无效/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a batch drag stages one named file per chosen image inside a single private folder', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-drag-batch-'));
  try {
    const store = new QuickAccessStore(root); await store.initialize();
    const first = join(root, 'a.png'), second = join(root, 'b.png');
    await writeFile(first, 'first pixels'); await writeFile(second, 'second pixels');
    // Two captures taken in the same second share a name, and the drop target would silently merge
    // them; the second copy has to keep its own file.
    const files = store.prepareDragBatch([
      { source: first, name: '截图 2026-11-11 23.30.00' },
      { source: second, name: '截图 2026-11-11 23.30.00' },
    ]);
    assert.deepEqual(files.map(file => basename(file)), ['截图 2026-11-11 23.30.00.png', '截图 2026-11-11 23.30.00 (2).png']);
    assert.equal(basename(dirname(files[0]!)), basename(dirname(files[1]!)), 'one drag is one folder');
    assert.equal((await readFile(files[0]!)).toString(), 'first pixels');
    assert.equal((await readFile(files[1]!)).toString(), 'second pixels');
    assertPrivateMode((await stat(dirname(files[0]!))).mode, 0o700, 'the batch folder');
    // A name that carries a separator, a reserved character or a leading dot never escapes the folder.
    assert.deepEqual(store.prepareDragBatch([{ source: first, name: '../../evil:name?.png' }]).map(file => basename(file)), ['evil name.png']);
    assert.deepEqual(store.prepareDragBatch([{ source: first, name: '' }]).map(file => basename(file)), ['screenshot.png']);
    assert.throws(() => store.prepareDragBatch([]), /数量/);
    assert.throws(() => store.prepareDragBatch(Array.from({ length: 41 }, () => ({ source: first, name: 'x' }))), /一次最多拖出 40 张/);
    assert.throws(() => store.prepareDragBatch([{ source: join(root, 'missing.png'), name: 'x' }]), /拖拽图片/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('batch folders expire on the same 24-hour clock as single drag snapshots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-drag-batch-ttl-'));
  try {
    const store = new QuickAccessStore(root); await store.initialize();
    const source = join(root, 'a.png'); await writeFile(source, 'pixels');
    const stale = dirname(store.prepareDragBatch([{ source, name: 'old' }])[0]!);
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await utimes(stale, old, old);
    const fresh = store.prepareDragBatch([{ source, name: 'new' }])[0]!;
    await assert.rejects(stat(stale), /ENOENT/, 'a folder past its lifetime is removed on the next drag');
    assert.equal((await readFile(fresh)).toString(), 'pixels', 'the drag in hand is never pruned');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('24-hour cleanup preserves active entries, unrelated files and recently dragged snapshots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-ttl-'));
  try {
    const store = new QuickAccessStore(root); await store.initialize();
    const stale = await store.prepare(Buffer.from('stale')), active = await store.prepare(Buffer.from('active'));
    const dragged = await store.prepare(Buffer.from('dragged'));
    const path = (id: string) => join(root, 'drag', `${id}.png`);
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await Promise.all([stale, active, dragged].map(id => utimes(path(id), old, old)));
    const interrupted = join(root, 'drag', '00000000-0000-4000-8000-000000000000.tmp');
    await writeFile(interrupted, 'interrupted private pixels'); await utimes(interrupted, old, old);
    store.forDrag(dragged);
    await writeFile(join(root, 'drag', 'leave-me.txt'), 'unrelated');
    await store.prepare(Buffer.from('new'), new Set([active]));
    await assert.rejects(readFile(path(stale)), { code: 'ENOENT' });
    await assert.rejects(readFile(interrupted), { code: 'ENOENT' });
    assert.equal((await readFile(path(active))).toString(), 'active');
    const reopened = new QuickAccessStore(root); await reopened.initialize();
    await assert.rejects(readFile(path(active)), { code: 'ENOENT' });
    assert.equal((await readFile(path(dragged))).toString(), 'dragged');
    assert.equal((await readFile(join(root, 'drag', 'leave-me.txt'))).toString(), 'unrelated');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('drag retention refuses new files at 128 files or 500 MiB rather than deleting recent drops', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-limits-'));
  try {
    const store = new QuickAccessStore(root); await store.initialize();
    for (let i = 0; i < 128; i++) await store.prepare(Buffer.from(`pixels-${i}`));
    await assert.rejects(store.prepare(Buffer.from('overflow')), /暂存.*已满/);
    const files = await readdir(join(root, 'drag'));
    assert.equal(files.length, 128);
    for (const file of files) await rm(join(root, 'drag', file));
    for (let i = 0; i < 10; i++) {
      const name = i < 5 ? `${i.toString(16).padStart(64, '0')}.png` : `00000000-0000-4000-8000-${i.toString().padStart(12, '0')}.tmp`;
      const path = join(root, 'drag', name);
      await writeFile(path, 'sparse fixture');
      await truncate(path, 50 * 1024 * 1024);
    }
    await assert.rejects(store.prepare(Buffer.from('byte overflow')), /暂存.*已满/);
    assert.equal((await readdir(join(root, 'drag'))).length, 10);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a failed setting write preserves the previous preference and removes its own temporary file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-write-'));
  try {
    const store = new QuickAccessStore(root); await store.initialize();
    // Start from an explicitly saved off, so the failed write has a previous preference to preserve.
    await store.setEnabled(false);
    await rm(join(root, 'settings.json'));
    await mkdir(join(root, 'settings.json'));
    await assert.rejects(store.setEnabled(true));
    assert.equal(store.enabled, false, 'a failed write keeps the previous preference');
    assert.deepEqual((await readdir(root)).filter(name => name.endsWith('.tmp')), []);
    await rm(join(root, 'settings.json'), { recursive: true });
    await store.setEnabled(true);
    assert.equal(store.enabled, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('recording opt-in migrates old image-only settings without enabling recordings and preserves both switches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-record-pref-'));
  try {
    await writeFile(join(root, 'settings.json'), '{"enabled":true}');
    const store = new QuickAccessStore(root); await store.initialize();
    assert.equal(store.recordingEnabled, false);
    assert.equal(store.enabled, true);
    await Promise.all([store.setRecordingEnabled(true), store.setEnabled(false)]);
    const reopened = new QuickAccessStore(root); await reopened.initialize();
    assert.equal(reopened.recordingEnabled, true);
    assert.equal(reopened.enabled, false);
    await reopened.setEnabled(true); await reopened.setRecordingEnabled(false);
    const again = new QuickAccessStore(root); await again.initialize();
    assert.equal(again.enabled, true); assert.equal(again.recordingEnabled, false);
    await writeFile(join(root, 'settings.json'), '{"enabled":true,"recordingEnabled":"yes"}');
    await assert.rejects(again.initialize(), /设置/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('WebM handoffs are immutable private files independent of the original recording', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-record-file-'));
  try {
    const store = new QuickAccessStore(join(root, 'quick')); await store.initialize();
    assert.equal(typeof store.prepareRecording, 'function', 'recording file publication is required');
    const id = '00000000-0000-4000-8000-000000000001', source = join(root, 'source.webm');
    const bytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
    await writeFile(source, bytes);
    await Promise.all([store.prepareRecording(id, source), store.prepareRecording(id, source)]);
    const path = store.recordingForDrag(id);
    assertPrivateMode((await stat(path)).mode, 0o600, 'a drag recording handoff');
    assertPrivateMode((await stat(join(root, 'quick/video-drag'))).mode, 0o700, 'the recording drag staging directory');
    await rm(source);
    assert.deepEqual(await readFile(store.recordingForDrag(id)), bytes);
    assert.throws(() => store.recordingForDrag('../../outside'), /无效/);
    await assert.rejects(store.prepareRecording('../../outside', path), /无效/);
    await writeFile(source, 'this is not WebM');
    await assert.rejects(store.prepareRecording('00000000-0000-4000-8000-000000000002', source), /WebM/);
    assert.equal((await readdir(join(root, 'quick/video-drag'))).filter(name => name.endsWith('.tmp')).length, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('recording handoff cleanup protects active and recently handed-off videos without changing PNG limits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-record-ttl-'));
  try {
    const store = new QuickAccessStore(join(root, 'quick')); await store.initialize();
    assert.equal(typeof store.prepareRecording, 'function', 'recording-specific retention is required');
    const source = join(root, 'source.webm');
    await writeFile(source, Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1]));
    const ids = [1, 2, 3, 4].map(n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`);
    const path = (id: string) => join(root, 'quick/video-drag', `${id}.webm`);
    for (const id of ids.slice(0, 3)) await store.prepareRecording(id, source);
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await Promise.all(ids.slice(0, 3).map(id => utimes(path(id), old, old)));
    store.recordingForDrag(ids[2]);
    await store.prepareRecording(ids[3], source, new Set([ids[1]]));
    await assert.rejects(readFile(path(ids[0])), { code: 'ENOENT' });
    assert.equal((await readFile(path(ids[1]))).length, 5);
    assert.equal((await readFile(path(ids[2]))).length, 5);
    await truncate(path(ids[1]), 1024 * 1024 * 1024);
    await truncate(path(ids[2]), 1024 * 1024 * 1024);
    await assert.rejects(store.prepareRecording(ids[0], source), /暂存.*已满/);
    await store.prepare(Buffer.from('PNG retains its independent budget'));
    await truncate(source, 1024 * 1024 * 1024 + 1);
    await assert.rejects(store.prepareRecording(ids[0], source), /1 GB/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('recording handoffs enforce exactly 128 snapshots and retain a valid duplicate at capacity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-record-count-'));
  try {
    const store = new QuickAccessStore(root); await store.initialize();
    const source = join(root, 'source.webm'), bytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1]);
    await writeFile(source, bytes);
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    for (let n = 1; n <= 128; n++) await writeFile(join(root, 'video-drag', `${id(n)}.webm`), bytes, { mode: 0o600 });
    await store.prepareRecording(id(1), source);
    await assert.rejects(store.prepareRecording(id(129), source), /128/);
    assert.equal((await readdir(join(root, 'video-drag'))).length, 128);
    await truncate(store.recordingForDrag(id(1)), 1024 * 1024 * 1024);
    assert.equal((await stat(store.recordingForDrag(id(1)))).size, 1024 * 1024 * 1024);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('failed recording preference writes preserve both previous switches and leave no partial setting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-record-write-'));
  try {
    const store = new QuickAccessStore(root); await store.initialize();
    await store.setEnabled(true);
    await rm(join(root, 'settings.json')); await mkdir(join(root, 'settings.json'));
    await assert.rejects(store.setRecordingEnabled(true));
    assert.equal(store.enabled, true); assert.equal(store.recordingEnabled, false);
    assert.deepEqual((await readdir(root)).filter(name => name.endsWith('.tmp')), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('lifecycle preferences migrate safely and survive concurrent opt-in updates without persisting any media index', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-quick-lifecycle-pref-'));
  try {
    await writeFile(join(root, 'settings.json'), '{"enabled":true,"recordingEnabled":true}');
    const store = new QuickAccessStore(root); await store.initialize();
    assert.deepEqual(store.preferences, { size: 'medium', autoCloseSeconds: 0, swipeToDismiss: false, panelDisplay: 'primary', showOverFullScreen: true, flightAnimation: true, actions: ['edit', 'copy', 'save', 'pin'], maxEntries: 5, anchor: 'bottom-right' });
    const next = { size: 'large' as const, autoCloseSeconds: 10, swipeToDismiss: true, panelDisplay: 'follow-capture', showOverFullScreen: false, flightAnimation: false, actions: ['copy', 'save'] as const, maxEntries: 8, anchor: 'top-left' as const };
    await Promise.all([store.setPreferences(next), store.setEnabled(false), store.setRecordingEnabled(false)]);
    const reopened = new QuickAccessStore(root); await reopened.initialize();
    assert.deepEqual(reopened.preferences, next);
    assert.equal(reopened.enabled, false); assert.equal(reopened.recordingEnabled, false);
    assert.deepEqual(Object.keys(JSON.parse(await readFile(join(root, 'settings.json'), 'utf8'))).sort(), ['enabled', 'preferences', 'recordingEnabled']);
    await assert.rejects(store.setPreferences({ ...next, autoCloseSeconds: -1 }), /浮窗/);
    await assert.rejects(store.setPreferences(undefined), /浮窗/);
    assert.deepEqual(store.preferences, next);
    await rm(join(root, 'settings.json')); await mkdir(join(root, 'settings.json'));
    await assert.rejects(store.setPreferences({ ...next, autoCloseSeconds: 30 }));
    assert.deepEqual(store.preferences, next);
  } finally { await rm(root, { recursive: true, force: true }); }
});

const monitor = (bounds: WorkAreaDisplay['bounds'], workArea: WorkAreaDisplay['bounds'], scaleFactor = 1): WorkAreaDisplay => ({ bounds, workArea, scaleFactor });

test('the work area is trusted when Windows already carved the taskbar out', () => {
  const primary = monitor({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 0, y: 0, width: 1920, height: 1040 });
  assert.deepEqual(resolveWorkArea(primary, [primary]), { x: 0, y: 0, width: 1920, height: 1040 });
});

test('an auto-hide taskbar reserves the bottom edge, DPI-aware', () => {
  const hd = monitor({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 0, y: 0, width: 1920, height: 1080 }, 1);
  assert.deepEqual(resolveWorkArea(hd, [hd]), { x: 0, y: 0, width: 1920, height: 1040 });
  const hidpi = monitor({ x: 0, y: 0, width: 2560, height: 1600 }, { x: 0, y: 0, width: 2560, height: 1600 }, 1.5);
  assert.deepEqual(resolveWorkArea(hidpi, [hidpi]), { x: 0, y: 0, width: 2560, height: 1540 });
});

test('a secondary display with an auto-hide taskbar learns the thickness from the primary', () => {
  const primary = monitor({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 0, y: 0, width: 1920, height: 1032 }); // 48px taskbar
  const secondary = monitor({ x: 1920, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1920, height: 1080 }); // auto-hide
  assert.deepEqual(resolveWorkArea(secondary, [primary, secondary]), { x: 1920, y: 0, width: 1920, height: 1032 });
  assert.deepEqual(resolveWorkArea(primary, [primary, secondary]), { x: 0, y: 0, width: 1920, height: 1032 });
});

test('a virtual display with a negative origin keeps its origin and reserves the bottom', () => {
  const primary = monitor({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 0, y: 0, width: 1920, height: 1040 });
  const virtual = monitor({ x: -1280, y: 0, width: 1280, height: 800 }, { x: -1280, y: 0, width: 1280, height: 800 });
  assert.deepEqual(resolveWorkArea(virtual, [primary, virtual]), { x: -1280, y: 0, width: 1280, height: 760 });
});

test('top and left taskbars are excluded even when their work area still equals bounds', () => {
  const top = monitor({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 0, y: 40, width: 1920, height: 1040 });
  const autoHide = monitor({ x: 1920, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1920, height: 1080 });
  assert.equal(taskbarEdge([top, autoHide]), 'top');
  assert.deepEqual(resolveWorkArea(top, [top, autoHide]), { x: 0, y: 40, width: 1920, height: 1040 });
  // A display that reports no trim adopts the globally detected edge: reserve the top there too.
  assert.deepEqual(resolveWorkArea(autoHide, [top, autoHide]), { x: 1920, y: 40, width: 1920, height: 1040 });
});

test('taskbar edge detection prefers a trimmed edge and defaults to the bottom', () => {
  assert.equal(taskbarEdge([monitor({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 0, y: 0, width: 1920, height: 1040 })]), 'bottom');
  assert.equal(taskbarEdge([monitor({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 48, y: 0, width: 1872, height: 1080 })]), 'left');
  assert.equal(taskbarEdge([monitor({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 0, y: 0, width: 1872, height: 1080 })]), 'right');
  assert.equal(taskbarEdge([monitor({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 0, y: 0, width: 1920, height: 1080 })]), 'bottom');
});

test('the taskbar thickness is learned from any trimmed display, otherwise DPI-estimated', () => {
  const trimmed = monitor({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 0, y: 0, width: 1920, height: 1032 });
  const full = monitor({ x: 1920, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1920, height: 1080 });
  assert.equal(taskbarThickness(full, [trimmed, full]), 48);
  assert.equal(taskbarThickness(full, [full]), 40);
  assert.equal(taskbarThickness(monitor(full.bounds, full.workArea, 1.5), [monitor(full.bounds, full.workArea, 1.5)]), 60);
});

test('a very short auto-hide display never collapses below a usable height', () => {
  const tiny = monitor({ x: 0, y: 0, width: 640, height: 150 }, { x: 0, y: 0, width: 640, height: 150 });
  assert.deepEqual(resolveWorkArea(tiny, [tiny]), { x: 0, y: 0, width: 640, height: 128 });
});
