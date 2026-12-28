import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MediaConverter } from '../electron/conversion.ts';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ffmpegResourcePath } from '../electron/native-platform.ts';

test('Windows setup builds the LGPL engine from pinned sources and retains distribution evidence', async () => {
  const recipe = await readFile('scripts/build-ffmpeg.mjs', 'utf8');
  const setup = await readFile('scripts/setup-windows.mjs', 'utf8');
  const evidence = await readFile('scripts/platform-resources.mjs', 'utf8');
  const check = await readFile('scripts/check-ffmpeg.mjs', 'utf8');
  for (const pin of [
    // The recipe derives archive names from these pinned constants, so pin the constants themselves.
    "version = '8.1.2'", '464beb5e7bf0c311e68b45ae2f04e9cc2af88851abb4082231742a74d97b524c',
    "lameVersion = '3.100'", 'ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e',
  ]) assert.ok(recipe.includes(pin), `the recipe must pin ${pin}`);
  assert.match(recipe, /--enable-mediafoundation/);
  assert.match(recipe, /h264_mf/);
  assert.match(recipe, /--enable-shared/);
  assert.match(recipe, /--enable-w32threads/);
  assert.match(recipe, /libmp3lame-0\.dll/);
  assert.match(recipe, /libz-1\.dll/);
  assert.match(setup, /build-ffmpeg/);
  assert.doesNotMatch(setup, /lgpl-shared|developmentOnly: true/);
  assert.match(evidence, /developmentOnly/);
  assert.match(evidence, /metadata\.sources/);
  assert.match(check, /h264_mf/);
});

test('Windows converter produces H.264 MP4 using the installed LGPL engine', { skip: process.platform !== 'win32' }, async () => {
  const work = await mkdtemp(join(tmpdir(), 'easyshot-windows-export-'));
  const engine = ffmpegResourcePath(resolve('vendor'), false);
  const binary = join(engine, 'ffmpeg.exe');
  try {
    const output = join(work, 'output.mp4');
    await new MediaConverter(binary).convert(resolve('tests/fixtures/conversion.webm'), output, { format: 'mp4' }, 1000, () => {});
    assert.ok((await stat(output)).size > 0);
    const { stdout } = await promisify(execFile)(join(engine, 'ffprobe.exe'), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', output]);
    assert.equal(stdout.trim(), 'h264');
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
