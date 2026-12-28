import { test, expect } from '@playwright/test';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

test.skip(true, '工作室文字/元素轨道已移除（2026-11-01 决策：整 spec 先跳过）');

test('text and element lanes share selection, direct span editing, ordering, history and saved projects', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);

    const rail = page.getByRole('navigation', { name: '编辑工具' });
    await rail.getByRole('button', { name: '文字', exact: true }).click();
    await page.getByRole('button', { name: '添加文字', exact: true }).click();
    await rail.getByRole('button', { name: '元素', exact: true }).click();
    await page.getByRole('button', { name: '添加矩形元素', exact: true }).click();
    await rail.getByRole('button', { name: '元素', exact: true }).click();
    await page.getByRole('button', { name: '添加椭圆元素', exact: true }).click();

    const textTrack = page.getByLabel('文字字幕轨道', { exact: true });
    const elementTrack = page.getByLabel('元素轨道', { exact: true });
    await expect(textTrack).toBeVisible();
    await expect(elementTrack).toBeVisible();
    await expect(textTrack.locator('[data-layer-kind="text"]')).toHaveCount(1);
    await expect(elementTrack.locator('[data-layer-kind="element"]')).toHaveCount(1);
    await expect(page.getByLabel('元素轨道 2', { exact: true }).locator('[data-layer-kind="element"]')).toHaveCount(1);

    const textLayer = textTrack.locator('[data-layer-kind="text"]');
    await textLayer.click({ position: { x: 30, y: 14 } });
    await expect(textLayer).toHaveAttribute('aria-pressed', 'true');
    const panel = page.getByLabel('属性面板', { exact: true });
    await expect(panel.locator('.studio-panel-header strong')).toHaveText('文字');
    await panel.getByRole('tablist', { name: '文字属性' }).getByRole('tab', { name: '时间', exact: true }).click();

    const textEnd = page.getByLabel('图层消失时间（秒）', { exact: true });
    const originalEnd = await textEnd.inputValue();
    const endHandle = page.getByLabel('文字图层 1 终点手柄', { exact: true });
    const endBox = await endHandle.boundingBox();
    if (!endBox) throw new Error('Text end handle is unavailable');
    await page.mouse.move(endBox.x + endBox.width / 2, endBox.y + endBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(endBox.x - 100, endBox.y + endBox.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect(textEnd).not.toHaveValue(originalEnd);
    const trimmedEnd = await textEnd.inputValue();
    const textStart = page.getByLabel('图层出现时间（秒）', { exact: true });

    const textBox = await textLayer.boundingBox();
    if (!textBox) throw new Error('Text layer is unavailable');
    await page.mouse.move(textBox.x + textBox.width / 2, textBox.y + textBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(textBox.x + textBox.width / 2 + 80, textBox.y + textBox.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect(textStart).not.toHaveValue('0.000');
    const movedStart = Number(await textStart.inputValue()), movedEnd = Number(await textEnd.inputValue());
    expect(Math.abs((movedEnd - movedStart) - Number(trimmedEnd))).toBeLessThan(0.002);

    const secondElement = page.getByLabel('元素轨道 2', { exact: true }).locator('[data-layer-kind="element"]');
    await secondElement.click();
    await expect(secondElement).toHaveAttribute('aria-pressed', 'true');
    await rail.getByRole('button', { name: '元素', exact: true }).click();
    await page.getByRole('button', { name: '上移选中图层', exact: true }).click();
    await expect(page.getByRole('button', { name: /^1\. 椭圆/ })).toBeVisible();
    await page.locator('.studio-header-actions').getByRole('button', { name: '撤销编辑', exact: true }).click();
    await expect(page.getByRole('button', { name: /^1\. 矩形/ })).toBeVisible();

    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    const saved = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    if (!saved.ok || !saved.value?.edit.timeline) throw new Error('Saved layer timeline did not reopen');
    expect(saved.value.edit.timeline.texts).toHaveLength(1);
    expect(saved.value.edit.timeline.texts?.[0].start).toBeGreaterThan(0);
    expect(saved.value.edit.timeline.elements?.map(layer => layer.kind)).toEqual(['rectangle', 'ellipse']);

    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await openRecorder(page, clip.id);
    await expect(page.getByLabel('文字字幕轨道', { exact: true }).locator('[data-layer-kind="text"]')).toHaveCount(1);
    await expect(page.locator('.studio-overlay-track.element [data-layer-kind="element"]')).toHaveCount(2);
  } finally { await finish(app, root); }
});

test('overlapping captions and elements each move to their own lane', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: false });
    await openRecorder(page, clip.id);
    const rail = page.getByRole('navigation', { name: '编辑工具' });
    await rail.getByRole('button', { name: '文字', exact: true }).click();
    await page.getByRole('button', { name: '添加文字', exact: true }).click();
    await page.getByRole('button', { name: '添加文字', exact: true }).click();
    await rail.getByRole('button', { name: '元素', exact: true }).click();
    await page.getByRole('button', { name: '添加矩形元素', exact: true }).click();
    await page.getByRole('button', { name: '添加椭圆元素', exact: true }).click();

    const labels = ['文字字幕轨道', '文字字幕轨道 2', '元素轨道', '元素轨道 2'];
    for (const label of labels) await expect(page.getByLabel(label, { exact: true })).toHaveCount(1);
    const layout = await page.evaluate(labels => labels.map(label => {
      const track = document.querySelector(`[aria-label="${label}"]`)!;
      const boxes = [...track.querySelectorAll('[data-layer-kind]')].map(clip => clip.getBoundingClientRect());
      return { top: track.getBoundingClientRect().top, noOverlap: boxes.every((box, index) => boxes.slice(index + 1).every(other => box.right <= other.left + 0.5 || other.right <= box.left + 0.5)) };
    }), labels);
    expect(layout.map(lane => lane.noOverlap)).toEqual([true, true, true, true]);
    expect(new Set(layout.map(lane => lane.top)).size).toBe(4);
  } finally { await finish(app, root); }
});
