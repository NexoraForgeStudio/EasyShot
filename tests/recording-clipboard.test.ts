import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { copyRecordingFile } from '../electron/recording-clipboard.ts';
import { nativeHelperPath } from '../electron/native-platform.ts';

test('recording file copy dispatches only existing video paths to the requested platform', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-clipboard-test-'));
  try {
    const file = join(root, '录屏 with spaces.WEBM');
    await writeFile(file, 'fixture');
    const calls: string[] = [];
    const writers = { mac: async () => { calls.push('mac'); }, windows: async () => { calls.push('win'); } };
    await copyRecordingFile(file, 'win32', writers);
    await copyRecordingFile(file, 'darwin', writers);
    assert.deepEqual(calls, ['win', 'mac']);
    await assert.rejects(copyRecordingFile(file, 'linux', writers), /不支持/);
    for (const invalid of ['relative.webm', file + '\0', join(root, 'file.txt')]) {
      await assert.rejects(copyRecordingFile(invalid, 'win32', writers), /无效/);
    }
    await assert.rejects(copyRecordingFile(join(root, 'missing.webm'), 'win32', writers), /ENOENT/);
    assert.equal(calls.length, 2);
    await assert.rejects(copyRecordingFile(file, 'win32', {
      ...writers, windows: async () => { throw new Error('clipboard busy'); },
    }), /clipboard busy/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Windows native clipboard self-test checks Unicode DROPFILES without changing clipboard', { skip: process.platform !== 'win32' }, async () => {
  const { stdout } = await promisify(execFile)(nativeHelperPath(resolve('vendor'), false, 'desktop'), ['--clipboard-self-test'], { windowsHide: true });
  assert.deepEqual(JSON.parse(stdout), { valid: true, unicode: true, doubleNull: true });
});
