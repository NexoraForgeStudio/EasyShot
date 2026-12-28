import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { packageTarget } from '../scripts/package-platform.mjs';
import { ffmpegDirectory, prepareFfmpegResources, verifyBuildEvidence } from '../scripts/platform-resources.mjs';
import { verifyArchiveEntries, verifyPlatformResources } from '../scripts/check-package-resources.mjs';

const metadataFor = (platform: string, arch = 'x64') => platform === 'win32'
  ? { platform, arch, version: '8.1.2', lame: { version: '3.100', sha256: '0'.repeat(64), shared: 'libmp3lame-0.dll' },
      zlib: { version: '1.3.1', shared: 'libz-1.dll' } }
  : { platform, arch, version: '8.1.2', lame: { version: '3.100', shared: 'libmp3lame.0.dylib' } };

async function fixture(platform: string, arch = 'x64') {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-resources-test-'));
  const files = platform === 'win32'
    ? { input: ['easyshot-win.exe', 'easyshot-ocr.exe', 'ocr-warmup.png', 'runtime.dll'],
      ffmpeg: ['ffmpeg.exe', 'ffprobe.exe', 'avcodec.dll', 'libmp3lame-0.dll', 'libz-1.dll', 'COPYING.LGPLv2.1', 'LICENSE.md', 'libmp3lame-LICENSE', 'zlib-LICENSE', 'ffmpeg-8.1.2.tar.xz', 'lame-3.100.tar.gz'] }
    : { input: ['easyshot-input', 'easyshot-desktop', 'easyshot-recording-screen', 'easyshot-scroll-frames', 'easyshot-ocr', 'ocr-warmup.png'],
      ffmpeg: ['ffmpeg', 'ffprobe', 'libavcodec.dylib', 'libmp3lame.0.dylib', 'lame-3.100.tar.gz', 'COPYING.LGPLv2.1', 'LICENSE.md', 'libmp3lame-LICENSE', 'ffmpeg-8.1.2.tar.xz'] };
  for (const [directory, names] of Object.entries(files)) {
    await mkdir(join(root, directory));
    for (const name of names) await writeFile(join(root, directory, name), 'fixture');
    // The input-helper record is a different artifact and deliberately lacks the engine's LAME/zlib details.
    await writeFile(join(root, directory, 'build.json'), JSON.stringify(directory === 'input'
      ? { platform, arch }
      : metadataFor(platform, arch)));
  }
  return root;
}

test('packaging targets are host-specific and outputs cannot overwrite the other platform', () => {
  assert.deepEqual(packageTarget([], 'win32'), { platform: 'win', directory: false, output: 'release/win' });
  assert.deepEqual(packageTarget(['mac', '--dir'], 'darwin'), { platform: 'mac', directory: true, output: 'release/mac' });
  assert.throws(() => packageTarget(['mac'], 'win32'), /host/);
  assert.throws(() => packageTarget(['win'], 'darwin'), /host/);
  assert.throws(() => packageTarget(['win', '--unknown'], 'win32'), /Unsupported/);
  assert.throws(() => packageTarget([], 'linux'), /supported/);
});

