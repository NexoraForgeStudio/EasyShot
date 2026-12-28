import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const header = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
const effects = { camera: true, cameraCorner: 'right', clicks: true, shortcuts: true, zoom: true } as const;
const setup = { width: 320, height: 180, fps: 30, effects } as const;
const compoundEffects = { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } as const;
const createdAt = '2026-10-22T00:00:00.000Z';
const compoundId = '11111111-1111-4111-8111-111111111111';
const secondId = '22222222-2222-4222-8222-222222222222';
const timeline = { source: 'master' as const, segments: [{ start: 0, end: 1000 }],
  camera: { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 },
  cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' } };

async function api() {
  const path = new URL('../electron/recording-projects.ts', import.meta.url);
  assert.ok(existsSync(path), 'independent recording project assets are missing');
  return import(path.href);
}
async function fixture(run: (store: InstanceType<Awaited<ReturnType<typeof api>>['RecordingProjectStore']>, root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-studio-merge-'));
  try { const { RecordingProjectStore } = await api(); await run(new RecordingProjectStore(root), root); }
  finally { await chmod(root, 0o700); await rm(root, { recursive: true, force: true }); }
}
async function record(store: InstanceType<Awaited<ReturnType<typeof api>>['RecordingProjectStore']>, durationMs = 1000, value = setup) {
  const id = await store.begin(value);
  for (const track of ['master', 'screen', 'camera'] as const) await store.append(id, track, header);
  await store.finish(id, durationMs, []);
  return store.load(id);
}
function pin(project: { id: string; durationMs: number; assets?: Record<string, { bytes: number; sha256: string }> }, role: 'master' | 'screen' = 'master') {
  const asset = project.assets?.[role];
  assert.ok(asset, `member ${project.id} has no ${role} asset`);
  return { id: project.id, role, durationMs: project.durationMs, bytes: asset.bytes, sha256: asset.sha256 };
}
function manifest(id: string, sources: unknown[]) {
  const durationMs = (sources as { durationMs: number }[]).reduce((sum, source) => sum + source.durationMs, 0);
  return { format: 'easyshot-recording', version: 17, id, revision: 0, createdAt, durationMs,
    video: { width: 320, height: 180, fps: 30 }, sources, events: [],
    edit: { trim: { start: 0, end: durationMs }, effects: compoundEffects } };
}
async function publish(root: string, id: string, value: unknown) {
  await mkdir(join(root, id), { mode: 0o700 });
  await writeFile(join(root, id, 'project.json'), JSON.stringify(value));
}

test('a one-member compound is a v17 project that saves, reloads and revision-checks through the existing store paths', async () => {
  await fixture(async (store, root) => {
    const member = await record(store), id = compoundId;
    await publish(root, id, manifest(id, [pin(member)]));
    const project = await store.load(id);
    assert.equal(project.version, 17);
    assert.deepEqual(project.sources, [pin(member)]);
    assert.equal(project.assets, undefined);
    const clip = (await store.list()).find(value => value.id === id);
    assert.equal(clip?.compound, true); assert.equal(clip?.members, 1); assert.equal(clip?.bytes, 0); assert.equal(clip?.totalBytes, 0);
    const saved = await store.save(id, { ...project.edit, timeline }, 0);
    assert.equal(saved.version, 17); assert.equal(saved.revision, 1);
    assert.deepEqual(saved.sources, [pin(member)]);
    assert.deepEqual(saved.video, { width: 320, height: 180, fps: 30 });
    const reopened = new (await api()).RecordingProjectStore(root);
    assert.deepEqual((await reopened.load(id)).edit.timeline, timeline);
    const before = await readFile(join(root, id, 'project.json'));
    await assert.rejects(store.save(id, { ...saved.edit, timeline }, 0), /变化|重新|版本/);
    await assert.rejects(store.save(id, { ...saved.edit, timeline: { ...timeline, source: 'screen' } }, 1), /画面来源|成片/);
    await assert.rejects(store.save(id, { ...saved.edit, timeline: { ...timeline, cursor: { ...timeline.cursor, visible: true } } }, 1), /光标/);
    assert.deepEqual(await readFile(join(root, id, 'project.json')), before);
    assert.deepEqual(await readFile(join(root, member.id, 'master.webm')), Buffer.from(header));
    await assert.rejects(store.assetPath(id, 'master'), /复合|自有素材/);
    await reopened.remove(id);
    assert.equal((await store.load(member.id)).id, member.id);
  });
});

test('a compound manifest is strict about its pins, its own fields and the stored canvas version', async () => {
  const { parseRecordingProject } = await import('../src/shared/recording-project.ts');
  const { defaultRecordingComposition } = await import('../src/shared/recording-composition.ts');
  const source = { id: secondId, role: 'master', durationMs: 1000, bytes: 8, sha256: 'a'.repeat(64) };
  const valid = manifest(compoundId, [source]);
  const composition = { ...defaultRecordingComposition({ width: 320, height: 180 }), zooms: [{ start: 0, end: 500, scale: 2, transition: 0, x: 0.5, y: 0.5, follow: false }] };
  const music = { asset: { bytes: 8, sha256: 'a'.repeat(64), durationMs: 1000, name: 'tone.mp3' }, volume: 0.5, start: 0, offset: 0, fadeIn: 0, fadeOut: 0 };
  const audio = { volume: 1, muted: false, fadeIn: 0, fadeOut: 0, music };
  assert.equal(parseRecordingProject(valid).version, 17);
  const cinematic={...composition,zooms:composition.zooms.map(z=>({...z,cinematic:true}))};
  const mixed=parseRecordingProject({...valid,version:40,edit:{...valid.edit,timeline:{...timeline,audio,composition:cinematic}}});
  assert.equal(mixed.edit.timeline?.audio?.music?.asset.sha256,music.asset.sha256);
  assert.equal(mixed.edit.timeline?.composition?.zooms[0].cinematic,true);
  const assets = { master: { bytes: 8, sha256: source.sha256 }, screen: { bytes: 8, sha256: source.sha256 } };
  const cases: [string, unknown, RegExp][] = [
    ['a v16 manifest cannot carry sources', { ...valid, version: 16 }, /版本/],
    ['one member still needs v17', { ...valid, version: 1 }, /版本/],
    ['a single project cannot claim v17', { ...valid, sources: undefined, assets, version: 17 }, /版本/],
    ['no member list', { ...valid, sources: [] }, /至少一个成员/],
    ['own media files', { ...valid, assets }, /自有素材/],
    ['own event stream', { ...valid, events: [{ at: 0, type: 'zoom' }] }, /事件/],
    ['own independent cursor', { ...valid, cursorCapture: 'independent' }, /独立光标|光标/],
    ['duration not the member sum', { ...valid, durationMs: 900, edit: { ...valid.edit, trim: { start: 0, end: 900 } } }, /时长/],
    ['the same member twice', { ...valid, sources: [source, source], durationMs: 2000, edit: { ...valid.edit, trim: { start: 0, end: 2000 } } }, /重复/],
    ['a camera track as a clip', { ...valid, sources: [{ ...source, role: 'camera' }] }, /合成成片|屏幕素材/],
    ['an unknown pin field', { ...valid, sources: [{ ...source, offset: 0 }] }, /字段/],
    ['a malformed member id', { ...valid, sources: [{ ...source, id: '../../outside' }] }, /标识/],
    ['a sub-minimal asset size', { ...valid, sources: [{ ...source, bytes: 3 }] }, /数值/],
    ['an uppercase digest', { ...valid, sources: [{ ...source, sha256: 'A'.repeat(64) }] }, /校验值/],
    ['a reference to itself', { ...valid, sources: [{ ...source, id: compoundId }] }, /自身/],
    ['a camera layer without a camera asset', { ...valid, edit: { ...valid.edit, effects: { ...compoundEffects, camera: true } } }, /摄像头|增强图层/],
    ['a screen source at the compound level', { ...valid, edit: { ...valid.edit, timeline: { ...timeline, source: 'screen' } } }, /画面来源|成片/],
    ['non-cinematic keyframes on a compound timeline', { ...valid, edit: { ...valid.edit, timeline: { ...timeline, composition } } }, /固定焦点/],
    ['invalid music on a compound timeline', { ...valid, edit: { ...valid.edit, timeline: { ...timeline, audio: {...audio,music:{...music,volume:3}} } } }, /数值/],
  ];
  for (const [label, value, pattern] of cases) assert.throws(() => parseRecordingProject(value), pattern, label);
  assert.equal(parseRecordingProject({ ...valid, edit: { ...valid.edit, timeline } }).version, 17, 'a compound timeline stays v17');
});

test('a two-member compound keeps the pinned order, sums member durations and saves across the join', async () => {
  await fixture(async (store, root) => {
    const first = await record(store, 1000), second = await record(store, 1500), id = secondId;
    const sources = [pin(first, 'master'), pin(second, 'screen')];
    await publish(root, id, manifest(id, sources));
    const project = await store.load(id);
    assert.equal(project.durationMs, 2500);
    assert.deepEqual(project.sources, sources);
    const joined = { ...timeline, segments: [{ start: 0, end: 1000 }, { start: 2000, end: 2500 }] };
    const saved = await store.save(id, { ...project.edit, timeline: joined }, 0);
    assert.equal(saved.version, 17);
    assert.deepEqual(saved.sources, sources);
    assert.deepEqual(saved.edit.timeline?.segments, joined.segments);
  });
});

test('compound members are pinned by identity and content, and a broken pin fails closed without hiding or overwriting the compound', async () => {
  await fixture(async (store, root) => {
    const member = await record(store), id = compoundId;
    await publish(root, id, manifest(id, [pin(member)]));
    const project = await store.load(id);
    const saved = await store.save(id, { ...project.edit, timeline }, 0);
    assert.equal(saved.revision, 1);

    await writeFile(join(root, member.id, 'master.webm'), new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 9, 9, 9, 9]));
    await assert.rejects(store.load(id), new RegExp(`合并成员 ${member.id}.*内容`));
    await writeFile(join(root, member.id, 'master.webm'), header);

    const tampered = JSON.parse(await readFile(join(root, member.id, 'project.json'), 'utf8'));
    tampered.assets.master.sha256 = 'b'.repeat(64);
    await writeFile(join(root, member.id, 'project.json'), JSON.stringify(tampered));
    await assert.rejects(store.load(id), new RegExp(`合并成员 ${member.id}.*校验值`));
    await writeFile(join(root, member.id, 'project.json'), JSON.stringify(member));

    await rm(join(root, member.id), { recursive: true });
    await assert.rejects(store.load(id), new RegExp(`合并成员 ${member.id}`));
    assert.ok((await store.list()).some(clip => clip.id === id), 'a broken compound stays visible in history');
    const before = await readFile(join(root, id, 'project.json'));
    await assert.rejects(store.save(id, { ...saved.edit, timeline }, 1), new RegExp(`合并成员 ${member.id}`));
    assert.deepEqual(await readFile(join(root, id, 'project.json')), before);
    await store.remove(id);
    assert.deepEqual(await store.list(), []);
  });
});

