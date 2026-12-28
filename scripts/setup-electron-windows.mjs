import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function setupElectronWindows() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows x64 is required.');
  const directory = new URL('../node_modules/electron/', import.meta.url);
  try { await access(new URL('dist/electron.exe', directory)); return; } catch { /* Install missing runtime. */ }
  const { version } = JSON.parse(await readFile(new URL('package.json', directory), 'utf8'));
  const name = `electron-v${version}-win32-x64.zip`;
  const checksums = JSON.parse(await readFile(new URL('checksums.json', directory), 'utf8'));
  if (!/^[a-f0-9]{64}$/.test(checksums[name] ?? '')) throw new Error('Installed Electron package has no matching checksum.');
  const release = JSON.parse(execFileSync('curl.exe', ['--fail', '--location', '--retry', '3', '--silent', '--show-error', `https://api.github.com/repos/electron/electron/releases/tags/v${version}`], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
  const asset = release.assets.find(item => item.name === name);
  if (!asset) throw new Error(`No official Electron asset found: ${name}`);
  const work = await mkdtemp(join(tmpdir(), 'easyshot-electron-'));
  try {
    const archive = join(work, name);
    console.log(`Downloading ${name} through GitHub's official API…`);
    execFileSync('curl.exe', ['--fail', '--location', '--retry', '3', '--retry-all-errors', '--connect-timeout', '30', '--header', 'Accept: application/octet-stream', '--output', archive, `${asset.url}?download=1`], { stdio: 'inherit' });
    const digest = createHash('sha256').update(await readFile(archive)).digest('hex');
    if (digest !== checksums[name]) throw new Error('Electron checksum mismatch.');
    const dist = new URL('dist/', directory);
    await mkdir(dist, { recursive: true });
    execFileSync('tar.exe', ['-xf', archive, '-C', (await import('node:url')).fileURLToPath(dist)], { stdio: 'inherit' });
    await writeFile(new URL('path.txt', directory), 'electron.exe');
  } finally { await rm(work, { recursive: true, force: true }); }
}