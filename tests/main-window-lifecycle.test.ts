import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

// The floating quick-access and history panels are separate windows, so a click on them can arrive
// after the main window was closed or while the app is shutting down. Asking that destroyed window to
// show itself or to receive IPC throws "Object has been destroyed" — a raw TypeError in the log and a
// dead button in the panel. These guards keep the answer explicit instead.
test('desktop tool actions open the editor through the live main window, never a destroyed one', async () => {
  const main = await readFile('electron/main.ts', 'utf8');
  const tools = main.slice(main.indexOf('desktopTools = new DesktopTools({'), main.indexOf('desktopTools.register()'));
  assert.ok(tools.length > 0, 'desktop tool options are not registered where expected');
  assert.doesNotMatch(tools, /window\.(show|focus|restore)\(\)/);
  // editRecording, record, edit and editCapture all route through the guarded helper.
  assert.ok((tools.match(/showMain\(\)/g) ?? []).length >= 4);
});

test('IPC handlers refuse a destroyed main window before reading its webContents', async () => {
  const main = await readFile('electron/main.ts', 'utf8');
  const handler = main.slice(main.indexOf('function handle<T>'), main.indexOf('function isAppSender'));
  assert.ok(handler.indexOf('liveMainWindow()') < handler.indexOf('main.webContents'),
    'the liveness check must come before touching webContents');
  // A stop/finish/cancel is not a failure, so it must not be logged as one.
  assert.match(handler, /if \(!\(error instanceof CancelledError\)\) console\.error/);
  assert.match(main, /class CancelledError extends Error/);
});

test('stopping a scroll session lets an in-flight window capture finish before the lease is aborted', async () => {
  const main = await readFile('electron/main.ts', 'utf8');
  assert.match(main, /windowFrames\?\.stop\(800\)/);
  // A closed main window with a floating panel alive would otherwise leave the app running with no
  // window for any edit action to open.
  assert.match(main, /window\.on\('closed',[\s\S]{0,80}app\.quit\(\)/);
});