test('merge authoring pins members in draft order, takes the first member canvas and leaves every original untouched', async () => {
  await fixture(async (store, root) => {
    const wide = await record(store, 1000, { ...setup, width: 640, height: 360, fps: 60 }), narrow = await record(store, 1500);
    const before = { wide: await readFile(join(root, wide.id, 'project.json')), narrow: await readFile(join(root, narrow.id, 'project.json')) };
    const clip = await store.merge([narrow.id, wide.id]);
    assert.equal(clip.compound, true); assert.equal(clip.members, 2);
    assert.equal(clip.bytes, 0); assert.equal(clip.totalBytes, 0);
    assert.equal(clip.durationMs, 2500);
    const project = await store.load(clip.id);
    assert.equal(project.version, 17);
    assert.equal(project.revision, 0);
    assert.equal(project.durationMs, 2500);
    assert.deepEqual(project.video, { width: 320, height: 180, fps: 30 }, 'the first draft member fixes the canvas');
    assert.deepEqual(project.sources, [pin(narrow), pin(wide)]);
    assert.equal(project.assets, undefined);
    assert.deepEqual(project.events, []);
    assert.equal(project.edit.timeline, undefined);
    assert.equal(existsSync(join(root, clip.id, 'master.webm')), false, 'a compound copies no member media');
    const listed = (await store.list()).find(value => value.id === clip.id);
    assert.equal(listed?.compound, true); assert.equal(listed?.members, 2);
    assert.deepEqual(await readFile(join(root, wide.id, 'project.json')), before.wide);
    assert.deepEqual(await readFile(join(root, narrow.id, 'project.json')), before.narrow);
    assert.deepEqual(await readFile(join(root, narrow.id, 'master.webm')), Buffer.from(header));
    await store.remove(clip.id);
    assert.equal((await store.load(wide.id)).id, wide.id);
    assert.equal((await store.load(narrow.id)).id, narrow.id);
    assert.equal((await store.list()).filter(value => value.compound).length, 0);
  });
});

