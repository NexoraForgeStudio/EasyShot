import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const exec = promisify(execFile);
if (!['darwin', 'win32'].includes(process.platform)) throw new Error('The source-build recipe supports macOS and Windows hosts only; native helpers cannot be cross-packaged.');
const version = '8.1.2';
const digest = '464beb5e7bf0c311e68b45ae2f04e9cc2af88851abb4082231742a74d97b524c';
// LAME 3.100 is the last upstream release and is LGPL-2.0; keep its source and license beside the DLL so the
// shared build can be relinked without hunting for the exact tarball.
const lameVersion = '3.100';
const lameDigest = 'ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e';
const destination = resolve(`vendor/ffmpeg/${process.platform}-${process.arch}`);
const work = await mkdtemp(join(tmpdir(), 'easyshot-ffmpeg-build-'));
await mkdir(destination, { recursive: true });

async function download(url, file) {
  // The release hosts drop slow connections; retry the whole request rather than leaving a truncated
  // archive that would fail the pinned checksum after a long build.
  await exec('curl', ['--fail', '--location', '--retry', '10', '--retry-all-errors', '--retry-delay', '3',
    '--connect-timeout', '30', '--show-error', '--silent', url, '-o', file]);
}
async function obtain(url, file, cacheName) {
  const cached = process.env.EASYSHOT_SOURCE_CACHE ? join(process.env.EASYSHOT_SOURCE_CACHE, cacheName) : '';
  if (cached) {
    try { await copyFile(cached, file); return; } catch { /* Fall through to the pinned URL. */ }
  }
  await download(url, file);
}
async function checksum(file) {
  return createHash('sha256').update(await readFile(file)).digest('hex');
}
function posix(path) {
  return path.replaceAll('\\', '/').replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`);
}

const filterFlag = '--enable-filter=pad,scale,fps,split,palettegen,paletteuse,aresample,format,aformat,anull,null,trim,atrim,setpts,asetpts,concat,overlay,drawbox,sendcmd,asplit,apad,tpad,anullsrc,anullsink,crop,alphamerge,setsar,volume,afade,fade,afftdn,amix,adelay,tmix,atempo,transpose,hflip,vflip,reverse,areverse,hue,colorchannelmixer,lut,colorkey,blend,gblur,unsharp';
const common = [
  '--disable-everything', '--disable-autodetect', '--disable-gpl', '--disable-nonfree',
  '--disable-doc', '--disable-debug', '--disable-network', '--enable-small',
  '--enable-ffmpeg', '--enable-ffprobe', '--enable-zlib',
  '--enable-protocol=file,pipe', '--enable-demuxer=matroska,mov,gif,image2,wav,mp3',
  '--enable-decoder=vp8,vp9,opus,vorbis,h264,aac,gif,png,pcm_s16le,pcm_s24le,pcm_f32le,mp3float',
  '--enable-parser=vp8,vp9,opus,vorbis,h264,aac,gif,mpegaudio',
  '--enable-libmp3lame',
  // `eq` and `boxblur` are GPL-only, so grading and smoothing are built from the
  // LGPL `lut` + `hue` + `colorchannelmixer` and `gblur` instead; enabling either
  // GPL filter would flip this whole binary to GPL.
  // `colorkey`, `blend`, `gblur` and `alphamerge` back picture keying, masking,
  // skin smoothing and sharpening without changing the license posture.
  filterFlag,
];

try {
  const archive = join(work, 'source.tar.xz');
  await obtain(`https://ffmpeg.org/releases/ffmpeg-${version}.tar.xz`, archive, `ffmpeg-${version}.tar.xz`);
  if (await checksum(archive) !== digest) throw new Error('FFmpeg source checksum mismatch');

  const lameArchive = join(work, `lame-${lameVersion}.tar.gz`);
  await obtain(`https://downloads.sourceforge.net/project/lame/lame/${lameVersion}/lame-${lameVersion}.tar.gz`, lameArchive, `lame-${lameVersion}.tar.gz`);
  if (await checksum(lameArchive) !== lameDigest) throw new Error('LAME source checksum mismatch');

  if (process.platform === 'darwin') {
    await exec('tar', ['-xf', archive, '-C', work]);
    const cwd = join(work, `ffmpeg-${version}`);
    const lameRoot = join(work, `lame-${lameVersion}`);
    const lamePrefix = join(work, 'lame-prefix');
    const shared = 'libmp3lame.0.dylib';
    await exec('tar', ['-xzf', lameArchive, '-C', work]);
    // LAME's export list includes a deprecated API disabled by its own headers.
    const symbols = join(lameRoot, 'include/libmp3lame.sym');
    await writeFile(symbols, (await readFile(symbols, 'utf8')).replace(/^(?:lame_init_old)?\r?\n/gm, ''));
    const build = process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
    const opts = { cwd: lameRoot, maxBuffer: 32 * 1024 * 1024 };
    await exec('./configure', [`--build=${build}`, `--prefix=${lamePrefix}`, '--enable-shared', '--disable-static', '--disable-frontend'], opts);
    await exec('make', ['-j6'], opts);
    await exec('make', ['install'], opts);
    const library = join(lamePrefix, 'lib', shared);
    await exec('install_name_tool', ['-id', `@loader_path/${shared}`, library]);
    await exec('codesign', ['--force', '--sign', '-', library]);
    const flags = [
      ...common,
      '--enable-videotoolbox', '--enable-audiotoolbox',
      '--enable-encoder=h264_videotoolbox,aac,gif,pcm_s16le,libmp3lame',
      '--enable-muxer=mp4,gif,null,wav,mp3',
      '--extra-cflags=-I../lame-prefix/include',
      '--extra-ldflags=-L../lame-prefix/lib',
      ...(process.arch === 'x64' ? ['--disable-x86asm'] : []),
    ];
    console.log(`Building FFmpeg ${version} (${process.arch}), LGPL-only, without nonfree components…`);
    const configured = await exec('./configure', flags, { cwd, maxBuffer: 4 * 1024 * 1024 });
    await writeFile(join(destination, 'configure.txt'), configured.stdout);
    await exec('make', ['-j6'], { cwd, maxBuffer: 24 * 1024 * 1024 });
    for (const file of ['ffmpeg', 'ffprobe', 'COPYING.LGPLv2.1', 'LICENSE.md']) {
      await copyFile(join(cwd, file), join(destination, file));
    }
    await copyFile(library, join(destination, shared));
    await copyFile(lameArchive, join(destination, `lame-${lameVersion}.tar.gz`));
    await copyFile(join(lameRoot, 'COPYING'), join(destination, 'libmp3lame-LICENSE'));
    await chmod(join(destination, 'ffmpeg'), 0o755);
    await chmod(join(destination, 'ffprobe'), 0o755);
    await copyFile(archive, join(destination, `ffmpeg-${version}.tar.xz`));
    await writeFile(join(destination, 'build.json'), JSON.stringify({ version, platform: process.platform, arch: process.arch, sha256: digest, configure: flags,
      lame: { version: lameVersion, sha256: lameDigest, shared },
      sources: [
        { file: `ffmpeg-${version}.tar.xz`, sha256: digest },
        { file: `lame-${lameVersion}.tar.gz`, sha256: lameDigest },
      ],
    }, null, 2));
    console.log(`Built converters, license and corresponding source at ${destination}`);
  } else {
    const bash = process.env.MSYS2_ROOT ? join(process.env.MSYS2_ROOT, 'usr/bin/bash.exe') : 'C:\\msys64\\usr\\bin\\bash.exe';
    const mingw = process.env.MSYS2_ROOT ? join(process.env.MSYS2_ROOT, 'mingw64') : 'C:\\msys64\\mingw64';
    try { await access(bash); }
    catch { throw new Error('MSYS2 was not found. Install MSYS2, then add mingw-w64 gcc, nasm and make before running npm run build:ffmpeg.'); }
    const lameRoot = join(work, `lame-${lameVersion}`);
    const lamePrefix = join(work, 'lame-prefix');
    const cwd = join(work, `ffmpeg-${version}`);
    const flags = [
      ...common,
      '--enable-mediafoundation',
      // MediaFoundation encoding imports libavutil's D3D11VA device context; without it mfenc.c references
      // ID3D11DeviceContext and AVD3D11VADeviceContext that --disable-everything removed.
      '--enable-d3d11va',
      // Native Windows threads keep the engine independent of MSYS2's libwinpthread DLL.
      '--disable-pthreads',
      '--enable-w32threads',
      '--enable-encoder=h264_mf,aac,gif,pcm_s16le,libmp3lame',
      '--enable-muxer=mp4,gif,null,wav,mp3',
      // MinGW's libc exposes nanosleep/clock_gettime from winpthreads, so the link would otherwise import
      // MSYS2's libwinpthread DLL. Link that runtime statically; extra-libs lands after the objects.
      '--extra-libs=-Wl,-Bstatic -lwinpthread -Wl,-Bdynamic',
      `--extra-cflags=-I${posix(join(lamePrefix, 'include'))}`,
      `--extra-ldflags=-L${posix(join(lamePrefix, 'lib'))}`,
    ];
    const script = [
      'set -e',
      // configure links and runs probe binaries against LAME, so its DLL directory has to be resolvable.
      `export PATH="${posix(join(lamePrefix, 'bin'))}:/mingw64/bin:$PATH"`,
      `cd '${posix(work)}'`,
      `tar -xf 'source.tar.xz'`,
      `tar -xzf 'lame-${lameVersion}.tar.gz'`,
      `cd '${posix(lameRoot)}'`,
      // include/lame.h compiles the deprecated lame_init_old away, but libmp3lame.sym still asks libtool to
      // export it; MinGW's ld rejects the DLL link on that mismatch. FFmpeg only uses the current API.
      "sed -i '/^lame_init_old$/d' include/libmp3lame.sym",
      `./configure --prefix='${posix(lamePrefix)}' --enable-shared --disable-static --disable-frontend`,
      'make -j6',
      'make install',
      `cd '${posix(cwd)}'`,
      `./configure ${flags.map(flag => `'${flag}'`).join(' ')}`,
      'make -j6',
    ].join('\n');
    console.log(`Building LAME ${lameVersion} and FFmpeg ${version} (${process.arch}), LGPL-only, without nonfree components…`);
    const configured = await exec(bash, ['-lc', script], {
      env: { ...process.env, MSYSTEM: 'MINGW64', CHERE_INVOKING: '1' }, maxBuffer: 64 * 1024 * 1024,
    });
    await writeFile(join(destination, 'configure.txt'), configured.stdout);
    for (const file of ['ffmpeg.exe', 'ffprobe.exe', 'COPYING.LGPLv2.1', 'LICENSE.md']) {
      await copyFile(join(cwd, file), join(destination, file));
    }
    // LAME stays a DLL: a distributor can replace it without relinking ffmpeg.exe, which is the LGPL
    // relinking route; the matching source and license travel with it.
    const lameDll = 'libmp3lame-0.dll';
    let lameDllPath;
    for (const candidate of [join(lamePrefix, 'bin', lameDll), join(lamePrefix, 'lib', lameDll), join(lameRoot, 'libmp3lame/.libs', lameDll)]) {
      try { await access(candidate); lameDllPath = candidate; break; } catch { /* Try the next libtool location. */ }
    }
    if (!lameDllPath) throw new Error(`LAME build did not produce ${lameDll}; check the MSYS2 libtool layout.`);
    await copyFile(lameDllPath, join(destination, lameDll));
    await copyFile(join(lameRoot, 'COPYING'), join(destination, 'libmp3lame-LICENSE'));
    // FFmpeg decodes the PNG overlays through zlib. Ship the MSYS2 DLL and its license so a packaged app
    // needs no developer toolchain; the recorded version documents the redistributed copy.
    const zlibDll = 'libz-1.dll';
    await copyFile(join(mingw, 'bin', zlibDll), join(destination, zlibDll));
    await copyFile(join(mingw, 'share/licenses/zlib/LICENSE'), join(destination, 'zlib-LICENSE'));
    const zlibVersion = (await readFile(join(mingw, 'lib/pkgconfig/zlib.pc'), 'utf8')).match(/^Version:\s*(\S+)/m)?.[1];
    if (!zlibVersion) throw new Error('MSYS2 zlib metadata is missing a version; cannot record the redistributed copy.');
    await copyFile(archive, join(destination, `ffmpeg-${version}.tar.xz`));
    await copyFile(lameArchive, join(destination, `lame-${lameVersion}.tar.gz`));
    await writeFile(join(destination, 'build.json'), JSON.stringify({
      version, platform: process.platform, arch: process.arch, sha256: digest, configure: flags,
      sources: [
        { file: `ffmpeg-${version}.tar.xz`, sha256: digest },
        { file: `lame-${lameVersion}.tar.gz`, sha256: lameDigest },
      ],
      lame: { version: lameVersion, sha256: lameDigest, shared: lameDll },
      zlib: { version: zlibVersion, shared: zlibDll },
    }, null, 2));
    console.log(`Built converters, licenses and corresponding source at ${destination}`);
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
