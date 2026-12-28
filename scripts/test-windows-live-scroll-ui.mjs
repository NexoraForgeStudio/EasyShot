import { spawnSync } from 'node:child_process';
if (process.platform !== 'win32') throw new Error('Live Windows interactive scroll requires a Windows host.');
const args = process.argv.slice(2);
if (args.length !== 1 || args[0] !== '--allow-primary-scroll-ui') {
  throw new Error('Explicit --allow-primary-scroll-ui consent is required. Primary desktop picker and an owned window, no audio, camera or clipboard.');
}
const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', 'tests/e2e/windows-live-scroll-ui.spec.ts'], {
  stdio: 'inherit', env: { ...process.env, EASYSHOT_LIVE_WINDOWS_SCROLL_UI: 'primary-and-owned-window' },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
