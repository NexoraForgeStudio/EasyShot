import { buildNotices } from './build-notices.mjs';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Arch } from 'electron-builder';
import checkFfmpeg from './check-ffmpeg.mjs';
import { prepareFfmpegResources } from './platform-resources.mjs';

export default async function checkPackage(context) {
  // Keep the existing architecture and corresponding-source/license release guard.
  await checkFfmpeg(context);
  const platform = context.electronPlatformName, arch = Arch[context.arch];
  await buildNotices(context.packager.projectDir, platform);
  await prepareFfmpegResources(context.packager.projectDir, platform, arch);
  const root = join(context.packager.projectDir, 'vendor', 'input', `${platform}-${arch}`);
  const metadata = JSON.parse(await readFile(join(root, 'build.json'), 'utf8'));
  if (metadata.platform !== platform || metadata.arch !== arch) throw new Error('Native helpers do not match the package target.');
  const helpers = platform === 'win32' ? ['easyshot-win.exe', 'easyshot-ocr.exe']
    : ['easyshot-input', 'easyshot-desktop', 'easyshot-recording-screen', 'easyshot-scroll-frames', 'easyshot-ocr'];
  for (const helper of helpers) await access(join(root, helper));
}
