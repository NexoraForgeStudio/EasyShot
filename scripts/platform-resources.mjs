import { existsSync } from 'node:fs';
import { access, cp, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export function ffmpegDirectory(project, platform = process.platform, arch = process.arch) {
  const base = join(project, 'vendor', 'ffmpeg');
  const isolated = join(base, `${platform}-${arch}`);
  // Older checkouts used one shared directory. Never fall back from a broken
  // isolated installation to an unrelated engine.
  return existsSync(isolated) ? isolated : base;
}

export function allowedResourceFiles(platform) {
  if (platform === 'win32') return {
    input: /^(?:easyshot-(?:win|ocr)\.exe|[^/]+\.dll|ocr-warmup\.png|build\.json)$/,
    ffmpeg: /^(?:ffmpeg\.exe|ffprobe\.exe|[^/]+\.dll|COPYING\.LGPLv2\.1|LICENSE\.md|libmp3lame-LICENSE|zlib-LICENSE|build\.json|configure\.txt|ffmpeg-[^/]+\.tar\.xz|lame-[^/]+\.tar\.gz|build-ffmpeg\.mjs)$/,
  };
  if (platform === 'darwin') return {
    input: /^(?:easyshot-(?:input|desktop|recording-screen|scroll-frames|ocr)|ocr-warmup\.png|build\.json)$/,
    ffmpeg: /^(?:ffmpeg|ffprobe|[^/]+\.dylib|build\.json|COPYING\.LGPLv2\.1|LICENSE\.md|libmp3lame-LICENSE|ffmpeg-[^/]+\.tar\.xz|lame-[^/]+\.tar\.gz|build-ffmpeg\.mjs)$/,
  };
  throw new Error(`Unsupported resource platform: ${platform}`);
}

// Both the staging step and the post-pack audit read this list, so a package can never omit the
// corresponding source or a third-party license that the build recipe recorded.
export function requiredResources(platform, metadata) {
  if (platform === 'win32') {
    const lame = metadata.lame;
    if (!lame?.version || !lame.shared) throw new Error('Windows FFmpeg metadata must name the LAME source version and shared library.');
    const zlib = metadata.zlib;
    if (!zlib?.version || !zlib.shared) throw new Error('Windows FFmpeg metadata must name the redistributed zlib version and DLL.');
    return {
      input: ['easyshot-win.exe', 'easyshot-ocr.exe', 'ocr-warmup.png'],
      ffmpeg: ['ffmpeg.exe', 'ffprobe.exe', 'COPYING.LGPLv2.1', 'LICENSE.md', 'libmp3lame-LICENSE', lame.shared, 'zlib-LICENSE', zlib.shared, `ffmpeg-${metadata.version}.tar.xz`, `lame-${lame.version}.tar.gz`],
    };
  }
  if (platform === 'darwin' && (metadata.lame?.shared !== 'libmp3lame.0.dylib' || metadata.lame.version !== '3.100')) {
    throw new Error('Rebuild macOS FFmpeg with bundled LAME using npm run build:ffmpeg.');
  }
  if (platform === 'darwin') return {
    input: ['easyshot-input', 'easyshot-desktop', 'easyshot-recording-screen', 'easyshot-scroll-frames', 'easyshot-ocr', 'ocr-warmup.png'],
    ffmpeg: ['ffmpeg', 'ffprobe', 'libmp3lame.0.dylib', 'lame-3.100.tar.gz', 'COPYING.LGPLv2.1', 'LICENSE.md', 'libmp3lame-LICENSE', `ffmpeg-${metadata.version}.tar.xz`],
  };
  throw new Error(`Unsupported resource platform: ${platform}`);
}

// A prebuilt drop leaves only a boolean; a source build leaves the recipe, the sources and the licenses.
// Refuse the former outright and verify that the latter still match their recorded checksums.
export async function verifyBuildEvidence(directory, metadata, platform) {
  if (metadata.developmentOnly) throw new Error('Windows FFmpeg is development-only. Review corresponding-source/license distribution obligations before packaging.');
  if (!Array.isArray(metadata.configure) || !metadata.configure.length) throw new Error('FFmpeg metadata must record the configure flags that produced the shipped binary.');
  if (metadata.configure.some(flag => /^--enable-(?:gpl|nonfree)$/.test(flag))) throw new Error('Refusing GPL/nonfree FFmpeg build flags.');
  for (const file of requiredResources(platform, metadata).ffmpeg) await access(join(directory, file));
  const archives = requiredResources(platform, metadata).ffmpeg.filter(name => /\.tar\.(gz|xz)$/.test(name));
  if (metadata.sources?.length !== archives.length || !archives.every(file => metadata.sources.some(src => src.file === file))) {
    throw new Error('Missing source checksum records for FFmpeg or LAME.');
  }
  for (const source of metadata.sources) {
    const digest = createHash('sha256').update(await readFile(join(directory, source.file))).digest('hex');
    if (digest !== source.sha256) throw new Error(`${source.file} does not match the checksum recorded in build.json.`);
  }
}

export async function prepareFfmpegResources(project, platform = process.platform, arch = process.arch) {
  const allowed = allowedResourceFiles(platform).ffmpeg;
  if (!['x64', 'arm64'].includes(arch)) throw new Error(`Unsupported resource architecture: ${arch}`);
  const source = ffmpegDirectory(project, platform, arch);
  const metadata = JSON.parse(await readFile(join(source, 'build.json'), 'utf8'));
  if (metadata.platform !== platform || metadata.arch !== arch) {
    throw new Error(`FFmpeg does not match ${platform}/${arch}; install the target engine first.`);
  }
  const required = requiredResources(platform, metadata).ffmpeg;
  for (const file of required) await access(join(source, file));
  const destination = join(project, 'vendor', 'ffmpeg', `${platform}-${arch}`);
  if (source === destination) return destination;
  const entries = await readdir(source, { withFileTypes: true });
  // Stage beside the destination, then rename atomically. An interrupted copy
  // must never shadow a usable legacy installation.
  const staging = await mkdtemp(join(source, `.prepare-${platform}-${arch}-`));
  try {
    for (const entry of entries) {
      if (!entry.isFile() || !allowed.test(entry.name)) continue;
      await cp(join(source, entry.name), join(staging, entry.name), { dereference: true });
    }
    for (const file of [...required, 'build.json']) await access(join(staging, file));
    await rename(staging, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return destination;
}
