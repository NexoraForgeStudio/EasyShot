import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';

// Every rebuild used to replace the helpers with freshly ad-hoc-signed binaries. macOS identifies an
// ad-hoc binary by its cdhash alone, so each rebuild looked like a brand new program to TCC and the
// Accessibility/Screen Recording grants had to be given again. Two things fix that:
//   1. skip the rebuild when no native source changed (JS-only edits never touch the helpers), and
//   2. sign the helpers with a stable identity, so a genuine rebuild keeps the same TCC identity.
// Pass --force (or FORCE_NATIVE=1) to rebuild and re-sign regardless.
const force = process.argv.includes('--force') || process.env.FORCE_NATIVE === '1';
const platform = process.platform, arch = process.arch;
if (!['x64', 'arm64'].includes(arch)) throw new Error(`Unsupported native helper architecture: ${arch}`);
if (!['darwin', 'win32'].includes(platform)) throw new Error('Linux build is not yet supported.');

const output = `vendor/input/${platform}-${arch}`;
const helpers = platform === 'win32'
  ? ['easyshot-win.exe', 'easyshot-ocr.exe']
  : ['easyshot-input', 'easyshot-desktop', 'easyshot-recording-screen', 'easyshot-scroll-frames', 'easyshot-ocr'];
const signer = platform === 'darwin' ? codesignIdentity() : undefined;

// The stamp covers the recipe and every Swift/C# input, so editing any of them rebuilds while editing
// the renderer or the Electron main process does not.
function stamp() {
  const sources = platform === 'win32'
    ? ['native/ocr-win', 'native/win-helper', 'native/ocr-warmup.png']
    : ['native/input.swift', 'native/desktop.swift', 'native/recording-screen.swift', 'native/scroll-frames.swift', 'native/ocr.swift', 'native/ocr-warmup.png'];
  const hash = createHash('sha256').update(`${platform}/${arch}/${signer ?? 'adhoc'}`);
  for (const source of sources) collect(source, hash);
  return hash.digest('hex');
}
function collect(path, hash) {
  const stat = statSyncSafe(path);
  if (!stat) return;
  if (stat.isFile()) { hash.update(path).update(readFileSync(path)); return; }
  for (const name of readdirSync(path).sort()) {
    if (name === 'obj' || name === 'bin') continue;
    collect(`${path}/${name}`, hash);
  }
}
function statSyncSafe(path) {
  try { return statSync(path); } catch { return undefined; }
}

const current = stamp();
const record = (() => { try { return JSON.parse(readFileSync(`${output}/build.json`, 'utf8')); } catch { return {}; } })();
if (!force && record.stamp === current && existsSync(`${output}/ocr-warmup.png`) && helpers.every(helper => existsSync(`${output}/${helper}`))) {
  console.log(`Native helpers are up to date (${signer ? 'signed' : 'ad-hoc'}); nothing rebuilt. Use --force to rebuild.`);
  process.exit(0);
}

mkdirSync(output, { recursive: true });

if (platform === 'darwin') {
  execFileSync('swiftc', ['-O', 'native/input.swift', '-o', `${output}/easyshot-input`], { stdio: 'inherit' });
  execFileSync('swiftc', ['-O', 'native/desktop.swift', '-o', `${output}/easyshot-desktop`], { stdio: 'inherit' });
  execFileSync('swiftc', ['-O', 'native/recording-screen.swift', '-o', `${output}/easyshot-recording-screen`], { stdio: 'inherit' });
  execFileSync('swiftc', ['-O', 'native/scroll-frames.swift', '-o', `${output}/easyshot-scroll-frames`], { stdio: 'inherit' });
  execFileSync('swiftc', ['-O', 'native/ocr.swift', '-o', `${output}/easyshot-ocr`], { stdio: 'inherit' });
  console.log('Built macOS helpers: input, desktop-mask, recording-screen, scroll-frames, ocr.');
} else {
  const localDotnet = '.tools/dotnet/dotnet.exe';
  const dotnet = existsSync(localDotnet) ? localDotnet : 'dotnet';
  try { execFileSync(dotnet, ['--version'], { stdio: 'pipe' }); }
  catch { throw new Error('Windows OCR requires .NET 8 SDK. Install it globally or in .tools/dotnet, then rerun the build.'); }
  execFileSync(dotnet, [
    'publish', 'native/ocr-win',
    '-c', 'Release',
    '-r', `win-${arch === 'x64' ? 'x64' : 'arm64'}`,
    '--self-contained', 'true',
    '-o', output,
  ], { stdio: 'inherit' });
  execFileSync(dotnet, [
    'publish', 'native/win-helper',
    '-c', 'Release', '-r', `win-${arch}`,
    '--self-contained', 'true', '-o', output,
  ], { stdio: 'inherit' });
  console.log('Built Windows helpers: input, desktop-mask, recording-screen, ocr.');
}

// The OCR helper compiles its text models on first recognition; this card lets the app do that in
// the background at launch. It ships beside the helpers on both platforms.
copyFileSync('native/ocr-warmup.png', `${output}/ocr-warmup.png`);

if (signer) {
  const role = { 'easyshot-input': 'input', 'easyshot-desktop': 'desktop', 'easyshot-recording-screen': 'recording-screen', 'easyshot-scroll-frames': 'scroll-frames', 'easyshot-ocr': 'ocr' };
  for (const [helper, name] of Object.entries(role)) {
    if (!existsSync(`${output}/${helper}`)) continue;
    execFileSync('codesign', ['--force', '--sign', signer, '--options', 'runtime',
      '--identifier', `com.easyshot.desktop.helper.${name}`, `${output}/${helper}`], { stdio: 'inherit' });
  }
  console.log(`Signed helpers as ${signer}: the Accessibility grant survives future rebuilds.`);
} else if (platform === 'darwin') {
  console.log('No Developer ID Application identity found; helpers stay ad-hoc and TCC grants reset on every rebuild.');
}

writeFileSync(`${output}/build.json`, JSON.stringify({
  platform, arch, stamp: current, signed: signer ?? 'adhoc',
}, null, 2));

// A stable identity is what keeps macOS from treating each rebuild as a different program.
function codesignIdentity() {
  return process.env.CODESIGN_IDENTITY || undefined;
}
