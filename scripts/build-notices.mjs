import { createRequire } from 'node:module';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export async function buildNotices(project, platform = process.platform) {
  const out = join(project, 'build', 'notices');
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const copy = (file, name) => copyFile(resolve(project, file), join(out, name));
  await copy('LICENSE', 'EasyShot-GPL-3.0.txt');
  await copy('THIRD_PARTY.md', 'THIRD_PARTY.md');
  await copy('src/assets/pico/LICENSE', 'Pico-MIT.txt');
  // Electron downloads its host runtime lazily on a fresh checkout.
  createRequire(join(project, 'package.json'))('electron');
  await copy('node_modules/electron/dist/LICENSE', 'Electron-LICENSE.txt');
  await copy('node_modules/electron/dist/LICENSES.chromium.html', 'LICENSES.chromium.html');
  for (const file of await readdir(join(project, 'licenses'))) await copy(join('licenses', file), file);

  const { packages } = JSON.parse(await readFile(join(project, 'package-lock.json'), 'utf8'));
  const entries = [];
  for (const [path, pkg] of Object.entries(packages)) {
    if (!path || pkg.dev) continue;
    const dir = join(project, path);
    const installed = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    if (installed.version !== pkg.version) throw new Error('Run npm ci before packaging: ' + path);
    const files = (await readdir(dir)).filter(name => /^(licen[cs]e|notice|copying)([.-]|$)/i.test(name)).sort();
    if (!files.length && installed.name === 'lazy-val' && pkg.version === '1.0.5') {
      entries.push('lazy-val 1.0.5 (MIT) — see lazy-val-MIT.txt');
      continue;
    }
    if (!files.length) throw new Error('No license text for ' + path);
    entries.push(installed.name + ' ' + pkg.version + ' (' + pkg.license + ')');
    for (const file of files) entries.push(await readFile(join(dir, file), 'utf8'));
  }
  await writeFile(join(out, 'npm-notices.txt'), entries.join('\n\n'));
  if (platform === 'win32') {
    // Resolve the exact self-contained runtime selected by dotnet publish.
    const assets = JSON.parse(await readFile(join(project, 'native/ocr-win/obj/project.assets.json'), 'utf8'));
    const runtime = Object.values(assets.project.frameworks).flatMap(f => f.downloadDependencies ?? [])
      .find(pkg => pkg.name.toLowerCase() === 'microsoft.netcore.app.runtime.win-' + process.arch);
    const version = runtime?.version.match(/\d+\.\d+\.\d+/)?.[0];
    if (!version) throw new Error('Cannot locate the published .NET runtime license');
    const dir = join(Object.keys(assets.packageFolders)[0], runtime.name.toLowerCase(), version);
    for (const file of ['LICENSE.TXT', 'THIRD-PARTY-NOTICES.TXT']) await copy(join(dir, file), 'dotnet-' + version + '-' + file);
  }
}
