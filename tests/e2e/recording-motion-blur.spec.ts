import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording, decodedRecordingPixels } from './recording-timeline-fixture';

test.skip(true, '工作室运动模糊面板已移除（2026-11-01 决策：整 spec 先跳过）');

test('motion blur validates drafts, shares preview/export pixels and survives a full v7 application restart', async () => {
  const fixture = await setup(); let { app, page } = fixture; const { root } = fixture;
  const output = await mkdtemp(join(tmpdir(), 'easyshot-motion-ui-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: true });
    const manifest = join(root, 'recordings/projects', clip.id, 'project.json'), before = await readFile(manifest);
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    const strength = page.getByLabel('运动模糊强度', { exact: true });
    await expect(strength).toHaveValue('0');
    await strength.fill('101');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('运动模糊');
    expect(await readFile(manifest)).toEqual(before);
    await expect(strength).toHaveValue('101');
    await strength.fill('100');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect.poll(async () => JSON.parse(await readFile(manifest, 'utf8')).version).toBe(7);
    await page.getByRole('button', { name: '生成时间线预览', exact: true }).click();
    const preview = page.getByLabel('时间线渲染预览', { exact: true });
    await expect(preview).toBeVisible();
    const points = Array.from({ length: 32 * 32 }, (_, i) => [100 + i % 32, 80 + Math.floor(i / 32)]);
    const pixels = await preview.evaluate(async (element, points) => {
      const video = element as HTMLVideoElement;
      await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = .8; });
      const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
      const context = canvas.getContext('2d')!; context.drawImage(video, 0, 0);
      return points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]);
    }, points);
    const exported = join(output, 'motion.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, exported);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    expect(await decodedRecordingPixels(page, exported, .8, points)).toEqual(pixels);
    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } }); page = await app.firstWindow();
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
    await expect(page.getByLabel('运动模糊强度', { exact: true })).toHaveValue('100');
    await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
    await expect(page.getByLabel('运动模糊强度', { exact: true })).toHaveValue('100');
    await page.getByLabel('运动模糊强度', { exact: true }).fill('0');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect.poll(async () => JSON.parse(await readFile(manifest, 'utf8')).edit.timeline.motionBlur).toBe(0);
    expect(JSON.parse(await readFile(manifest, 'utf8')).version).toBe(7);
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});
