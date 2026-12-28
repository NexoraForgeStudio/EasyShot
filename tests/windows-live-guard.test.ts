import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { promisify } from 'node:util';

test('live recording runner refuses absent or unknown consent arguments before launching Electron', async () => {
  for (const args of [[], ['--screen'], ['--allow-live-window', '--screen'], ['--allow-live-window', '--allow-primary-screen'],
    ['--allow-primary-screen', '--allow-primary-drawing']]) {
    await assert.rejects(promisify(execFile)(process.execPath, ['scripts/test-windows-live.mjs', ...args]),
      process.platform === 'win32' ? /Explicit --allow-live-window consent/ : /Windows host/);
  }
});

test('ordinary Windows regression excludes the explicitly opt-in real capture command', async () => {
  const { scripts } = JSON.parse(await readFile('package.json', 'utf8'));
  assert.doesNotMatch(scripts['test:e2e:windows'], /windows-live-|test-windows-live/);
  assert.match(scripts['test:e2e:windows:live'], /test-windows-live\.mjs --allow-live-window/);
  assert.match(scripts['test:e2e:windows:live-screen'], /test-windows-live\.mjs --allow-primary-screen/);
  assert.match(scripts['test:e2e:windows:live-drawing'], /test-windows-live\.mjs --allow-primary-drawing/);
  assert.match(scripts['test:e2e:windows:live-scroll'], /test-windows-live-scroll\.mjs --allow-owned-window-scroll/);
  assert.match(scripts['test:e2e:windows:live-stitch'], /test-windows-live-stitch\.mjs --allow-owned-window-stitch/);
  assert.match(scripts['test:e2e:windows:live-scroll-ui'], /test-windows-live-scroll-ui\.mjs --allow-primary-scroll-ui/);
  assert.match(scripts['test:e2e:windows:live-complex-scroll'], /test-windows-live-complex-scroll\.mjs --allow-owned-complex-scroll/);
});

test('complex embedded-window capture requires its own exact consent and forbids desktop enumeration', async () => {
  for (const args of [[], ['--allow-primary-scroll-ui'], ['--allow-owned-window-stitch'], ['--allow-owned-complex-scroll', '--allow-primary-screen']]) {
    await assert.rejects(promisify(execFile)(process.execPath, ['scripts/test-windows-live-complex-scroll.mjs', ...args]),
      process.platform === 'win32' ? /Explicit --allow-owned-complex-scroll/ : /Windows host/);
  }
  const live = await readFile('tests/e2e/windows-live-complex-scroll.spec.ts', 'utf8');
  assert.match(live, /options\.types\.some\(type => type !== 'window'\)/);
  assert.match(live, /options\.thumbnailSize\?\.width !== 0/);
  assert.match(live, /source\.id\.split\(':'\)\[1\] === id/);
});

test('native scroll runner rejects absent, unknown or mixed consent without launching or posting input', async () => {
  for (const args of [[], ['--allow-live-window'], ['--allow-owned-window-scroll', '--allow-primary-screen']]) {
    await assert.rejects(promisify(execFile)(process.execPath, ['scripts/test-windows-live-scroll.mjs', ...args]),
      process.platform === 'win32' ? /Explicit --allow-owned-window-scroll/ : /Windows host/);
  }
});

test('window stitching requires its own exact consent, not screen or native-input-only consent', async () => {
  for (const args of [[], ['--allow-owned-window-scroll'], ['--allow-primary-screen'], ['--allow-owned-window-stitch', '--allow-live-window']]) {
    await assert.rejects(promisify(execFile)(process.execPath, ['scripts/test-windows-live-stitch.mjs', ...args]),
      process.platform === 'win32' ? /Explicit --allow-owned-window-stitch/ : /Windows host/);
  }
});

test('interactive scroll UI refuses absent, narrower or mixed capture consent before launch', async () => {
  for (const args of [[], ['--allow-owned-window-stitch'], ['--allow-primary-screen'], ['--allow-primary-scroll-ui', '--allow-live-window']]) {
    await assert.rejects(promisify(execFile)(process.execPath, ['scripts/test-windows-live-scroll-ui.mjs', ...args]),
      process.platform === 'win32' ? /Explicit --allow-primary-scroll-ui/ : /Windows host/);
  }
  const live = await readFile('tests/e2e/windows-live-scroll-ui.spec.ts', 'utf8');
  assert.match(live, /displays\.length !== 1/);
  assert.match(live, /current\.length !== 1 \|\| current\[0\]\.id !== displayId/);
});

