import { test, expect } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { setup, finish, backToLibrary } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

// A 16 x 9 grid over a 320 x 180 picture: every cell is 20 x 20 px, so one caption box or one wrong
// source instant shows up as named cells instead of as an adjective in a report.
const COLS = 16, ROWS = 9;
type Grid = { width: number; height: number; cells: number[] };

/** Installed in the page, not passed per call, so a canvas and a decoded MP4 are sampled identically. */
async function installSampler(page: Page) {
  const install = (size: { cols: number; rows: number }) => {
    const gridOf = (source: CanvasImageSource, width: number, height: number) => {
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) return undefined;
      context.drawImage(source, 0, 0, width, height);
      const cells: number[] = [];
      for (let row = 0; row < size.rows; row++) for (let column = 0; column < size.cols; column++) {
        const box = context.getImageData(Math.floor(column * width / size.cols), Math.floor(row * height / size.rows),
          Math.ceil(width / size.cols), Math.ceil(height / size.rows)).data;
        let red = 0, green = 0, blue = 0, count = box.length / 4;
        for (let index = 0; index < box.length; index += 4) { red += box[index]; green += box[index + 1]; blue += box[index + 2]; }
        cells.push(Math.round(red / count), Math.round(green / count), Math.round(blue / count));
      }
      return { width, height, cells };
    };
    (window as any).__easyshotGrid = (element: HTMLCanvasElement | HTMLVideoElement) => {
      const width = element instanceof HTMLVideoElement ? element.videoWidth : element.width;
      const height = element instanceof HTMLVideoElement ? element.videoHeight : element.height;
      if (!width || !height) return undefined;
      return gridOf(element, width, height);
    };
    (window as any).__easyshotVideoGrid = async (bytes: Uint8Array, at: number) => {
      const video = document.createElement('video'), url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
      try {
        await new Promise<void>((resolve, reject) => { video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error('无法解码导出视频')); video.src = url; });
        await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = at; });
        return (window as any).__easyshotGrid(video);
      } finally { video.pause(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
    };
  };
  await page.evaluate(install, { cols: COLS, rows: ROWS });
  await page.addInitScript(install, { cols: COLS, rows: ROWS });
}

async function previewGrid(page: Page): Promise<Grid> {
  const grid = await page.getByLabel('实时合成预览', { exact: true }).evaluate(element => (window as any).__easyshotGrid(element));
  if (!grid) throw new Error('预览画布还没画出画面');
  return grid as Grid;
}

/** The rAF loop keeps repainting while a media seek lands, so a frame only counts once it stops changing. */
async function settledGrid(page: Page): Promise<Grid> {
  let previous = await previewGrid(page);
  for (let attempt = 0; attempt < 25; attempt++) {
    await page.waitForTimeout(120);
    const current = await previewGrid(page);
    if (JSON.stringify(previous) === JSON.stringify(current)) return current;
    previous = current;
  }
  throw new Error('预览画面在 3 秒内始终没有稳定');
}

async function exportedGrid(page: Page, file: string, at: number): Promise<Grid> {
  const bytes = [...await readFile(file)];
  const grid = await page.evaluate(async ({ data, seconds }) => (window as any).__easyshotVideoGrid(new Uint8Array(data), seconds), { data: bytes, seconds: at });
  if (!grid) throw new Error(`导出文件在 ${at} 秒没有可解码的画面`);
  return grid as Grid;
}

function differingCells(a: Grid, b: Grid, tolerance: number) {
  const cells: number[] = [];
  for (let index = 0; index < a.cells.length / 3; index++) {
    const delta = Math.abs(a.cells[index * 3] - b.cells[index * 3])
      + Math.abs(a.cells[index * 3 + 1] - b.cells[index * 3 + 1])
      + Math.abs(a.cells[index * 3 + 2] - b.cells[index * 3 + 2]);
    if (delta > tolerance) cells.push(index);
  }
  return cells;
}

function cell(grid: Grid, index: number) { return grid.cells.slice(index * 3, index * 3 + 3).join(','); }
const CENTRE = Math.floor(ROWS / 2) * COLS + Math.floor(COLS / 2);

async function openClip(page: Page, id: string) {
  const cards = page.locator('button.library-open[aria-label^="打开录屏"]');
  const total = await cards.count();
  for (let index = 0; index < total; index++) {
    await cards.nth(index).click();
    const video = page.getByLabel('录制预览', { exact: true });
    await expect(video).toBeVisible();
    if ((await video.getAttribute('src'))?.includes(id)) return;
    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await expect(page.locator('.home')).toBeVisible();
  }
  throw new Error(`媒体库里没有录屏 ${id}`);
}

