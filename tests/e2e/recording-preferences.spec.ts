import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deviceToggle, openRecordBar, openRecordingSettings, setDevice, setRecordingOutput } from './recorder-fixture';

/** The redesign put every recording preference on the floating bar, so a restart is measured by reopening that window
 * against the same data directory rather than by an in-app preflight page. */
async function launchRecorder(root: string) {
  const app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    const page = await app.firstWindow();
    return { app, bar: await openRecordBar(app, page) };
}
/** The store is only written after a change, so the file can be absent while polling. */
async function saved(root: string) {
  try { return JSON.parse(await readFile(join(root, 'recording-preferences.json'), 'utf8')).preferences; }
  catch { return undefined; }
}
/** Frame rate and Camera position are pressed-button segments in the Recording options popover, so a spec reads the pressed one. */
async function segment(bar, group: string, option: string) {
  await openRecordingSettings(bar);
  return bar.getByRole('group', { name: group, exact: true }).getByRole('button', { name: option, exact: true });
}

test('the recorder starts on stock defaults and keeps the last used settings across an app restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-recorder-prefs-'));
  try {
    let { app, bar } = await launchRecorder(root);
    try {
      // The parameter rows only exist inside the popover, which opens on request.
      await expect(bar.getByRole('group', { name: '帧率', exact: true })).toHaveCount(0);
      await openRecordingSettings(bar);
      await expect(await segment(bar, '帧率', '30 FPS')).toHaveAttribute('aria-pressed', 'true');
      await expect(deviceToggle(bar, '麦克风')).toHaveAttribute('aria-pressed', 'false');
      await setRecordingOutput(bar, { fps: 15 });
      await setDevice(bar, '麦克风', true);
      await setDevice(bar, '摄像头', true);
      await (await segment(bar, '摄像头位置', '左下角')).click();
      await expect.poll(() => saved(root)).toMatchObject({ fps: 15, microphone: true, camera: true, cameraCorner: 'left' });
    } finally { await app.close(); }

    ({ app, bar } = await launchRecorder(root));
    try {
      await expect(await segment(bar, '帧率', '15 FPS')).toHaveAttribute('aria-pressed', 'true');
      await expect(await segment(bar, '摄像头位置', '左下角')).toHaveAttribute('aria-pressed', 'true');
      await expect(deviceToggle(bar, '麦克风')).toHaveAttribute('aria-pressed', 'true');
      await expect(deviceToggle(bar, '摄像头')).toHaveAttribute('aria-pressed', 'true');
      expect(await saved(root)).toMatchObject({ cameraShape: 'rounded', outputWidth: 1920, sizeMode: 'native' });
    } finally { await app.close(); }
  } finally {
    // Windows keeps a just-exited app's Chromium database journal open for a moment, so the scratch directory is
    // removed with a retry rather than an immediate unlink.
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
