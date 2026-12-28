import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  autoCheckIntervalMs, defaultUpdatePreferences, dueForAutoCheck, parseCheckedAt, parseUpdatePreferences, releaseNotesText,
} from '../src/shared/updates.ts';

async function storage(root: string) {
  const path = new URL('../electron/update-preferences.ts', import.meta.url);
  assert.ok(existsSync(path), 'update preference store is missing');
  const { UpdatePreferenceStore } = await import(path.href);
  return new UpdatePreferenceStore(root);
}
const on = { autoCheck: true, autoDownload: true };
const off = { autoCheck: false, autoDownload: false };
const file = (root: string) => join(root, 'update-preferences.json');

test('update defaults check and download once a day, and a caller cannot mutate them', () => {
  assert.deepEqual(defaultUpdatePreferences(), on);
  assert.equal(autoCheckIntervalMs, 24 * 60 * 60 * 1000);
  const defaults = defaultUpdatePreferences();
  defaults.autoCheck = false;
  assert.deepEqual(defaultUpdatePreferences(), on);
});

test('update switches accept exactly two booleans and refuse anything a damaged file could hold', () => {
  assert.deepEqual(parseUpdatePreferences(on), on);
  assert.deepEqual(parseUpdatePreferences(off), off);
  assert.deepEqual(parseUpdatePreferences({ autoCheck: false, autoDownload: true }), { autoCheck: false, autoDownload: true });
  for (const value of [undefined, null, [], true, 1, 'auto', {}, { autoCheck: true }, { autoDownload: false },
    { ...on, feed: 'https://example.com' }]) {
    assert.throws(() => parseUpdatePreferences(value), /更新设置格式无效/);
  }
  for (const value of [null, undefined, 0, 1, 'true', 'false', [], {}]) {
    assert.throws(() => parseUpdatePreferences({ autoCheck: value, autoDownload: true }), /更新设置必须为开或关/);
    assert.throws(() => parseUpdatePreferences({ autoCheck: true, autoDownload: value }), /更新设置必须为开或关/);
  }
  // The parse returns its own object, so a later edit of the input cannot reach the stored value.
  const input = { ...on };
  const parsed = parseUpdatePreferences(input);
  input.autoDownload = false;
  assert.deepEqual(parsed, on);
});

test('a check timestamp is either absent or a real date, never a number or free text', () => {
  assert.equal(parseCheckedAt(undefined), undefined);
  const at = '2026-11-08T09:41:00.000Z';
  assert.equal(parseCheckedAt(at), at);
  for (const value of [null, '', 'yesterday', '2026-13-45', 0, Date.now(), {}, []]) {
    assert.throws(() => parseCheckedAt(value), /更新检查时间无效/);
  }
});

test('the daily launch check is exact at the boundary and never runs when the user turned it off', () => {
  const now = Date.parse('2026-11-08T12:00:00.000Z');
  const at = (offset: number) => new Date(now - offset).toISOString();
  assert.equal(dueForAutoCheck(on, undefined, now), true, 'a fresh install checks on its first launch');
  assert.equal(dueForAutoCheck(on, 'not a date', now), true, 'a damaged timestamp cannot silence the check forever');
  assert.equal(dueForAutoCheck(on, at(autoCheckIntervalMs), now), true);
  assert.equal(dueForAutoCheck(on, at(autoCheckIntervalMs - 1), now), false);
  assert.equal(dueForAutoCheck(on, at(0), now), false);
  assert.equal(dueForAutoCheck(on, at(-60_000), now), false, 'a clock that moved backwards does not force a check');
  for (const checkedAt of [undefined, at(autoCheckIntervalMs * 30)]) {
    assert.equal(dueForAutoCheck(off, checkedAt, now), false);
    assert.equal(dueForAutoCheck({ autoCheck: false, autoDownload: true }, checkedAt, now), false);
  }
});

test('release notes arrive as text or a note list, and neither blanks the panel nor runs without a bound', () => {
  assert.equal(releaseNotesText('  修复录屏  \n'), '修复录屏');
  assert.equal(releaseNotesText([{ version: '1.0.1', note: ' First ' }, { note: 'Second' }]), 'First\nSecond');
  assert.equal(releaseNotesText(['One', ' ', '', null, 42, { note: 'Two' }, { other: 'x' }, undefined]), 'One\nTwo');
  for (const value of [undefined, null, 42, {}, true, [], [null, 7, { note: null }]]) {
    assert.equal(releaseNotesText(value), '');
  }
  assert.equal(releaseNotesText('x'.repeat(9000)).length, 4000);
  assert.equal(releaseNotesText([{ note: 'y'.repeat(9000) }]).length, 4000);
});