/**
 * The View select lives in the source card, which only the Background tab renders, while the playhead field
 * only the Speed tab renders. Point the preview at the un-baked screen file so it reads the same bytes
 * the timeline export feeds to ffmpeg; the baked master carries a white test square the source lacks.
 */
async function readRawScreenMaterial(page: Page) {
  await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
  const viewer = page.getByLabel('查看录屏素材', { exact: true });
  if (!await viewer.count()) throw new Error('预览没有可切换的独立屏幕素材，无法与导出对齐比较');
  await viewer.selectOption('screen');
  await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
  await expect(page.getByLabel('时间线播放头（秒）', { exact: true })).toBeVisible();
}

/** The same caption either side of the comparison: authored on 0–600 ms of the output clock. */
function studioTimeline(segments: { start: number; end: number }[], options: { caption?: boolean; zoom?: boolean } = {}) {
  return { source: 'screen', segments,
    camera: { visible: false, x: 0, y: 0, width: 0.25, height: 0.25 },
    cursor: { visible: false, clicks: false, size: 20, color: '#ffff00' },
    ...(options.caption === false ? {} : {
      texts: [{ id: 'cap', text: 'CAP', start: 0, end: 600, x: 0.5, y: 0.5, size: 40, opacity: 100,
        font: 'sans', weight: 'bold', italic: false, align: 'center', color: '#ffffff', background: '#ff00ff' }],
    }),
    // Authored on the source clock, the same window the export chain reads for its crop commands.
    ...(options.zoom ? { composition: { enabled: false, aspect: 'native', width: 320,
      frame: { background: 'solid' as const, color: '#ffffff', colorEnd: '#087f72', padding: 0, radius: 0, shadow: 'none' as const },
      zooms: [{ start: 1100, end: 1300, scale: 2, transition: 0, x: 0.5, y: 0.5, follow: false }] } } : {}),
  };
}

async function saveAndExport(app: ElectronApplication, page: Page, id: string, timeline: ReturnType<typeof studioTimeline>, file: string) {
  const saved = await page.evaluate(async ({ clipId, value }) => {
    const project = await window.easyshot.recordingProject(clipId);
    if (!project.ok || !project.value) throw new Error('缺少录屏项目');
    const result = await window.easyshot.saveRecordingEdit(clipId, { ...project.value.edit, timeline: value }, project.value.revision);
    if (!result.ok) throw new Error(result.error);
    return result.value.revision;
  }, { clipId: id, value: timeline });
  expect(saved).toBeGreaterThan(0);
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
  const exported = await page.evaluate(async ({ clipId, value, revision }) => {
    return await window.easyshot.exportRecordingTimeline(clipId, value, revision, 'mp4');
  }, { clipId: id, value: timeline, revision: saved });
  expect(exported.ok).toBe(true);
}

