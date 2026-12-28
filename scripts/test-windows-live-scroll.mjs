import { spawnSync } from 'node:child_process';

if (process.platform !== 'win32') throw new Error('Live Windows native scroll acceptance requires a Windows host.');
const args = process.argv.slice(2);
if (args.length !== 1 || args[0] !== '--allow-owned-window-scroll') {
  throw new Error('Explicit --allow-owned-window-scroll consent is required. Only an owned test window receives native wheel input; no OS pixel or clipboard capture.');
}
const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', 'tests/e2e/windows-live-scroll.spec.ts'], {
  stdio: 'inherit', env: { ...process.env, EASYSHOT_LIVE_WINDOWS_SCROLL: 'owned-window-only' },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