test('Windows direct selection uses metadata-only window picking and a target-sized second overlay', async () => {
  const main = await readFile('electron/main.ts', 'utf8'), tools = await readFile('electron/desktop-tools.ts', 'utf8');
  const direct = main.slice(main.indexOf("handle('easyshot:scroll-target'"), main.indexOf("handle('easyshot:auto-step'"));
  assert.match(direct, /thumbnailSize: \{ width: 0, height: 0 \}/);
  assert.match(direct, /windowFrames\.frame\(source\.id, undefined, bounds\)/);
  assert.match(direct, /display, image, bounds: viewport/);
  assert.match(direct, /const size = image\.getSize\(\)/);
  assert.match(direct, /regionPixels\(selected\.rect, viewport, size\)/);
  // A drag on the picker already framed the content, so it skips the second overlay while still
  // mapping through the same viewport-to-pixel conversion.
  assert.match(direct, /regionPixels\(windowLocalRect\(dragged, viewport\), viewport, size\)/);
  assert.match(tools, /frame\.bounds \?\? frame\.display\.bounds/);
  // Viewport bounds must not replace the actual display reference used by guards.
  assert.match(tools, /tool\.display = frame\.display/);
});

test('Windows scrolling preview and ongoing capture use isolated window frames, with no thumbnail fallback', async () => {
  const main = await readFile('electron/main.ts', 'utf8'), worker = await readFile('electron/windows-window-frames.ts', 'utf8');
  const native = await readFile('native/win-helper/WindowSnapshot.cs', 'utf8');
  const program = await readFile('native/win-helper/Program.cs', 'utf8');
  const ongoing = main.slice(main.indexOf('async function autoFrame()'), main.indexOf('function displaysKey()'));
  assert.match(ongoing, /if \(process\.platform === 'win32'\)[\s\S]*windowFrames\.frame\(session\.id/);
  assert.ok(ongoing.indexOf('windowFrames.frame') < ongoing.indexOf('desktopSources'));
  assert.match(main, /scrolling === true && match && process\.platform === 'win32'/);
  // Ongoing sampling asks one warm session for each frame; the one-shot command survives only as the
  // fallback for a helper that predates `--window-stream`.
  assert.match(worker, /'--window-stream', id/);
  assert.ok(worker.indexOf("'--window-stream'") < worker.indexOf("'--window-frame'"));
  assert.match(worker, /child\.stdin\.write\('frame\\n'\)/);
  assert.ok(worker.includes('^png (\\d{1,5}) (\\d{1,5}) (\\d{1,8})$'));
  assert.match(worker, /'--window-frame', id/);
  assert.match(worker, /signal: current\.signal/);
  assert.match(program, /case "--window-stream":/);
  assert.ok(native.includes('png {width} {height} {png.Length}'));
  // The live viewport reaches the floating monitor from the same captured frame, not a second capture.
  assert.match(ongoing, /publishScrollLive\(image, session\)/);
  assert.match(native, /ItemForWindow\(target\.Handle\)/);
  assert.match(native, /capture\.IsCursorCaptureEnabled = false/);
  assert.match(native, /BitmapEncoder\.PngEncoderId/);
  assert.doesNotMatch(worker, /desktopCapturer|getDisplayMedia|loopback/);
  assert.doesNotMatch(native, /CreateForMonitor\(|BitBlt\(/);
});

test('Windows interactive recording selection samples only the chosen monitor; macOS keeps its existing path', async () => {
  const source = await readFile('electron/main.ts', 'utf8');
  const handler = source.slice(source.indexOf("handle('easyshot:record-region'"), source.indexOf("handle('easyshot:record-prepare'"));
  assert.match(handler, /thumbnailSize: process\.platform === 'win32' \? \{ width: 0, height: 0 \}/);
  assert.match(handler, /sources\.find\(s => s\.id === id\)/);
  assert.match(handler, /captureScreenPreview\([\s\S]*?nativeDisplayId\(String\(display\.id\)\)/);
  assert.match(handler, /desktopMask\.capture\(preview\)/);
  assert.match(handler, /current\.scaleFactor !== display\.scaleFactor/);
  assert.match(handler, /: source\.thumbnail/);
});