test('measure whether the paused studio preview and the exported MP4 read the same clock', async () => {
  test.setTimeout(300_000);
  const { app, page, root } = await setup();
  const output = await mkdtemp(join(tmpdir(), 'easyshot-frame-clock-'));
  const reportPath = join(tmpdir(), 'easyshot-frame-clock-report.txt');
  const report: string[] = [];
  try {
    await installSampler(page);

    // The fixture paints the source red before 0.8 s, green before 1.6 s, blue after, so any sampled cell
    // names the source instant it came from.
    const control = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    const trimmed = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    const zoomed = await seedTimelineRecording(page, { audio: false, camera: false, events: false, spatial: true });
    const controlMp4 = join(output, 'control.mp4'), trimmedMp4 = join(output, 'trimmed.mp4'), zoomMp4 = join(output, 'zoom.mp4');
    await saveAndExport(app, page, control.id, studioTimeline([{ start: 0, end: control.durationMs }]), controlMp4);
    await saveAndExport(app, page, trimmed.id, studioTimeline([{ start: 1000, end: 2400 }]), trimmedMp4);
    await saveAndExport(app, page, zoomed.id, studioTimeline([{ start: 1000, end: 2400 }], { caption: false, zoom: true }), zoomMp4);

    await backToLibrary(page);
    await openClip(page, control.id);
    await readRawScreenMaterial(page);
    // Nothing was cut, so the source instant and the output instant are the same number here.
    for (const head of [0.2, 0.4, 0.8]) {
      await page.getByLabel('时间线播放头（秒）', { exact: true }).fill(String(head));
      const preview = await settledGrid(page);
      const exported = await exportedGrid(page, controlMp4, head);
      const strict = differingCells(preview, exported, 0), real = differingCells(preview, exported, 60);
      report.push(`控制组 整段保留 播放头 ${head}s = 导出 ${head}s：预览中心格[${cell(preview, CENTRE)}] 导出中心格[${cell(exported, CENTRE)}]`
        + ` 完全不等 ${strict.length}/144 格，明显不等 ${real.length}/144 格${real.length ? ` 首若干=${real.slice(0, 8)}` : ''}`);
    }

    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await expect(page.locator('.home')).toBeVisible();
    await openClip(page, trimmed.id);
    await readRawScreenMaterial(page);
    // The playhead field is an instant of the original recording; the exported file counts from the cut.
    // Both pictures hold source instant 1.2 s and 1.4 s, which the export states as 0.2 s and 0.4 s.
    for (const [head, exportedAt] of [[1.2, 0.2], [1.4, 0.4]] as const) {
      await page.getByLabel('时间线播放头（秒）', { exact: true }).fill(String(head));
      const first = await settledGrid(page);
      await page.getByLabel('时间线播放头（秒）', { exact: true }).fill('2.2');
      await settledGrid(page);
      await page.getByLabel('时间线播放头（秒）', { exact: true }).fill(String(head));
      const again = await settledGrid(page);
      const exported = await exportedGrid(page, trimmedMp4, exportedAt);
      const strict = differingCells(first, again, 0), real = differingCells(first, exported, 60);
      report.push(`裁剪组 保留 1.0–2.4s 播放头 ${head}s 对应导出 ${exportedAt}s（同一源时刻）：预览中心格[${cell(first, CENTRE)}] 导出中心格[${cell(exported, CENTRE)}]`
        + ` 同 t 乱序重访不等 ${strict.length}/144 格，预览与导出明显不等 ${real.length}/144 格${real.length ? ` 首若干=${real.slice(0, 8)}` : ''}`);
    }
    // The zoom window is 1.1–1.3 s of the original recording. Probe C compares the same source instant
    // again, so a mismatch can only come from the layer clock, never from the picture behind it.
    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await expect(page.locator('.home')).toBeVisible();
    await openClip(page, zoomed.id);
    await readRawScreenMaterial(page);
    await page.getByLabel('时间线播放头（秒）', { exact: true }).fill('1.2');
    const previewZoom = await settledGrid(page);
    const exportedZoom = await exportedGrid(page, zoomMp4, 0.2);
    const zoomCells = differingCells(previewZoom, exportedZoom, 60);
    report.push(`缩放组 保留 1.0–2.4s 缩放区间 1.1–1.3s 播放头 1.2s 对应导出 0.2s（同一源时刻）：预览中心格[${cell(previewZoom, CENTRE)}] 导出中心格[${cell(exportedZoom, CENTRE)}]`
      + ` 明显不等 ${zoomCells.length}/144 格${zoomCells.length ? ` 首若干=${zoomCells.slice(0, 8)}` : ''}`);

    // Control for the zoom: the same clip and the same zoom window, nothing cut, so the two clocks are
    // the same number. Any cell left over here is canvas-vs-ffmpeg rendering, not the clock.
    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await expect(page.locator('.home')).toBeVisible();
    const fullMp4 = join(output, 'zoom-full.mp4');
    await saveAndExport(app, page, zoomed.id, studioTimeline([{ start: 0, end: zoomed.durationMs }], { caption: false, zoom: true }), fullMp4);
    await openClip(page, zoomed.id);
    await readRawScreenMaterial(page);
    await page.getByLabel('时间线播放头（秒）', { exact: true }).fill('1.2');
    const previewFull = await settledGrid(page);
    const exportedFull = await exportedGrid(page, fullMp4, 1.2);
    const fullCells = differingCells(previewFull, exportedFull, 60);
    report.push(`缩放对照 整段保留 缩放区间 1.1–1.3s 播放头 1.2s = 导出 1.2s：预览中心格[${cell(previewFull, CENTRE)}] 导出中心格[${cell(exportedFull, CENTRE)}]`
      + ` 明显不等 ${fullCells.length}/144 格${fullCells.length ? ` 首若干=${fullCells.slice(0, 8)}` : ''}`);
  } finally {
    await writeFile(reportPath, report.join('\n'));
    await finish(app, root);
    await rm(output, { recursive: true, force: true });
  }
  expect(report.length).toBe(7);
});
