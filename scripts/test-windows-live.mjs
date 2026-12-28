import { spawnSync } from 'node:child_process';

if (process.platform !== 'win32') throw new Error('Live Windows recording acceptance requires a Windows host.');
const args = process.argv.slice(2);
const scope = args.length === 1 ? args[0] : undefined;
if (!['--allow-live-window', '--allow-primary-screen', '--allow-primary-drawing'].includes(scope)) {
  throw new Error('Explicit --allow-live-window consent, --allow-primary-screen consent or --allow-primary-drawing consent is required. Audio and camera are always disabled.');
}
const primary = scope !== '--allow-live-window';
const result = spawnSync(process.execPath, [
  'node_modules/@playwright/test/cli.js', 'test', primary ? 'tests/e2e/windows-live-screen.spec.ts' : 'tests/e2e/windows-live-recording.spec.ts',
], {
  stdio: 'inherit',
  env: { ...process.env, EASYSHOT_LIVE_WINDOWS_CAPTURE: scope === '--allow-primary-drawing'
    ? 'primary-drawing' : primary ? 'primary-screen' : 'own-window-only' },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
