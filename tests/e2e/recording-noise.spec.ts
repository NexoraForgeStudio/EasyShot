import { test, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording, recordingToneAmplitudes } from './recording-timeline-fixture';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test.skip(true, '工作室原声降噪开关已移除（2026-11-01 决策：整 spec 先跳过）');

async function exportMp4(app: ElectronApplication, page: Page, file: string) {
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
  await page.getByRole('button', { name: '导出设置', exact: true }).click();
  await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
}

test('the original-audio denoise switch persists as v24 and exports a still-audible tone', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-noise-e2e-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: true, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    const panel = page.getByLabel('原声音量与淡入淡出', { exact: true });
    const toggle = panel.getByLabel('原声降噪', { exact: true });
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect(toggle).toBeChecked();
    if (process.env.EASYSHOT_CAPTURE_DIR) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900));
      await page.screenshot({ path: join(process.env.EASYSHOT_CAPTURE_DIR, 'noise-reduction.png'), fullPage: true });
    }

    const file = join(output, 'denoised.mp4');
    await exportMp4(app, page, file);
    const amplitudes = await recordingToneAmplitudes(page, file, [{ at: 0.3, frequency: 440 }]);
    expect(amplitudes[0]).toBeGreaterThan(0.1);

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(saved.ok && saved.value?.version).toBe(24);
    expect(saved.ok && saved.value?.edit.timeline?.audio?.noiseReduction).toBe(true);
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});
