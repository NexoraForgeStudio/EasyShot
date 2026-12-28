import { test, expect } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup, finish, openRecorder } from './annotation-fixture';
import { decodedRecordingPixels, seedTimelineRecording } from './recording-timeline-fixture';

test.skip(true, '工作室视频叠加已移除（2026-11-01 决策：整 spec 先跳过）');

test('an arbitrary local video overlay imports, reopens and renders real pixels', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-video-overlay-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    const base64 = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');canvas.width = 160;canvas.height = 90;
      const context = canvas.getContext('2d')!, stream = canvas.captureStream(20), recorder = new MediaRecorder(stream), chunks: Blob[] = [];
      const timer = setInterval(() => { context.fillStyle = '#ffe000';context.fillRect(0, 0, 160, 90); }, 40);
      recorder.ondataavailable = event => chunks.push(event.data);
      recorder.start();await new Promise(resolve => setTimeout(resolve, 1500));recorder.stop();
      await new Promise<void>(resolve => { recorder.onstop = () => resolve(); });clearInterval(timer);stream.getTracks().forEach(track => track.stop());
      return [...new Uint8Array(await new Blob(chunks).arrayBuffer())].map(value => String.fromCharCode(value)).join('');
    });
    const overlay = join(output, 'overlay.webm');
    await writeFile(overlay, Buffer.from(base64, 'binary'));
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '视频', exact: true }).click();
    await app.evaluate(({ dialog }, filePath) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] }); }, overlay);
    await page.getByRole('button', { name: '导入视频元素', exact: true }).click();
    await expect(page.getByLabel('视频叠加图层', { exact: true })).toContainText('overlay.webm');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    if (!saved.ok || !saved.value?.edit.timeline) throw new Error('Video overlay did not save');
    expect(saved.value.version).toBe(28);
    expect(saved.value.edit.timeline.videoOverlays).toHaveLength(1);

    const mp4 = join(output, 'overlay.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, mp4);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    const [pixel] = await decodedRecordingPixels(page, mp4, 0.5, [[160, 90]]);
    expect(pixel[0]).toBeGreaterThan(180);
    expect(pixel[1]).toBeGreaterThan(170);
    expect(pixel[2]).toBeLessThan(80);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});