for (const platform of ['win32', 'darwin']) {
  test(`${platform} resources require correct architecture, complete runtime and licenses`, async () => {
    const root = await fixture(platform);
    try {
      await verifyPlatformResources(root, platform, 'x64');
      await assert.rejects(verifyPlatformResources(root, platform, 'arm64'), /metadata/);
      await rm(join(root, 'ffmpeg', 'COPYING.LGPLv2.1'));
      await assert.rejects(verifyPlatformResources(root, platform, 'x64'), /ENOENT/);
      await writeFile(join(root, 'ffmpeg', 'COPYING.LGPLv2.1'), 'fixture');
      // The warm-up card is baked into the helper directory and the app reads it at launch.
      await rm(join(root, 'input', 'ocr-warmup.png'));
      await assert.rejects(verifyPlatformResources(root, platform, 'x64'), /ENOENT/);
      await writeFile(join(root, 'input', 'ocr-warmup.png'), 'fixture');
      const source = platform === 'win32' ? 'lame-3.100.tar.gz' : 'ffmpeg-8.1.2.tar.xz';
      await rm(join(root, 'ffmpeg', source));
      await assert.rejects(verifyPlatformResources(root, platform, 'x64'), /ENOENT/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  test(`${platform} resources reject binaries and directories from the other platform`, async () => {
    const root = await fixture(platform);
    const foreign = platform === 'win32' ? 'ffmpeg' : 'ffmpeg.exe';
    try {
      await writeFile(join(root, 'ffmpeg', foreign), 'wrong platform');
      await assert.rejects(verifyPlatformResources(root, platform, 'x64'), /Unexpected/);
      await rm(join(root, 'ffmpeg', foreign));
      await mkdir(join(root, 'input', 'other-platform'));
      await assert.rejects(verifyPlatformResources(root, platform, 'x64'), /Unexpected/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
}

test('application archive excludes foreign native binaries and source trees but retains shared JS and WASM', () => {
  for (const platform of ['win32', 'darwin']) {
    assert.doesNotThrow(() => verifyArchiveEntries(['/dist/index.html', '/dist/assets/reader.wasm', '\\dist-electron\\electron\\native-platform.js'], platform));
    for (const path of ['/native/input.swift', '/vendor/input/build.json', '/scripts/build-input.mjs', '/dist/helper.cs']) {
      assert.throws(() => verifyArchiveEntries([path], platform), /Unexpected/);
    }
  }
  for (const path of ['/dist/foo.dylib', '/node_modules/foo/darwin-arm64/helper', '\\dist\\icon.icns']) {
    assert.throws(() => verifyArchiveEntries([path], 'win32'), /Unexpected/);
  }
  for (const path of ['/dist/foo.exe', '/dist/foo.dll', '/node_modules/foo/win32-x64/helper']) {
    assert.throws(() => verifyArchiveEntries([path], 'darwin'), /Unexpected/);
  }
});

test('legacy FFmpeg is migrated into a target-only directory without copying the other OS', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-engine-migration-'));
  try {
    const base = join(root, 'vendor', 'ffmpeg');
    await mkdir(base, { recursive: true });
    const windows = ['ffmpeg.exe', 'ffprobe.exe', 'avcodec.dll', 'libmp3lame-0.dll', 'libz-1.dll', 'COPYING.LGPLv2.1', 'LICENSE.md',
      'libmp3lame-LICENSE', 'zlib-LICENSE', 'ffmpeg-8.1.2.tar.xz', 'lame-3.100.tar.gz', 'configure.txt'];
    for (const name of [...windows, 'ffmpeg', 'libavcodec.dylib']) await writeFile(join(base, name), 'fixture');
    await writeFile(join(base, 'build.json'), JSON.stringify(metadataFor('win32')));
    assert.equal(ffmpegDirectory(root, 'win32', 'x64'), base);
    await assert.rejects(prepareFfmpegResources(root, 'darwin', 'x64'), /does not match/);
    const isolated = await prepareFfmpegResources(root, 'win32', 'x64');
    assert.equal(ffmpegDirectory(root, 'win32', 'x64'), isolated);
    assert.deepEqual((await readdir(isolated)).sort(), [...windows, 'build.json'].sort());
    assert.doesNotMatch(await readFile(join(isolated, 'build.json'), 'utf8'), /developmentOnly/);
    assert.equal(await prepareFfmpegResources(root, 'win32', 'x64'), isolated);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('shipped FFmpeg evidence requires a recorded recipe, sources matching their checksums and licenses', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-engine-evidence-'));
  try {
    const metadata = metadataFor('win32');
    const source = 'lame-3.100.tar.gz';
    for (const file of ['ffmpeg.exe', 'ffprobe.exe', 'libmp3lame-0.dll', 'libz-1.dll', 'COPYING.LGPLv2.1', 'LICENSE.md',
      'libmp3lame-LICENSE', 'zlib-LICENSE', 'ffmpeg-8.1.2.tar.xz', source]) await writeFile(join(root, file), file);
    const sha256 = (file: string) => createHash('sha256').update(file).digest('hex');
    const record = { ...metadata, configure: ['--disable-gpl', '--disable-nonfree'], sources: [
      { file: 'ffmpeg-8.1.2.tar.xz', sha256: sha256('ffmpeg-8.1.2.tar.xz') },
      { file: source, sha256: sha256(source) },
    ] };
    await verifyBuildEvidence(root, record, 'win32');
    await assert.rejects(verifyBuildEvidence(root, { ...record, developmentOnly: true }, 'win32'), /development-only/);
    await assert.rejects(verifyBuildEvidence(root, { ...metadata }, 'win32'), /configure/);
    await assert.rejects(verifyBuildEvidence(root, { ...record, configure: ['--enable-gpl'] }, 'win32'), /GPL/);
    await assert.rejects(verifyBuildEvidence(root, { ...record, sources: [{ file: source, sha256: '0'.repeat(64) }] }, 'win32'), /checksum/);
    await rm(join(root, source));
    await assert.rejects(verifyBuildEvidence(root, record, 'win32'), /ENOENT/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('builder configuration has no shared extraResources and excludes opposite-platform application assets', async () => {
  const { build } = JSON.parse(await readFile('package.json', 'utf8'));
  assert.equal(build.extraResources, undefined);
  assert.ok(build.mac.extraResources.some((entry: { from: string }) => entry.from === 'vendor/ffmpeg/darwin-${arch}'));
  const winFfmpeg = build.win.extraResources.find((entry: { from: string }) => entry.from === 'vendor/ffmpeg/win32-${arch}');
  assert.ok(winFfmpeg);
  for (const file of ['COPYING.LGPLv2.1', 'LICENSE.md', 'libmp3lame-LICENSE', 'zlib-LICENSE', 'lame-*.tar.gz', 'ffmpeg-*.tar.xz', 'configure.txt']) {
    assert.ok(winFfmpeg.filter.includes(file), `Windows package must carry ${file}`);
  }
  // electron-builder normalizes the top-level `files` array into one FileSet matcher, but appends a
  // platform `files` array of only negations to a separate default matcher; getMainFileMatchers then
  // sees a matcher containing only ignores and injects "**/*", packing the whole repository into
  // app.asar. Keep every include and exclusion in the single top-level list.
  assert.equal(build.mac.files, undefined);
  assert.equal(build.win.files, undefined);
  for (const pattern of ['dist/**', 'dist-electron/**', '!**/*.exe', '!**/*.dll', '!**/*.dylib', '!**/*.icns']) {
    assert.ok(build.files.includes(pattern), `the shared file list must carry ${pattern}`);
  }
  assert.equal(build.afterPack, 'scripts/check-package-resources.mjs');
});

test('local packages have no default update provider', async () => {
  const { build } = JSON.parse(await readFile('package.json', 'utf8'));
  // Explicit null prevents electron-builder from inferring a GitHub feed.
  assert.equal(build.publish, null);
  for (const target of [build, build.mac, build.win]) {
    assert.equal(target.publish ?? null, null);
    assert.ok(!JSON.stringify(target.extraResources ?? []).includes('app-update.yml'));
  }
});

test('macOS converters must use the adjacent shared encoder and only system frameworks', async () => {
  const { checkLinks } = await import('../scripts/check-mac-media.mjs');
  const output = 'ffmpeg:\n\t@loader_path/libmp3lame.0.dylib (compatibility version 1.0.0)\n\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0)';
  assert.doesNotThrow(() => checkLinks('ffmpeg', output));
  assert.throws(() => checkLinks('ffmpeg', output.replace('@loader_path', '/opt/homebrew/lib')), /external/);
  assert.throws(() => checkLinks('ffmpeg', 'ffmpeg:\n\t/usr/lib/libSystem.B.dylib'), /LAME/);
  assert.throws(() => checkLinks('ffprobe', output.replace('@loader_path', '/usr/local/lib')), /external/);
});

test('macOS staging rejects a missing encoder library or its source', async () => {
  for (const name of ['libmp3lame.0.dylib', 'lame-3.100.tar.gz']) {
    const root = await fixture('darwin');
    try {
      await rm(join(root, 'ffmpeg', name));
      await assert.rejects(verifyPlatformResources(root, 'darwin', 'x64'), /ENOENT/);
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});

test('both desktop archives reject optional voice runtimes and model weights',()=>{
  for(const platform of ['win32','darwin']){
    verifyArchiveEntries(['dist-electron/electron/studio-voice.js','dist/index.html'],platform);
    for(const path of ['dist/qwen/model.safetensors','dist/base.pt','dist/voice/pyvenv.cfg','dist/lib/site-packages/edge_tts','dist\\voice\\Scripts\\python.exe','dist/pytorch_model.bin','dist/voice/speech_tokenizer/config.json']){
      assert.throws(()=>verifyArchiveEntries([path],platform),/Offline runtime/);
    }
  }
});