test('update preferences persist atomically with private bytes and keep the last check across a save', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-update-prefs-'));
  try {
    const store = await storage(root);
    assert.deepEqual(await store.get(), { preferences: on });
    assert.deepEqual(await readdir(root), [], 'a fresh install writes nothing until a choice is made');
    await store.save(off);
    const at = new Date('2026-11-08T09:41:00.000Z');
    assert.deepEqual(await store.markChecked(at), { preferences: off, lastCheckedAt: at.toISOString() });
    await store.save({ autoCheck: true, autoDownload: false });
    assert.deepEqual(await store.get(), { preferences: { autoCheck: true, autoDownload: false }, lastCheckedAt: at.toISOString() });
    const reopened = await storage(root);
    assert.deepEqual(await reopened.get(), { preferences: { autoCheck: true, autoDownload: false }, lastCheckedAt: at.toISOString() });
    assert.deepEqual(JSON.parse(await readFile(file(root), 'utf8')), {
      version: 1, preferences: { autoCheck: true, autoDownload: false }, lastCheckedAt: at.toISOString(),
    });
    assert.equal((await stat(file(root))).mode & 0o777, 0o600);
    assert.deepEqual(await readdir(root), ['update-preferences.json']);
    // The daily check reads the same timestamp the store wrote, so a restart inside a day stays quiet.
    const settings = await reopened.get();
    assert.equal(dueForAutoCheck(settings.preferences, settings.lastCheckedAt, at.getTime() + 60_000), false);
    assert.equal(dueForAutoCheck(settings.preferences, settings.lastCheckedAt, at.getTime() + autoCheckIntervalMs), true);
    const copy = await store.get();
    copy.preferences.autoDownload = true;
    copy.lastCheckedAt = '2020-01-01T00:00:00.000Z';
    assert.deepEqual((await store.get()).preferences, { autoCheck: true, autoDownload: false });
    assert.equal((await store.get()).lastCheckedAt, at.toISOString());
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a failed update write keeps the previous bytes and the queue still accepts the next choice', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-update-atomic-'));
  try {
    const store = await storage(root);
    await store.save(on);
    const before = await readFile(file(root));
    await rm(file(root));
    await mkdir(file(root));
    await assert.rejects(store.save(off));
    assert.deepEqual((await store.get()).preferences, on, 'memory keeps the last good choice');
    assert.deepEqual(await readdir(root), ['update-preferences.json'], 'the temporary file is cleaned up');
    await rm(file(root), { recursive: true });
    await writeFile(file(root), before);
    await store.save(off);
    assert.deepEqual((await (await storage(root)).get()).preferences, off);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a damaged, newer, oversized or unexpected update file fails closed instead of resetting the choice', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-update-corrupt-'));
  try {
    const store = await storage(root);
    await store.save(off);
    await store.markChecked(new Date('2026-11-08T09:41:00.000Z'));
    const good = await readFile(file(root), 'utf8');
    const broken = [
      '{bad',
      '[]',
      'null',
      JSON.stringify({ version: 2, preferences: off }),
      JSON.stringify({ version: 1 }),
      JSON.stringify({ version: 1, preferences: off, feed: 'https://example.com' }),
      JSON.stringify({ version: 1, preferences: { autoCheck: 'yes', autoDownload: false } }),
      JSON.stringify({ version: 1, preferences: off, lastCheckedAt: 'yesterday' }),
      JSON.stringify({ version: 1, preferences: off, lastCheckedAt: 1_767_225_600_000 }),
      JSON.stringify({ version: 1, preferences: off, padding: ' '.repeat(4096) }),
    ];
    for (const value of broken) {
      await writeFile(file(root), value);
      const corrupt = await storage(root);
      await assert.rejects(corrupt.get(), /更新/);
      await assert.rejects(corrupt.save(on), /更新/);
      await assert.rejects(corrupt.markChecked(), /更新/);
      assert.equal(await readFile(file(root), 'utf8'), value, 'a rejected file is never rewritten');
    }
    await writeFile(file(root), good);
    assert.deepEqual((await (await storage(root)).get()).preferences, off);
  } finally { await rm(root, { recursive: true, force: true }); }
});
