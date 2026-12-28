import { verifyMacMedia } from './check-mac-media.mjs';
import { access, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { allowedResourceFiles, requiredResources, verifyBuildEvidence } from './platform-resources.mjs';

export async function verifyPlatformResources(resources, platform, arch) {
  const { input: expectedInput, ffmpeg: expectedFfmpeg } = allowedResourceFiles(platform);
  // Only the FFmpeg record names LAME/zlib and the pinned sources; the input-helper record describes a
  // different artifact and must still be checked for target identity on its own.
  const ffmpegMetadata = JSON.parse(await readFile(join(resources, 'ffmpeg', 'build.json'), 'utf8'));
  for (const [directory, allowed] of [['input', expectedInput], ['ffmpeg', expectedFfmpeg]]) {
    const root = join(resources, directory);
    for (const file of await readdir(root, { withFileTypes: true })) {
      if (!file.isFile() || !allowed.test(file.name)) throw new Error(`Unexpected ${platform} resource: ${directory}/${file.name}`);
    }
    const metadata = JSON.parse(await readFile(join(root, 'build.json'), 'utf8'));
    if (metadata.platform !== platform || metadata.arch !== arch) throw new Error(`${directory} metadata does not match ${platform}/${arch}.`);
    for (const file of requiredResources(platform, ffmpegMetadata)[directory === 'input' ? 'input' : 'ffmpeg']) await access(join(root, file));
  }
}

export function rejectBundledModels(entries) {
  for (const entry of entries) {
    const path = entry.replaceAll('\\', '/');
    if (/\.(safetensors|pt|pth|onnx|gguf|ckpt)$/i.test(path) ||
        /(^|\/)(\.venv|site-packages|__pycache__|\.ollama|qwen-torch|speech_tokenizer|pyvenv\.cfg|pytorch_model\.bin|python(?:3(?:\.\d+)?)?(?:\.exe)?)(\/|$)/i.test(path)) {
      throw new Error('Offline runtime or model in application package: '+path);
    }
  }
}

export function verifyArchiveEntries(entries, platform) {
  allowedResourceFiles(platform); // Reject unsupported targets.
  rejectBundledModels(entries);
  for (const entry of entries) {
    const path = entry.replaceAll('\\', '/').replace(/^\/+/, '');
    const foreign = platform === 'win32'
      ? /(?:^|\/)darwin-[^/]+(?:\/|$)|\.(?:dylib|icns)$/i
      : /(?:^|\/)win32-[^/]+(?:\/|$)|\.(?:exe|dll)$/i;
    if (foreign.test(path) || /^(?:native|vendor|scripts)\//.test(path) || /\.(?:swift|cs|csproj|pdb)$/i.test(path)) {
      throw new Error(`Unexpected ${platform} application archive entry: ${path}`);
    }
  }
}

export default async function afterPack(context) {
  const { Arch } = await import('electron-builder');
  const resources = context.electronPlatformName === 'darwin'
    ? join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
    : join(context.appOutDir, 'resources');
  rejectBundledModels(await readdir(resources,{recursive:true}));
  await verifyPlatformResources(resources, context.electronPlatformName, Arch[context.arch]);
  const engine = join(resources, 'ffmpeg');
  const platform = context.electronPlatformName;
  await verifyBuildEvidence(engine, JSON.parse(await readFile(join(engine, 'build.json'), 'utf8')), platform);
  await access(join(engine, 'build-ffmpeg.mjs'));
  if (platform === 'darwin') verifyMacMedia(engine);
  for (const name of ['EasyShot-GPL-3.0.txt', 'npm-notices.txt', 'LICENSES.chromium.html', 'Electron-LICENSE.txt', 'Zint-BSD-3-Clause.txt', 'ZXing-Apache-2.0.txt', 'ZXingWasm-Apache-2.0.txt', 'lazy-val-MIT.txt', 'Phosphor-MIT.txt', 'Pico-MIT.txt', 'THIRD_PARTY.md']) {
    await access(join(resources, 'licenses', name));
  }
  const { listPackage } = await import('@electron/asar');
  verifyArchiveEntries(listPackage(join(resources, 'app.asar')), context.electronPlatformName);
}