test('merge authoring rejects empty, duplicate, nested, missing, overlong and over-count member lists without leaving a project behind', async () => {
  await fixture(async (store) => {
    const member = await record(store);
    await assert.rejects(store.merge([]), /1–16|至少/);
    await assert.rejects(store.merge([member.id, member.id]), /重复/);
    const inner = await store.merge([member.id]);
    await assert.rejects(store.merge([inner.id]), /本身就是合并项目/);
    await assert.rejects(store.merge(['../../outside']), /标识/);
    await assert.rejects(store.merge(['99999999-9999-4999-8999-999999999999']), /不存在/);
    const long = await record(store, 16 * 60 * 1000), otherLong = await record(store, 16 * 60 * 1000);
    await assert.rejects(store.merge([long.id, otherLong.id]), /30 分钟/);
    const many: string[] = [];
    for (let index = 0; index < 17; index++) many.push((await record(store)).id);
    await assert.rejects(store.merge(many), /1–16/);
    const sixteen = await store.merge(many.slice(0, 16));
    assert.equal(sixteen.members, 16);
    assert.equal(sixteen.durationMs, 16000);
    assert.equal((await store.list()).filter(value => value.compound).length, 2);
    assert.equal((await store.list()).length, 22);
    await assert.rejects(store.merge([...many.slice(0, 16), inner.id]), /1–16|合并项目/);
  });
});

test('a compound cannot pin another compound or a member whose recorded duration no longer matches its pin', async () => {
  await fixture(async (store, root) => {
    const member = await record(store), nested = '33333333-3333-4333-8333-333333333333';
    await publish(root, nested, manifest(nested, [pin(member)]));
    const inner = await store.load(nested);
    const outer = '44444444-4444-4444-8444-444444444444';
    await publish(root, outer, manifest(outer, [{ id: inner.id, role: 'master', durationMs: inner.durationMs, bytes: 8, sha256: 'c'.repeat(64) }]));
    await assert.rejects(store.load(outer), new RegExp(`合并成员 ${nested}.*复合项目`));
    const drifted = '55555555-5555-4555-8555-555555555555';
    await publish(root, drifted, manifest(drifted, [{ ...pin(member), durationMs: 999 }]));
    await assert.rejects(store.load(drifted), new RegExp(`合并成员 ${member.id}.*时长`));
  });
});
