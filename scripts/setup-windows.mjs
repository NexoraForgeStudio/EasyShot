import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupElectronWindows } from './setup-electron-windows.mjs';

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('Windows setup currently supports Windows x64 only.');
}
process.chdir(fileURLToPath(new URL('../', import.meta.url)));
await setupElectronWindows();

// Never fetch a prebuilt converter: the shipped engine is built from pinned sources so the
// corresponding source and third-party licenses travel with it (see G01 in the parity plan).
const metadata = resolve('vendor/ffmpeg/win32-x64/build.json');
try {
  const build = JSON.parse(await readFile(metadata, 'utf8'));
  if (!build.developmentOnly) {
    console.log('Windows LGPL FFmpeg is already installed. Run npm run build to validate it.');
    process.exit(0);
  }
} catch { /* No engine yet; build one. */ }
await import('./build-ffmpeg.mjs');
