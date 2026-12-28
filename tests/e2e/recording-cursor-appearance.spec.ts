import { test, expect } from '@playwright/test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { backToLibrary, finish, setup, openRecorder } from './annotation-fixture';
import { seedTimelineRecording, decodedRecordingPixels } from './recording-timeline-fixture';

test.skip(true, '工作室光标外观面板已移除（2026-11-01 决策：整 spec 先跳过）');

for (const shape of ['dot', 'crosshair'] as const) {
  test(`${shape} preview and MP4 share all cursor pixels; GIF retains centered custom color and size`, async () => {
    const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-cursor-appearance-'));
    try {
      const clip = await seedTimelineRecording(page, { events: true });
      const folder = join(root, 'recordings/projects', clip.id), path = join(folder, 'project.json');
      const manifest = JSON.parse(await readFile(path, 'utf8')), before = await readFile(join(folder, 'screen.webm'));
      // The owned Canvas raw fixture is cursor-free; this does not claim native acquisition acceptance.
      await writeFile(path, JSON.stringify({ ...manifest, version: 5, cursorCapture: 'independent' }));
      // The editor hides the sidebar that carries Screen recording, so the recorder is reached from the library.
      await backToLibrary(page);
      await openRecorder(page, clip.id);
      await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '更多', exact: true }).click();
      await page.getByLabel('光标外观', { exact: true }).selectOption(shape);
      await page.getByLabel('独立光标尺寸（像素）', { exact: true }).fill('32');
      await page.getByLabel('独立光标颜色', { exact: true }).evaluate(element => {
        const input = element as HTMLInputElement;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '#40c080');
        input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await expect(page.getByLabel('独立光标颜色', { exact: true })).toHaveValue('#40c080');
      await page.getByLabel('显示独立点击提示', { exact: true }).uncheck();
      await page.getByLabel('片段 1 起点（秒）', { exact: true }).fill('0.1');
      await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
      await expect.poll(async () => JSON.parse(await readFile(path, 'utf8')).version).toBe(6);
      expect(JSON.parse(await readFile(path, 'utf8')).edit.timeline.cursor).toMatchObject({ shape, size: 32, color: '#40c080', smoothing: 120 });
      await page.getByRole('button', { name: '生成时间线预览', exact: true }).click();
      const preview = page.getByLabel('时间线渲染预览', { exact: true });
      await expect(preview).toBeVisible();
      const points = [[80, 90], [72, 82], [67, 90], [82, 106],
        ...Array.from({ length: 48 * 48 }, (_, i) => [56 + i % 48, 66 + Math.floor(i / 48)])];
      const pixels = await preview.evaluate(async (element, points) => {
        const video = element as HTMLVideoElement;
        await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = .3; });
        const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
        const context = canvas.getContext('2d')!; context.drawImage(video, 0, 0);
        return points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]);
      }, points);
      expect(pixels[0][1], 'Configured green fill is on the exact click hotspot').toBeGreaterThan(160);
      expect(pixels[0][0]).toBeLessThan(100);
      if (shape === 'dot') { expect(pixels[1][1]).toBeGreaterThan(160); expect(pixels[2][1]).toBeLessThan(80); }
      else { expect(pixels[1][1]).toBeLessThan(50); expect(pixels[2][1]).toBeGreaterThan(160); }
      expect(pixels[3][0], 'The old arrow is absent below the centered cursor').toBeGreaterThan(180);
      expect(pixels[3][1]).toBeLessThan(50);
      const mp4 = join(output, `${shape}.mp4`);
      await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, mp4);
      await page.getByRole('button', { name: '导出设置', exact: true }).click();
      await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
      await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
      expect(await decodedRecordingPixels(page, mp4, .3, points)).toEqual(pixels);
      const gif = join(output, `${shape}.gif`);
      await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, gif);
      await page.getByRole('button', { name: '导出设置', exact: true }).click();
      await page.getByRole('button', { name: '导出时间线 GIF', exact: true }).click();
      await expect(page.getByRole('status').filter({ hasText: '时间线 GIF 已导出' })).toBeVisible();
      const gifPixels = await page.evaluate(async bytes => {
        const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: 'image/gif' })), image = new Image();
        try {
          image.src = url; await image.decode();
          const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
          const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
          return [[80, 90], [72, 82], [67, 90], [82, 106]].map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]);
        } finally { image.src = ''; URL.revokeObjectURL(url); }
      }, [...await readFile(gif)]);
      expect(gifPixels[0][1]).toBeGreaterThan(160); expect(gifPixels[0][0]).toBeLessThan(100);
      if (shape === 'dot') { expect(gifPixels[1][1]).toBeGreaterThan(160); expect(gifPixels[2][1]).toBeLessThan(80); }
      else { expect(gifPixels[1][1]).toBeLessThan(50); expect(gifPixels[2][1]).toBeGreaterThan(160); }
      expect(gifPixels[3][0]).toBeGreaterThan(180);
      expect(await readFile(join(folder, 'screen.webm'))).toEqual(before);
    } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
  });
}
