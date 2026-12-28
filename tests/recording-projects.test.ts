import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, rmdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertPrivateMode } from './fixtures/file-privacy.ts';

const header = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
const effects = { camera: true, cameraCorner: 'right', clicks: true, shortcuts: true, zoom: true } as const;
const setup = { width: 320, height: 180, fps: 30, effects } as const;
async function api() {
  const path = new URL('../electron/recording-projects.ts', import.meta.url);
  assert.ok(existsSync(path), 'independent recording project assets are missing');
  return import(path.href);
}
async function fixture(run: (store: InstanceType<Awaited<ReturnType<typeof api>>['RecordingProjectStore']>, root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-studio-store-'));
  try { const { RecordingProjectStore } = await api(); await run(new RecordingProjectStore(root), root); }
  finally { await chmod(root, 0o700); await rm(root, { recursive: true, force: true }); }
}
async function record(store: InstanceType<Awaited<ReturnType<typeof api>>['RecordingProjectStore']>) {
  const id = await store.begin(setup);
  for (const track of ['master', 'screen', 'camera'] as const) await store.append(id, track, header);
  return id;
}

// These guards need a directory the store cannot write into. POSIX withholds the directory's own write bit. NTFS
// ignores that bit on a directory, so the block moves one level down to the journal the store is about to replace or
// unlink — writeAtomic's rename and deleteAssets' unlink then fail for the same permission reason.
const blockJournalsIn = (dir: string) => chmod(process.platform === 'win32' ? join(dir, 'project.json') : dir, process.platform === 'win32' ? 0o400 : 0o500);
const releaseJournalsIn = (dir: string) => chmod(process.platform === 'win32' ? join(dir, 'project.json') : dir, process.platform === 'win32' ? 0o600 : 0o700);
/** The asset guards prove the store refuses anything that is not a regular file. POSIX shows it with a symlink that
 *  leaves the project directory; an unprivileged NTFS cannot make a file symlink, so a directory parked in the asset's
 *  place trips the same `!isFile()` validation the check is written against. */
async function parkNonRegularFile(path: string, target: string) {
  if (process.platform === 'win32') await mkdir(path); else await symlink(target, path);
}

test('independent cursor provenance and smoothing survive atomic v5 save and offline reopen', async () => {
  await fixture(async (store, root) => {
    const id = await store.begin({ ...setup, cursorCapture: 'independent' });
    for (const track of ['master', 'screen', 'camera'] as const) await store.append(id, track, header);
    await store.finish(id, 1000, [{ at: 0, type: 'pointer', x: .2, y: .4 }, { at: 500, type: 'click', x: .7, y: .5 }]);
    const project = await store.load(id);
    assert.equal(project.version, 5);
    assert.equal(project.cursorCapture, 'independent');
    const timeline = { source: 'screen', segments: [{ start: 0, end: 1000 }], camera: { visible: false, x: 0, y: 0, width: .2, height: .2 },
      cursor: { visible: true, clicks: true, size: 24, color: '#ffffff', smoothing: 120 } };
    const saved = await store.save(id, { ...project.edit, timeline }, 0);
    assert.equal(saved.version, 5);
    assert.equal((await new (await api()).RecordingProjectStore(root).load(id)).edit.timeline?.cursor.smoothing, 120);
    const changed = await store.save(id, { ...saved.edit, timeline: { ...timeline, cursor: { ...timeline.cursor, smoothing: 0 } } }, 1);
    assert.equal(changed.edit.timeline?.cursor.smoothing, 0);
    await assert.rejects(store.save(id, { ...changed.edit, timeline: { ...timeline, source: 'master' } }, 2), /光标|平滑/);
  });
});

test('adopting a legacy recording creates a missing project root before staging its .part folder', async () => {
  const base = await mkdtemp(join(tmpdir(), 'easyshot-adopt-missing-root-'));
  const source = join(base, 'legacy.webm');
  const root = join(base, 'recordings', 'projects');
  try {
    await writeFile(source, Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(28, 1)]));
    const { RecordingProjectStore } = await api(), store = new RecordingProjectStore(root);
    const clip = await store.adopt({
      id: 'd704cafc-4dee-42ff-b894-8e843f454545', sourcePath: source, bytes: 32, sha256: createHash('sha256').update(await readFile(source)).digest('hex'),
      durationMs: 1000, createdAt: '2026-10-22T00:00:00.000Z', video: { width: 320, height: 180, fps: 30 },
    });
    assert.equal(clip.id, 'd704cafc-4dee-42ff-b894-8e843f454545');
    assert.equal(existsSync(join(root, clip.id, 'project.json')), true);
    assert.equal(existsSync(join(root, `${clip.id}.part`)), false);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('importing an arbitrary local video publishes a self-contained v31 project and returns its managed source path', async () => {
  const base = await mkdtemp(join(tmpdir(), 'easyshot-import-media-'));
  const source = join(base, 'example.mp4'), root = join(base, 'projects'), bytes = Buffer.from('ftypisom-example-video');
  try {
    await writeFile(source, bytes);
    const { RecordingProjectStore } = await api(), store = new RecordingProjectStore(root);
    const clip = await store.importMedia({
      sourcePath: source, name: 'example.mp4', durationMs: 5000, width: 1920, height: 1080, fps: 30, hasAudio: true,
    });
    const project = await store.load(clip.id);
    assert.equal(project.version, 31);
    assert.equal(project.media?.name, 'example.mp4');
    assert.equal(project.media?.bytes, bytes.length);
    const managed = await store.assetPath(clip.id, 'master');
    assert.deepEqual(await readFile(managed), bytes);
    assertPrivateMode((await stat(managed)).mode, 0o600, 'an imported master asset');
    const reopened = new RecordingProjectStore(root);
    assert.equal((await reopened.list())[0].id, clip.id);
    assert.equal((await reopened.load(clip.id)).media?.hasAudio, true);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('cursor appearances atomically upgrade to v6, survive offline reopen and cannot be silently discarded', async () => {
  await fixture(async (store, root) => {
    const id = await store.begin({ ...setup, cursorCapture: 'independent' });
    for (const track of ['master', 'screen', 'camera'] as const) await store.append(id, track, header);
    await store.finish(id, 1000, [{ at: 0, type: 'pointer', x: .5, y: .5 }]);
    const project = await store.load(id), source = await readFile(join(root, id, 'screen.webm'));
    const timeline = { source: 'screen', segments: [{ start: 0, end: 1000 }], camera: { visible: false, x: 0, y: 0, width: .2, height: .2 },
      cursor: { visible: true, clicks: false, size: 32, color: '#f040a0', smoothing: 120, shape: 'crosshair' } };
    const saved = await store.save(id, { ...project.edit, timeline }, 0);
    assert.equal(saved.version, 6);
    const reopened = new (await api()).RecordingProjectStore(root);
    assert.deepEqual((await reopened.load(id)).edit.timeline, timeline);
    const before = await readFile(join(root, id, 'project.json'));
    await assert.rejects(store.save(id, { ...saved.edit, timeline: { ...timeline, cursor: { ...timeline.cursor, shape: undefined } } }, 1), /光标|外观/);
    await assert.rejects(store.save(id, { ...saved.edit, timeline: { ...timeline, cursor: { ...timeline.cursor, shape: 'native' } } }, 1), /光标/);
    assert.deepEqual(await readFile(join(root, id, 'project.json')), before);
    const reset = await store.save(id, { ...saved.edit, timeline: { ...timeline, cursor: { ...timeline.cursor, shape: 'arrow' } } }, 1);
    assert.equal(reset.version, 6);
    assert.equal(reset.edit.timeline?.cursor.shape, 'arrow');
    assert.deepEqual(await readFile(join(root, id, 'screen.webm')), source);
  });
});

test('whole-timeline motion blur upgrades even legacy sources to v7 and survives offline reopen without discarding prior settings', async () => {
  await fixture(async (store, root) => {
    const id = await record(store); await store.finish(id, 1000, []);
    const project = await store.load(id), original = await readFile(join(root, id, 'master.webm'));
    const timeline = { source: 'master', segments: [{ start: 0, end: 1000 }], camera: { visible: false, x: 0, y: 0, width: .2, height: .2 },
      cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' }, motionBlur: 75 };
    const saved = await store.save(id, { ...project.edit, timeline }, 0);
    assert.equal(saved.version, 7);
    assert.equal((await new (await api()).RecordingProjectStore(root).load(id)).edit.timeline?.motionBlur, 75);
    const before = await readFile(join(root, id, 'project.json'));
    await assert.rejects(store.save(id, { ...saved.edit, timeline: { ...timeline, motionBlur: undefined } }, 1), /运动模糊/);
    await assert.rejects(store.save(id, { ...saved.edit, timeline: { ...timeline, motionBlur: 101 } }, 1), /运动模糊/);
    assert.deepEqual(await readFile(join(root, id, 'project.json')), before);
    const off = await store.save(id, { ...saved.edit, timeline: { ...timeline, motionBlur: 0 } }, 1);
    assert.equal(off.version, 7); assert.equal(off.edit.timeline?.motionBlur, 0);
    assert.deepEqual(await readFile(join(root, id, 'master.webm')), original);
  });
});

test('listed project bytes count all imported music once, including unsaved drafts, and reject music symlinks', async () => {
  await fixture(async (store, root) => {
    const id = await record(store);await store.finish(id, 2000, []);
    const first = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]), second = new Uint8Array([1, 2, 3, 4, 5]);
    const asset = await store.importMusic(id, first, 'first.wav', async () => 3000);
    await store.importMusic(id, first, 'same-content.wav', async () => 3000);
    const unused = await store.importMusic(id, second, 'unused.wav', async () => 3000);
    const reopened = new (await api()).RecordingProjectStore(root);
    assert.equal((await reopened.list())[0].totalBytes, header.length * 3 + first.length + second.length);
    const project = await reopened.load(id);
    assert.equal(project.revision, 0);assert.equal(project.edit.timeline, undefined);
    const timeline = { source: 'master', segments: [{ start: 0, end: 2000 }], camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
      cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' },
      audio: { volume: 1, muted: false, fadeIn: 0, fadeOut: 0, music: { asset, volume: 1, start: 0, offset: 0, fadeIn: 0, fadeOut: 0 } } };
    await reopened.save(id, { ...project.edit, timeline }, 0);
    assert.equal((await reopened.list())[0].totalBytes, header.length * 3 + first.length + second.length);
    const outside = join(root, 'outside.wav'), unusedPath = await reopened.musicPath(id, unused);
    await writeFile(outside, second);await rm(unusedPath);await parkNonRegularFile(unusedPath, outside);
    await assert.rejects(reopened.list(), /配乐.*普通文件/);
    assert.deepEqual(await readFile(outside), Buffer.from(second));
  });
});

test('managed music persists offline with v4 crop/audio edits, rejects corruption and failed validation, and deletes with its project', async () => {
  await fixture(async (store, root) => {
    assert.equal(typeof store.importMusic, 'function', 'managed music import is missing');
    const id = await record(store);await store.finish(id, 2000, []);
    const original = await store.load(id), bytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
    const asset = await store.importMusic(id, bytes, 'local.wav', async () => 3000);
    assert.equal((await store.load(id)).revision, 0);
    const timeline = { source: 'screen', segments: [{ start: 0, end: 2000 }], camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
      cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' }, crop: { x: 10, y: 12, width: 160, height: 90 },
      audio: { volume: 0.5, muted: false, fadeIn: 100, fadeOut: 100, music: { asset, volume: 0.2, start: 0, offset: 0, fadeIn: 100, fadeOut: 100 } } };
    const saved = await store.save(id, { ...original.edit, timeline }, 0);assert.equal(saved.version, 4);
    const reopened = new (await api()).RecordingProjectStore(root);
    assert.deepEqual((await reopened.load(id)).edit.timeline, timeline);
    assert.deepEqual(await readFile(await reopened.musicPath(id, asset)), Buffer.from(bytes));
    await assert.rejects(store.save(id, { ...original.edit, timeline: { ...timeline, crop: undefined } }, 1), /新版|裁剪/);
    await assert.rejects(store.save(id, { ...saved.edit, timeline: { ...timeline, crop: { ...timeline.crop, x: 300 } } }, 1), /裁剪/);
    await assert.rejects(store.importMusic(id, new Uint8Array([0, 1, 2, 3]), 'bad.mp3', async () => { throw new Error('Invalid audio'); }), /Invalid audio/);
    assert.equal((await readdir(join(root, id))).filter(n => n.startsWith('music-')).length, 1);
    const spoken = await store.importMusic(id, new Uint8Array([1, 2, 3, 4, 5]), '旁白.wav', async () => 1200);
    const narrated = await store.save(id, { ...saved.edit, timeline: { ...timeline, audio: { ...timeline.audio,
      voiceover: { asset: spoken, volume: 1, start: 800, offset: 0, fadeIn: 0, fadeOut: 0 } } } }, 1);
    assert.equal(narrated.version, 30);
    assert.deepEqual((await new (await api()).RecordingProjectStore(root).load(id)).edit.timeline?.audio?.voiceover, { asset: spoken, volume: 1, start: 800, offset: 0, fadeIn: 0, fadeOut: 0 });
    assert.equal((await readdir(join(root, id))).filter(n => n.startsWith('music-')).length, 2);
    await writeFile(await reopened.musicPath(id, asset), new Uint8Array(bytes.length));
    await assert.rejects(reopened.load(id), /配乐.*校验/);
    await writeFile(join(root, id, `music-${asset.sha256}.audio`), bytes);
    await reopened.remove(id);assert.deepEqual(await reopened.list(), []);assert.equal((await readdir(root)).length, 0);
  });
});

test('composition saves upgrade to version 3 atomically and old payloads cannot discard studio settings', async () => {
  await fixture(async (store, root) => {
    const id = await record(store);await store.finish(id, 2000, []);
    const before = await readFile(join(root, id, 'project.json')), original = await store.load(id);
    assert.deepEqual(await readFile(join(root, id, 'project.json')), before);
    const composition = { enabled: true, aspect: '9:16', width: 360,
      frame: { background: 'solid', color: '#ffffff', colorEnd: '#087f72', padding: 20, radius: 12, shadow: 'soft' },
      zooms: [{ start: 100, end: 1900, scale: 2, transition: 300, x: 0.5, y: 0.5, follow: false }] };
    const timeline = { source: 'screen', segments: [{ start: 0, end: 2000 }], camera: { visible: true, x: 0.02, y: 0.65, width: 0.23, height: 0.32 },
      cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' }, composition };
    const saved = await store.save(id, { ...original.edit, timeline }, 0);
    assert.equal(saved.version, 3);assert.deepEqual(saved.edit.timeline?.composition, composition);
    assert.deepEqual((await new (await api()).RecordingProjectStore(root).load(id)).edit.timeline?.composition, composition);
    const { composition: _, ...oldTimeline } = timeline;
    await assert.rejects(store.save(id, { ...original.edit, timeline: oldTimeline }, 1), /构图|缩放|新版/);
    await assert.rejects(store.save(id, original.edit, 1), /时间线|新版/);
    assert.equal((await store.load(id)).revision, 1);
    assert.deepEqual(await readFile(join(root, id, 'screen.webm')), Buffer.from(header));
  });
});

test('the actual writer enforces one exact 1 GiB budget across all assets with a bounded reusable buffer', async () => {
  await fixture(async (store, root) => {
    const id = await record(store), block = new Uint8Array(16 * 1024 * 1024);
    for (let i = 0; i < 63; i++) assert.deepEqual(await store.append(id, i % 2 ? 'screen' : 'master', block), { limitReached: false });
    assert.deepEqual(await store.append(id, 'camera', block.subarray(24)), { limitReached: true });
    assert.deepEqual(await store.append(id, 'screen', new Uint8Array([1])), { limitReached: true });
    const sizes = await Promise.all(['master', 'screen', 'camera'].map(async role => (await stat(join(root, `${id}.part`, `${role}.webm`))).size));
    assert.equal(sizes.reduce((sum, size) => sum + size, 0), 1024 * 1024 * 1024);
    await store.discard(id);
  });
});

test('a matching file hash never makes a non-WebM asset a valid recording project', async () => {
  await fixture(async (store, root) => {
    const id = await record(store);await store.finish(id, 2000, []);
    const project = await store.load(id), bytes = Buffer.from('not-webm');
    await writeFile(join(root, id, 'screen.webm'), bytes);
    project.assets.screen = { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    await writeFile(join(root, id, 'project.json'), JSON.stringify(project));
    await assert.rejects(store.load(id), /WebM/);
  });
});

test('timeline edits atomically upgrade to version 2 without modifying legacy manifests on read or source assets', async () => {
  await fixture(async (store, root) => {
    const id = await record(store);await store.finish(id, 2000, []);
    const path = join(root, id, 'project.json'), before = await readFile(path), project = await store.load(id);
    assert.equal(project.version, 1);assert.deepEqual(await readFile(path), before);
    const timeline = {
      source: 'screen', segments: [{ start: 1200, end: 1800 }, { start: 0, end: 600 }],
      camera: { visible: true, x: 0.05, y: 0.05, width: 0.25, height: 0.25 },
      cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' },
    };
    const saved = await store.save(id, { ...project.edit, timeline }, 0);
    assert.equal(saved.version, 2);assert.deepEqual(saved.edit.timeline, timeline);
    assert.deepEqual((await new (await api()).RecordingProjectStore(root).load(id)).edit.timeline, timeline);
    assert.deepEqual(await readFile(await store.assetPath(id, 'screen')), Buffer.from(header));
    await assert.rejects(store.save(id, project.edit, 1), /时间线|版本/);
  });
});

test('projects atomically publish independent private assets and reopen by identity without original source paths', async () => {
  await fixture(async (store, root) => {
    const id = await record(store);
    assert.deepEqual(await store.list(), []);
    const clip = await store.finish(id, 2000, [{ at: 100, type: 'click', x: 0.25, y: 0.5 }, { at: 200, type: 'shortcut', label: 'Cmd+S' }]);
    assert.equal(clip.editable, true); assert.equal(clip.bytes, header.length); assert.equal(clip.totalBytes, header.length * 3);
    const reopened = new (await api()).RecordingProjectStore(root);
    assert.equal((await reopened.list())[0].id, id);
    const project = await reopened.load(id);
    assert.deepEqual(project.edit.effects, effects);
    assert.deepEqual(project.edit.trim, { start: 0, end: 2000 });
    for (const track of ['master', 'screen', 'camera'] as const) {
      assert.deepEqual(await readFile(await reopened.assetPath(id, track)), Buffer.from(header));
      assertPrivateMode((await stat(await reopened.assetPath(id, track))).mode, 0o600, 'a project track asset');
    }
    assertPrivateMode((await stat(join(root, id, 'project.json'))).mode, 0o600, 'a project journal');
    assert.doesNotMatch(JSON.stringify(project), /sourceId|displayId|file:|window:|bounds/);
  });
});

test('edits use revision checks and atomic writes without changing any immutable source asset', async () => {
  await fixture(async (store, root) => {
    const id = await record(store); await store.finish(id, 2000, []);
    const old = await readFile(join(root, id, 'project.json'));
    const edit = { trim: { start: 100, end: 1700 }, effects: { ...effects, camera: false, zoom: false } };
    await blockJournalsIn(join(root, id));
    await assert.rejects(store.save(id, edit, 0));
    assert.deepEqual(await readFile(join(root, id, 'project.json')), old);
    await releaseJournalsIn(join(root, id));
    const saved = await store.save(id, edit, 0);
    assert.equal(saved.revision, 1); assert.deepEqual(saved.edit, edit);
    await assert.rejects(store.save(id, edit, 0), /变化|重新|版本/);
    assert.deepEqual(await readFile(await store.assetPath(id, 'screen')), Buffer.from(header));
  });
});

test('failed publication preserves recoverable staging and never exposes a completed project', async () => {
  await fixture(async (store, root) => {
    const id = await record(store);
    // The staging folder has no journal to make read-only yet, so NTFS blocks the publish where it can: a directory
    // parked at the path writeAtomic renames onto fails the same rename the withheld write bit fails on POSIX.
    const staging = join(root, `${id}.part`), unpublished = join(staging, 'project.json');
    if (process.platform === 'win32') await mkdir(unpublished); else await chmod(staging, 0o500);
    await assert.rejects(store.finish(id, 2000, []));
    assert.deepEqual(await store.list(), []);
    if (process.platform === 'win32') await rmdir(unpublished); else await chmod(staging, 0o700);
    await store.finish(id, 2000, []);
    assert.equal((await store.list()).length, 1);
  });
});

test('interrupted assets survive restart without being relabeled as finished videos', async () => {
  await fixture(async (store, root) => {
    const id = await record(store); await store.interrupt(id);
    const reopened = new (await api()).RecordingProjectStore(root);
    assert.equal(await reopened.interruptedCount(), 1); assert.deepEqual(await reopened.list(), []);
    assert.deepEqual(await readFile(join(root, `${id}.part`, 'screen.webm')), Buffer.from(header));
    const next = await reopened.begin({ ...setup, effects: { ...effects, camera: false } });
    await reopened.discard(next);
  });
});

test('unsafe asset paths, symlinks, changed bytes and oversized or unknown manifests are rejected without overwriting them', async () => {
  await fixture(async (store, root) => {
    const id = await record(store); await store.finish(id, 2000, []);
    const path = join(root, id, 'project.json'), before = await readFile(path);
    await assert.rejects(store.assetPath('../../outside', 'screen'));
    const outside = join(root, 'outside.webm'); await writeFile(outside, header);
    const screen = join(root, id, 'screen.webm'); await rm(screen); await parkNonRegularFile(screen, outside);
    await assert.rejects(store.load(id), /素材|符号|文件/);
    assert.deepEqual(await readFile(outside), Buffer.from(header));
    await rm(screen, { recursive: true }); await writeFile(screen, new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 9, 9, 9, 9]));
    await assert.rejects(store.load(id), /校验|内容/);
    await writeFile(screen, header);
    for (const bad of ['{"version":999}', ' '.repeat(2 * 1024 * 1024 + 1)]) {
      await writeFile(path, bad); await assert.rejects(store.load(id)); assert.equal(await readFile(path, 'utf8'), bad);
    }
    await writeFile(path, before); assert.equal((await store.load(id)).id, id);
  });
});

test('metadata rejects typed text, absolute input positions, invalid times, unavailable camera layers and unbounded event lists', async () => {
  await fixture(async (store) => {
    const id = await record(store);
    for (const events of [
      [{ at: 10, type: 'shortcut', label: 'private typed password' }],
      [{ at: 10, type: 'pointer', x: 1280, y: 300 }],
      [{ at: 10, type: 'click', x: 0.5, y: 0.5, bounds: { x: 0, y: 0 } }],
      [{ at: 2001, type: 'zoom' }], [{ at: 100, type: 'zoom' }, { at: 50, type: 'zoom' }],
      Array.from({ length: 30001 }, () => ({ at: 0, type: 'zoom' })),
    ]) await assert.rejects(store.finish(id, 2000, events));
    await store.finish(id, 2000, []);
    await assert.rejects(store.save(id, { trim: { start: -1, end: 1000 }, effects }, 0));
    await assert.rejects(store.save(id, { trim: { start: 0, end: 2001 }, effects }, 0));
  });
});

test('all asset tracks share the existing exact byte budget and rejects malformed chunks before disk writes', async () => {
  await fixture(async (store) => {
    const id = await store.begin(setup);
    await assert.rejects(store.append(id, 'screen', new Uint8Array([1, 2, 3, 4])), /WebM/);
    await store.discard(id);
    const next = await store.begin({ ...setup, effects: { ...effects, camera: false } });
    await assert.rejects(store.append(next, 'camera', header), /素材|轨道/);
    await assert.rejects(store.append(next, 'master', new Uint8Array(17 * 1024 * 1024)), /分块/);
    await store.discard(next);
  });
});

test('deleting a project removes all managed assets but never adjacent recordings or external files', async () => {
  await fixture(async (store, root) => {
    const id = await record(store); await store.finish(id, 2000, []);
    await writeFile(join(root, 'external.webm'), header);
    await store.remove(id); assert.deepEqual(await store.list(), []);
    assert.deepEqual(await readdir(root), ['external.webm']);
    await assert.rejects(store.remove('../'), /标识/);
  });
});

test('delete failures remain visible and can be retried after restarting without changing interrupted recordings', async t => {
  await fixture(async (store, root) => {
    const id = await record(store); await store.finish(id, 2000, []);
    // A read-only directory can fail at rename on some file systems, before the
    // pending marker exists. Inject the failure only once the real rename succeeds.
    const pending = join(root, `${id}.deleting`);
    const blocked = t.mock.method(store, 'deleteAssets', async (path: string) => {
      assert.equal(path, pending);
      assert.ok(existsSync(join(path, 'camera.webm')));
      throw Object.assign(new Error('Simulated asset deletion failure'), { code: 'EACCES' });
    });
    await assert.rejects(store.remove(id), { code: 'EACCES', message: 'Simulated asset deletion failure' });
    assert.equal(blocked.mock.callCount(), 1);
    assert.equal(existsSync(join(root, id)), false);
    assert.deepEqual(await store.list(), []);
    const reopened = new (await api()).RecordingProjectStore(root);
    assert.equal(typeof reopened.pendingDeletions, 'function', 'pending-delete recovery is missing');
    assert.equal(await reopened.pendingDeletions(), 1);
    assert.equal(await reopened.interruptedCount(), 0);
    await reopened.cleanupDeletions();
    assert.equal(await reopened.pendingDeletions(), 0);
    assert.deepEqual(await readdir(root), []);
  });
});

test('project deletion refuses untracked files rather than recursively deleting them', async () => {
  await fixture(async (store, root) => {
    const id = await record(store); await store.finish(id, 2000, []);
    await writeFile(join(root, id, 'untracked.txt'), 'do not delete');
    await assert.rejects(store.remove(id), /未知|额外|未跟踪/);
    assert.equal(await readFile(join(root, id, 'untracked.txt'), 'utf8'), 'do not delete');
    assert.equal((await store.list()).length, 1);
  });
});

test('pointer exit is retained without recording any position outside the selected area', async () => {
  await fixture(async store => {
    const id = await record(store);
    await store.finish(id, 2000, [{ at: 10, type: 'pointer', x: 0.5, y: 0.5 }, { at: 20, type: 'pointer-leave' }]);
    assert.deepEqual((await store.load(id)).events, [{ at: 10, type: 'pointer', x: 0.5, y: 0.5 }, { at: 20, type: 'pointer-leave' }]);
  });
});

test('save refuses project metadata above 14 MB without replacing the last valid manifest', async () => {
  await fixture(async (store, root) => {
    const id = await record(store); await store.finish(id, 1000, []);
    const project = await store.load(id), payload = 'A'.repeat(5_500_000);
    const elements = Array.from({ length: 4 }, (_, index) => ({
      id: `img${index}`, kind: 'image', start: 0, end: 500, x: 0.5, y: 0.5, width: 0.2, height: 0.2,
      rotation: 0, opacity: 100, color: '#ffffff',
      image: { dataUrl: `data:image/png;base64,${payload}`, width: 2, height: 2, name: `image-${index}.png` },
    }));
    const timeline = { source: 'master', segments: [{ start: 0, end: 1000 }], camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
      cursor: { visible: false, clicks: false, size: 24, color: '#ffffff' }, elements };
    const before = await readFile(join(root, id, 'project.json'));
    await assert.rejects(store.save(id, { ...project.edit, timeline }, 0), /14 MB/);
    assert.deepEqual(await readFile(join(root, id, 'project.json')), before);
  });
});
