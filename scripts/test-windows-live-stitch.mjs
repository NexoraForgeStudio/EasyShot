import { spawnSync } from 'node:child_process';
if (process.platform !== 'win32') throw new Error('Live Windows window stitching requires a Windows host.');
const args = process.argv.slice(2);
if (args.length !== 1 || args[0] !== '--allow-owned-window-stitch') {
  throw new Error('Explicit --allow-owned-window-stitch consent is required. Only owned test windows, no microphone, camera, system audio or clipboard.');
}
const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', 'tests/e2e/windows-live-stitch.spec.ts'], {
  stdio: 'inherit', env: { ...process.env, EASYSHOT_LIVE_WINDOWS_STITCH: 'owned-window-only' },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
