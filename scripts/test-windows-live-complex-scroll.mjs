import { spawnSync } from 'node:child_process';
if (process.platform !== 'win32') throw new Error('Live complex window scrolling requires a Windows host.');
const args = process.argv.slice(2);
if (args.length !== 1 || args[0] !== '--allow-owned-complex-scroll') {
  throw new Error('Explicit --allow-owned-complex-scroll consent is required. Owned window only; no desktop, audio, camera or clipboard.');
}
const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', 'tests/e2e/windows-live-complex-scroll.spec.ts'], {
  stdio: 'inherit', env: { ...process.env, EASYSHOT_LIVE_WINDOWS_COMPLEX_SCROLL: 'owned-window-only' },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
