import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setup, finish, openRecorder } from './annotation-fixture';
import { seedTimelineRecording, decodedRecordingPixels as decodedPixels } from './recording-timeline-fixture';
import { allowProjectWrite, refuseProjectWrite, writeFault } from './project-write-fault';
import { ffmpeg, ffprobe, h264Encoder } from '../fixtures/media-engine';
const exec = promisify(execFile);

for (const side of ['左', '右']) {
  test(`reversed toolbar trims the displayed ${side} side of the playhead`, async () => {
    const { app, page, root } = await setup();
    try {
      const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
      await openRecorder(page, clip.id);
      await page.getByRole('button', { name: '倒放主轨', exact: true }).click();
      await page.getByLabel('时间线快速定位（秒）', { exact: true }).fill('0.6');
      await page.getByRole('button', { name: `裁掉播放头${side}侧`, exact: true }).click();
      const boundary = page.getByRole('slider', { name: `片段 1 ${side === '左' ? '终点' : '起点'}手柄`, exact: true });
      await expect(boundary).toHaveAttribute('aria-valuenow', String(clip.durationMs - 600));
      await expect(page.getByRole('alert')).toHaveCount(0);
    } finally { await finish(app, root); }
  });
}

test('toolbar moves and deletes the clicked segment after zooming and scrolling', async ({}, info) => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    await openRecorder(page, clip.id);
    await page.getByLabel('时间线快速定位（秒）', { exact: true }).fill('0.6');
    await page.getByRole('button', { name: '拆分', exact: true }).click();
    await page.getByRole('button', { name: '放大时间线', exact: true }).click();
    await page.getByRole('button', { name: '放大时间线', exact: true }).click();
    await page.locator('.studio-timeline-scroll').evaluate(element => { element.scrollLeft = element.scrollWidth - element.clientWidth; });
    const track = page.getByLabel('片段轨道', { exact: true });
    const box = (await track.locator('.studio-clip').nth(1).boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.8, box.y + box.height / 2);
    await expect(track.locator('.studio-clip').nth(1)).toHaveClass(/selected/);
    await page.getByRole('button', { name: '前移选中片段', exact: true }).click();
    await expect(page.getByRole('slider', { name: '片段 1 起点手柄', exact: true })).toHaveAttribute('aria-valuenow', '600');
    await page.getByRole('button', { name: '后移选中片段', exact: true }).click();
    await expect(page.getByRole('slider', { name: '片段 2 起点手柄', exact: true })).toHaveAttribute('aria-valuenow', '600');
    await page.getByRole('button', { name: '适合时间线', exact: true }).click();
    await page.getByRole('button', { name: '镜像主轨', exact: true }).click();
    await expect(page.getByRole('button', { name: '镜像主轨', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: '旋转主轨 90°', exact: true }).click();
    await expect(page.getByRole('button', { name: '旋转主轨 180°', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '打开主轨裁剪', exact: true }).click();
    await expect(page.getByLabel('编辑设置', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '删除选中片段', exact: true }).click();
    await expect(track.locator('.studio-clip')).toHaveCount(1);
    await expect(page.getByRole('button', { name: '删除选中片段', exact: true })).toBeDisabled();
    await expect.poll(() => page.getByLabel('录制预览', { exact: true }).evaluate(video => (video as HTMLVideoElement).currentTime)).toBeLessThanOrEqual(0.6);
    await page.screenshot({ path: info.outputPath('timeline-toolbar.png') });
  } finally { await finish(app, root); }
});

test('reversed timeline displays and cuts the segment under the pointer', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    await openRecorder(page, clip.id);
    await page.getByRole('button', { name: '倒放主轨', exact: true }).click();
    const track = page.getByLabel('片段轨道', { exact: true }), box = (await track.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height / 2);
    await page.getByRole('button', { name: '拆分', exact: true }).click();
    await expect(track.locator('.studio-clip')).toHaveCount(2);
    const rightSource = track.locator('.studio-clip').nth(1);
    expect(await rightSource.evaluate(clip => {
      const box = clip.getBoundingClientRect(), track = clip.parentElement!.getBoundingClientRect();
      return { left: (box.left - track.left) / track.width, width: box.width / track.width };
    })).toEqual(expect.objectContaining({ left: expect.any(Number), width: expect.any(Number) }));
    const rightBox = (await rightSource.boundingBox())!;
    expect((rightBox.x - box.x) / box.width).toBeCloseTo(0, 2);
    expect(rightBox.width / box.width).toBeCloseTo(0.3, 2);
  } finally { await finish(app, root); }
});

test('trim handles convert output drag distance to source time at 2x', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    await page.getByRole('button', { name: '输出速率 2 倍', exact: true }).click();
    await page.getByLabel('主轨磁吸', { exact: true }).locator('..').click();
    await expect(page.getByLabel('主轨磁吸', { exact: true })).not.toBeChecked();
    const track = page.getByLabel('片段轨道', { exact: true }), box = (await track.boundingBox())!;
    const handle = page.getByRole('slider', { name: '片段 1 起点手柄', exact: true }), handleBox = (await handle.boundingBox())!;
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    await page.mouse.down();await page.mouse.move(handleBox.x + handleBox.width / 2 + box.width * 0.2, handleBox.y + handleBox.height / 2, { steps: 5 });await page.mouse.up();
    expect(Number(await handle.getAttribute('aria-valuenow'))).toBeCloseTo(clip.durationMs * 0.2, -1);
  } finally { await finish(app, root); }
});

test('preview scrubbing updates the cut head and the preview transport plays video', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    await openRecorder(page, clip.id);
    await page.getByLabel('录制预览进度', { exact: true }).fill('0.6');
    await expect(page.getByLabel('时间线快速定位（秒）', { exact: true })).toHaveValue('0.6');
    await page.getByRole('button', { name: '拆分', exact: true }).click();
    await expect(page.getByRole('slider', { name: '片段 1 终点手柄', exact: true })).toHaveAttribute('aria-valuenow', '600');
    await page.getByRole('button', { name: '播放录制预览', exact: true }).click();
    await expect.poll(() => page.getByLabel('录制预览', { exact: true }).evaluate(video => (video as HTMLVideoElement).paused)).toBe(false);
    await page.getByRole('button', { name: '暂停录制预览', exact: true }).click();
    await expect.poll(() => page.getByLabel('录制预览', { exact: true }).evaluate(video => (video as HTMLVideoElement).paused)).toBe(true);
    await page.getByLabel('时间线快速定位（秒）', { exact: true }).fill(String(clip.durationMs / 1000));
    await page.getByRole('button', { name: '播放录制预览', exact: true }).click();
    await expect.poll(() => page.getByLabel('录制预览', { exact: true }).evaluate(video => (video as HTMLVideoElement).currentTime)).toBeLessThan(0.6);
  } finally { await finish(app, root); }
});

for (const speed of [0.75, 2]) {
  test(`timeline cuts at the clicked output position at ${speed}x and supports undo and redo`, async () => {
    const { app, page, root } = await setup();
    try {
      const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
      await openRecorder(page, clip.id);
      await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
      await page.getByRole('button', { name: `输出速率 ${speed} 倍`, exact: true }).click();
      const track = page.getByLabel('片段轨道', { exact: true });
      const box = (await track.boundingBox())!;
      await page.mouse.click(box.x + box.width * 0.4, box.y + box.height / 2);
      await page.getByRole('button', { name: '拆分', exact: true }).click();
      await expect(track.locator('.studio-clip')).toHaveCount(2);
      const bounds = await track.locator('.studio-clip').evaluateAll(clips => clips.map(clip => {
        const track = clip.parentElement!.getBoundingClientRect(), box = clip.getBoundingClientRect();
        return { left: (box.left - track.left) / track.width, width: box.width / track.width };
      }));
      expect(bounds[0].width).toBeCloseTo(0.4, 2);
      expect(bounds[1].left).toBeCloseTo(0.4, 2);
      expect(bounds[1].width).toBeCloseTo(0.6, 2);
      await page.getByRole('button', { name: '撤销编辑', exact: true }).click();
      await expect(track.locator('.studio-clip')).toHaveCount(1);
      await page.getByRole('button', { name: '重做编辑', exact: true }).click();
      await expect(track.locator('.studio-clip')).toHaveCount(2);
    } finally { await finish(app, root); }
  });
}

test('timeline quick locate and ruler keyboard use the output clock after speed changes', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    await page.getByRole('button', { name: '输出速率 2 倍', exact: true }).click();
    const locate = page.getByLabel('时间线快速定位（秒）', { exact: true });
    const ruler = page.getByRole('slider', { name: '时间线标尺', exact: true });
    await locate.fill('0.4');
    await expect(ruler).toHaveAttribute('aria-valuenow', '400');
    await expect.poll(() => page.getByLabel('录制预览', { exact: true }).evaluate(video => (video as HTMLVideoElement).currentTime)).toBeCloseTo(0.8, 2);
    await ruler.focus();await page.keyboard.press('ArrowRight');
    await expect(locate).toHaveValue('0.5');
    await expect.poll(() => page.getByLabel('录制预览', { exact: true }).evaluate(video => (video as HTMLVideoElement).currentTime)).toBeCloseTo(1, 2);
  } finally { await finish(app, root); }
});

test('recording media preserves full, suffix, open, clamped and invalid HTTP byte ranges and HEAD metadata', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false });
    for (const role of ['', '/screen']) {
      const bytes = await readFile(join(root, 'recordings/projects', clip.id, `${role ? 'screen' : 'master'}.webm`));
      const requests = [
        { range: null, method: 'GET' }, { range: 'bytes=10-19', method: 'GET' },
        { range: 'bytes=-13', method: 'GET' }, { range: `bytes=${bytes.length - 10}-`, method: 'GET' },
        { range: `bytes=${bytes.length - 6}-${bytes.length + 10}`, method: 'GET' },
        ...['bytes=1-0', 'bytes=-0', 'bytes=-', `bytes=${bytes.length}-`, 'bytes=bad', 'bytes=0-1,3-4', 'bytes=999999999999999999999-'].map(range => ({ range, method: 'GET' })),
        { range: 'bytes=10-19', method: 'HEAD' },
      ];
      const responses = await app.evaluate(async ({ net }, { id, role, requests }) => {
        const result = [];
        for (const request of requests) {
          const response = await net.fetch(`easyshot-media://recording/${id}${role}`, { method: request.method, headers: request.range === null ? {} : { Range: request.range } });
          result.push({ status: response.status, range: response.headers.get('content-range'), length: response.headers.get('content-length'),
            accepts: response.headers.get('accept-ranges'), cors: response.headers.get('access-control-allow-origin'), bytes: [...new Uint8Array(await response.arrayBuffer())] });
        }
        return result;
      }, { id: clip.id, role, requests });
      const expected = (start: number, end: number) => ({ status: 206, range: `bytes ${start}-${end}/${bytes.length}`, length: String(end - start + 1), accepts: 'bytes', cors: 'null', bytes: [...bytes.subarray(start, end + 1)] });
      expect(responses[0]).toEqual({ ...expected(0, bytes.length - 1), status: 200, range: null });
      expect(responses[1]).toEqual(expected(10, 19)); expect(responses[2]).toEqual(expected(bytes.length - 13, bytes.length - 1));
      expect(responses[3]).toEqual(expected(bytes.length - 10, bytes.length - 1)); expect(responses[4]).toEqual(expected(bytes.length - 6, bytes.length - 1));
      for (const response of responses.slice(5, -1)) expect(response).toEqual({ status: 416, range: `bytes */${bytes.length}`, length: '0', accepts: 'bytes', cors: 'null', bytes: [] });
      expect(responses.at(-1)).toEqual({ ...responses[0], bytes: [] });
    }
  } finally { await finish(app, root); }
});

test('editable recordings expose a thumbnail timeline and keyboard-operable split, remove and layer controls', async () => {
  const { app, page, root } = await setup();
  try {
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas');canvas.width = 320;canvas.height = 180;
      const context = canvas.getContext('2d')!;
      const timer = setInterval(() => { context.fillStyle = '#0000ff';context.fillRect(0, 0, 320, 180); }, 30);
      const stream = canvas.captureStream(30), recorder = new MediaRecorder(stream), chunks: Blob[] = [];
      recorder.ondataavailable = event => chunks.push(event.data);
      const stopped = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
      recorder.start();await new Promise(resolve => setTimeout(resolve, 1500));recorder.stop();await stopped;
      clearInterval(timer);stream.getTracks().forEach(track => track.stop());
      const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
      const result = await window.easyshot.beginRecordingProject({ width: 320, height: 180, fps: 30, effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } });
      if (!result.ok) throw new Error(result.error);
      for (const asset of ['master', 'screen'] as const) {
        const append = await window.easyshot.appendRecordingAsset(result.value, asset, bytes);if (!append.ok) throw new Error(append.error);
      }
      const finished = await window.easyshot.finishRecordingProject(result.value, 1500, []);if (!finished.ok) throw new Error(finished.error);
    });
    const result = await page.evaluate(() => window.easyshot.recordings());if (!result.ok) throw new Error(result.error);
    await openRecorder(page, result.value[0].id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    await expect(page.getByLabel('录屏缩略图时间线', { exact: true })).toBeVisible();
    await expect(page.getByLabel('录屏缩略图时间线', { exact: true }).getByRole('img')).toHaveCount(3);
    await expect(page.getByRole('button', { name: '在播放头拆分', exact: true })).toBeVisible();
    const project = await page.evaluate(id => window.easyshot.recordingProject(id), result.value[0].id);
    expect(project.ok && project.value?.events).toEqual([]);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '缩放', exact: true }).click();
    await expect(page.getByText('还没有缩放区间', { exact: false })).toBeVisible();
  } finally { await finish(app, root); }
});

test('multi-segment output has exact order, continuous PTS, synchronized audio and genuinely edited camera/cursor pixels without changing sources', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-s2-output-'));
  try {
    const clip = await seedTimelineRecording(page), folder = join(root, 'recordings/projects', clip.id);
    const originals = await Promise.all(['master', 'screen', 'camera'].map(role => readFile(join(folder, `${role}.webm`))));
    await openRecorder(page, clip.id);
    // Save camera bounds of 5%, 5%, 25%, 25% as fractions and a yellow cursor, then reopen the editor.
    const seeded = await page.evaluate(async id => {
      const project = await window.easyshot.recordingProject(id);if (!project.ok || !project.value) throw new Error(project.error ?? 'Missing project');
      const timeline = { source: 'screen' as const, segments: [{ start: 0, end: project.value.durationMs }], camera: { visible: true, x: 0.05, y: 0.05, width: 0.25, height: 0.25 }, cursor: { visible: true, clicks: false, size: 20, color: '#ffff00' } };
      return window.easyshot.saveRecordingEdit(id, { ...project.value.edit, timeline }, project.value.revision);
    }, clip.id);
    if (!seeded.ok) throw new Error(seeded.error);
    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    await expect(page.getByLabel('录屏缩略图时间线', { exact: true }).getByRole('img')).toHaveCount(3);
    await expect.poll(() => page.getByLabel('录屏缩略图时间线', { exact: true }).getByRole('img').evaluateAll(images => images.every(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
    const thumbnails = await page.getByLabel('录屏缩略图时间线', { exact: true }).getByRole('img').evaluateAll(images => images.map(image => {
      const canvas = document.createElement('canvas');canvas.width = 160;canvas.height = 90;
      const context = canvas.getContext('2d')!;context.drawImage(image as HTMLImageElement, 0, 0);return [...context.getImageData(80, 45, 1, 1).data];
    }));
    const range = await app.evaluate(async ({ net }, id) => {
      const response = await net.fetch(`easyshot-media://recording/${id}`, { headers: { Range: 'bytes=10-19' } });
      return { status: response.status, range: response.headers.get('content-range'), bytes: [...new Uint8Array(await response.arrayBuffer())] };
    }, clip.id);
    expect(range).toEqual({ status: 206, range: `bytes 10-19/${originals[0].length}`, bytes: [...originals[0].subarray(10, 20)] });
    expect(thumbnails[0][0]).toBeGreaterThan(200);expect(thumbnails[1][1]).toBeGreaterThan(200);expect(thumbnails[2][2]).toBeGreaterThan(200);
    await page.getByLabel('时间线播放头（秒）', { exact: true }).fill('0.6');await page.getByRole('button', { name: '在播放头拆分', exact: true }).click();
    await page.getByLabel('选择片段', {exact:true}).selectOption('1');
    await page.getByLabel('时间线播放头（秒）', { exact: true }).fill('1.7');await page.getByRole('button', { name: '在播放头拆分', exact: true }).click();
    await page.getByLabel('选择片段', {exact:true}).selectOption('1');
    await page.getByRole('button', { name: '删除片段 2', exact: true }).click();await page.getByLabel('片段 2 终点（秒）', { exact: true }).fill('2.3');
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
    await page.getByLabel('时间线画面来源', { exact: true }).selectOption('screen');
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    await page.getByRole('button', { name: '生成时间线预览', exact: true }).click();
    const preview = page.getByLabel('时间线渲染预览', { exact: true });
    await expect(preview).toBeVisible();await expect.poll(() => preview.evaluate(v => (v as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(2);
    const samples = [];
    for (const at of [0.4, 0.9]) samples.push(await preview.evaluate(async (element, at) => {
      const video = element as HTMLVideoElement;
      const seek = new Promise<void>(resolve => video.addEventListener('seeked', () => resolve(), { once: true }));video.currentTime = at;await seek;
      const c = document.createElement('canvas');c.width = 320;c.height = 180;const context = c.getContext('2d')!;context.drawImage(video, 0, 0);
      return [[160, 60], [40, 25], [290, 150], [at < 0.6 ? 71 : 231, 81]].map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]);
    }, at));
    expect(samples[0][0][0]).toBeGreaterThan(200);expect(samples[1][0][2]).toBeGreaterThan(200);
    for (const sample of samples) { expect(sample[1][1]).toBeGreaterThan(200);expect(sample[1][2]).toBeGreaterThan(200);expect(sample[3][0]).toBeGreaterThan(180);expect(sample[3][1]).toBeGreaterThan(180);expect(sample[3][2]).toBeLessThan(70); }
    expect(samples[0][2][0]).toBeGreaterThan(200);expect(samples[1][2][2]).toBeGreaterThan(200);
    const mp4 = join(output, 'timeline.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, mp4);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    const info = JSON.parse((await exec(ffprobe, ['-v', 'error', '-show_streams', '-show_frames', '-show_format', '-of', 'json', mp4])).stdout);
    const frames = info.frames.filter((frame: { media_type: string }) => frame.media_type === 'video'), pts = frames.map((frame: { best_effort_timestamp_time: string }) => Number(frame.best_effort_timestamp_time));
    expect(frames).toHaveLength(36);expect(Math.abs(Number(info.format.duration) - 1.2)).toBeLessThan(0.08);
    for (let i = 1; i < pts.length; i++) expect(Math.abs(pts[i] - pts[i - 1] - 1 / 30)).toBeLessThan(0.002);
    const decoded = (await exec(ffmpeg, ['-v', 'error', '-i', mp4, '-map', '0:a:0', '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '1', '-f', 'wav', 'pipe:1'], { encoding: 'buffer', maxBuffer: 2 * 1024 * 1024 })).stdout;
    const start = decoded.indexOf(Buffer.from('data')) + 8;
    for (const [from, frequency] of [[0.15, 440], [0.8, 1320]]) {
      const count = Math.floor(48000 * 0.2), offset = Math.floor(from * 48000);let real = 0, imaginary = 0, skipped = 0, skippedImaginary = 0;
      for (let i = 0; i < count; i++) {
        const value = decoded.readInt16LE(start + (offset + i) * 2) / 32768;
        const phase = 2 * Math.PI * frequency * i / 48000, skipPhase = 2 * Math.PI * 880 * i / 48000;
        real += value * Math.cos(phase);imaginary += value * Math.sin(phase);skipped += value * Math.cos(skipPhase);skippedImaginary += value * Math.sin(skipPhase);
      }
      expect(2 * Math.hypot(real, imaginary) / count).toBeGreaterThan(0.15);expect(2 * Math.hypot(real, imaginary) / count).toBeLessThan(0.25);
      expect(2 * Math.hypot(skipped, skippedImaginary) / count).toBeLessThan(0.03);
    }
    expect(await Promise.all(['master', 'screen', 'camera'].map(role => readFile(join(folder, `${role}.webm`))))).toEqual(originals);
    const project = await page.evaluate(id => window.easyshot.recordingProject(id), clip.id);
    expect(project.ok && project.value?.version).toBe(2);
    const src = await preview.getAttribute('src');
    await page.getByLabel('时间线画面来源', { exact: true }).selectOption('master');
    await expect(preview).toHaveCount(0);
    await expect.poll(() => app.evaluate(async ({ net }, url) => (await net.fetch(url!, { method: 'HEAD' })).status, src)).toBe(404);
    page.once('dialog', dialog => dialog.accept());await page.getByRole('button', { name: '还原已保存时间线', exact: true }).click();
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('timeline validation and save failures preserve drafts; version 2 settings reopen after a complete application restart', async () => {
  const fixture = await setup();let { app, page } = fixture;const { root } = fixture;
  try {
    const clip = await seedTimelineRecording(page, { camera: false, audio: false, events: false }), folder = join(root, 'recordings/projects', clip.id), manifest = join(folder, 'project.json'), before = await readFile(manifest);
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    await page.getByLabel('片段 1 终点（秒）', { exact: true }).fill('0.05');await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('100 毫秒');await expect(page.getByRole('alert')).toBeFocused();
    await expect(page.getByLabel('片段 1 终点（秒）', { exact: true })).toHaveValue('0.05');expect(await readFile(manifest)).toEqual(before);
    await page.getByLabel('片段 1 终点（秒）', { exact: true }).fill('0.6');
    page.once('dialog', dialog => dialog.dismiss());await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await expect(page.getByLabel('片段 1 终点（秒）', { exact: true })).toHaveValue('0.6');
    await refuseProjectWrite(folder);await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText(writeFault);expect(await readFile(manifest)).toEqual(before);await allowProjectWrite(folder);
    await page.getByRole('button', { name: '保存时间线编辑', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线和图层设置已保存' })).toBeVisible();
    await app.close();app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });page = await app.firstWindow();
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    await expect(page.getByLabel('片段 1 终点（秒）', { exact: true })).toHaveValue('0.6');
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '缩放', exact: true }).click();
    await expect(page.getByText('还没有缩放区间', { exact: false })).toBeVisible();
  } finally { await finish(app, root); }
});

test('cancellation during project validation is honored before the conversion process starts', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { camera: false, audio: false, events: false });
    await app.evaluate(({ app }) => {
      const module = process.getBuiltinModule('path').join(app.getAppPath(), 'dist-electron/electron/recording-projects.js');
      const { RecordingProjectStore } = process.getBuiltinModule('module').createRequire(module)(module);
      const load = RecordingProjectStore.prototype.load;
      RecordingProjectStore.prototype.load = async function(id: string) { await new Promise(resolve => setTimeout(resolve, 250));return load.call(this, id); };
    });
    const result = await page.evaluate(async id => {
      const timeline = { source: 'master' as const, segments: [{ start: 0, end: 1000 }], camera: { visible: false, x: 0, y: 0, width: 0.25, height: 0.25 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' } };
      const pending = window.easyshot.previewRecordingTimeline(id, timeline, 0);await window.easyshot.cancelExport();return pending;
    }, clip.id);
    expect(result.ok).toBe(false);expect(!result.ok && result.error).toContain('取消');
  } finally { await finish(app, root); }
});

test('preview tokens are released idempotently even when cleanup requests overlap', async () => {
  const { app, page, root } = await setup();
  try {
    const clip = await seedTimelineRecording(page, { camera: false, audio: false, events: false });
    const result = await page.evaluate(async id => {
      const timeline = { source: 'master' as const, segments: [{ start: 0, end: 600 }], camera: { visible: false, x: 0, y: 0, width: 0.25, height: 0.25 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffff00' } };
      const preview = await window.easyshot.previewRecordingTimeline(id, timeline, 0);
      if (!preview.ok) throw new Error(preview.error);
      const releases = await Promise.all([window.easyshot.releaseRecordingPreview(preview.value), window.easyshot.releaseRecordingPreview(preview.value)]);
      return { token: preview.value, releases };
    }, clip.id);
    expect(result.releases).toEqual([{ ok: true, value: undefined }, { ok: true, value: undefined }]);
    expect(await app.evaluate(async ({ net }, token) => (await net.fetch(`easyshot-media://preview/${token}`)).status, result.token)).toBe(404);
  } finally { await finish(app, root); }
});

test('keyboard-reordered silent MP4 and GIF preserve master pixels; raw mode really removes independent camera and baked master overlays', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-s2-silent-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: true, events: false });
    await openRecorder(page, clip.id);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    await page.getByLabel('时间线播放头（秒）', { exact: true }).fill('0');
    await page.getByLabel('时间线播放头', { exact: true }).focus();await page.keyboard.press('ArrowRight');
    await expect(page.getByLabel('时间线播放头（秒）', { exact: true })).toHaveValue('0.001');
    await page.getByLabel('时间线播放头（秒）', { exact: true }).fill('0.6');await page.getByRole('button', { name: '在播放头拆分', exact: true }).click();
    await page.getByLabel('选择片段', {exact:true}).selectOption('1');
    await page.getByLabel('片段 2 起点（秒）', { exact: true }).fill('1.7');await page.getByLabel('片段 2 终点（秒）', { exact: true }).fill('2.3');
    await page.getByRole('button', { name: '前移片段 2', exact: true }).focus();await page.keyboard.press('Enter');
    await expect(page.getByLabel('片段 1 起点（秒）', { exact: true })).toHaveValue('1.7');
    await page.getByLabel('选择片段', {exact:true}).selectOption('1');
    await expect(page.getByLabel('片段 2 起点（秒）', { exact: true })).toHaveValue('0');
    // Check in Background that the source remains locked to the master track.
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
    await expect(page.getByLabel('时间线画面来源', { exact: true })).toHaveValue('master');
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    const mp4 = join(output, 'master.mp4'), gif = join(output, 'master.gif'), raw = join(output, 'raw.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, mp4);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '时间线 MP4 已导出' })).toBeVisible();
    const metadata = JSON.parse((await exec(ffprobe, ['-v', 'error', '-show_streams', '-count_frames', '-of', 'json', mp4])).stdout);
    expect(metadata.streams).toHaveLength(1);expect(metadata.streams[0].nb_read_frames).toBe('36');
    const first = await decodedPixels(page, mp4, 0.2, [[160, 60], [290, 150], [20, 20]]), last = await decodedPixels(page, mp4, 0.9, [[160, 60]]);
    expect(first[0][2]).toBeGreaterThan(200);expect(last[0][0]).toBeGreaterThan(200);
    expect(first[1][1]).toBeGreaterThan(200);expect(first[1][2]).toBeGreaterThan(200);expect(Math.min(...first[2])).toBeGreaterThan(200);
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, gif);
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 GIF', exact: true }).click();await expect(page.getByRole('status').filter({ hasText: '时间线 GIF 已导出' })).toBeVisible();
    const bytes = await readFile(gif);expect(bytes.subarray(0, 6).toString()).toBe('GIF89a');expect(bytes.includes(Buffer.from('NETSCAPE2.0'))).toBe(true);
    const animation = JSON.parse((await exec(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', gif])).stdout);
    expect(animation.streams).toHaveLength(1);expect(animation.streams[0].codec_name).toBe('gif');expect(animation.streams[0].nb_read_frames).toBe('14');
    expect(Math.abs(Number(animation.format.duration) - 1.2)).toBeLessThan(0.12);
    const decodedGif = join(output, 'decoded-gif.mp4');
    await exec(ffmpeg, ['-v', 'error', '-i', gif, '-c:v', h264Encoder, decodedGif]);
    expect((await decodedPixels(page, decodedGif, 0.2, [[160, 60]]))[0][2]).toBeGreaterThan(200);expect((await decodedPixels(page, decodedGif, 0.9, [[160, 60]]))[0][0]).toBeGreaterThan(200);
    // Export the same segments from the independent screen track with the camera overlay disabled.
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, raw);
    const rawExport = await page.evaluate(async id => window.easyshot.exportRecordingTimeline(id, {
      source: 'screen', segments: [{ start: 1700, end: 2300 }, { start: 0, end: 600 }],
      camera: { visible: false, x: 0.75, y: 0.65, width: 0.23, height: 0.32 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' },
    }, 0, 'mp4'), clip.id);
    if (!rawExport.ok) throw new Error(rawExport.error);
    for (const pixel of await decodedPixels(page, raw, 0.2, [[290, 150], [20, 20]])) { expect(pixel[2]).toBeGreaterThan(200);expect(pixel[1]).toBeLessThan(70);expect(pixel[0]).toBeLessThan(70); }
    const browserWindow = await app.browserWindow(page);await browserWindow.evaluate(window => window.setContentSize(1000, 700));
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '导出时间线 MP4', exact: true }).scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '背景', exact: true }).click();
    await page.getByLabel('时间线画面来源', { exact: true }).scrollIntoViewIfNeeded();
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('source-timed cursor state, size, click expiration and pointer exit replay correctly across reversed cuts', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-s2-events-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: true }), file = join(output, 'events.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
    const result = await page.evaluate(id => window.easyshot.exportRecordingTimeline(id, {
      source: 'screen', segments: [{ start: 1700, end: 2400 }, { start: 200, end: 1000 }],
      camera: { visible: false, x: 0, y: 0, width: 0.25, height: 0.25 }, cursor: { visible: true, clicks: true, size: 40, color: '#ff00ff' },
    }, 0, 'mp4'), clip.id);
    expect(result.ok).toBe(true);
    const beforeClick = await decodedPixels(page, file, 0.05, [[221, 71], [209, 59]]);
    const duringClick = await decodedPixels(page, file, 0.2, [[221, 71], [209, 59]]);
    const afterExit = await decodedPixels(page, file, 0.6, [[221, 71], [209, 59]]);
    const earlierCut = await decodedPixels(page, file, 0.9, [[61, 71], [49, 59], [221, 71]]);
    const expired = await decodedPixels(page, file, 1.48, [[49, 59]]);
    for (const pixel of [beforeClick[0], duringClick[0], duringClick[1], afterExit[1], earlierCut[0], earlierCut[1]]) { expect(pixel[0]).toBeGreaterThan(180);expect(pixel[1]).toBeLessThan(70);expect(pixel[2]).toBeGreaterThan(180); }
    for (const pixel of [beforeClick[1], afterExit[0]]) { expect(pixel[0]).toBeLessThan(70);expect(pixel[2]).toBeGreaterThan(200); }
    expect(earlierCut[2][0]).toBeGreaterThan(200);expect(earlierCut[2][2]).toBeLessThan(70);
    expect(expired[0][1]).toBeGreaterThan(200);expect(expired[0][0]).toBeLessThan(70);expect(expired[0][2]).toBeLessThan(70);
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});

test('invalid/stale edits are rejected before a dialog; busy jobs and dialog cancellation never overwrite existing output', async () => {
  const { app, page, root } = await setup(), output = await mkdtemp(join(tmpdir(), 'easyshot-s2-failure-'));
  try {
    const clip = await seedTimelineRecording(page, { audio: false, camera: false, events: false }), file = join(output, 'keep.mp4');
    await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => { throw new Error('Unexpected save dialog'); }; });
    const invalid = await page.evaluate(async id => {
      const timeline = { source: 'screen' as const, segments: [{ start: 0, end: 600 }], camera: { visible: false, x: 0, y: 0, width: 0.25, height: 0.25 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffff00' } };
      const results = [];
      for (const value of [
        { ...timeline, segments: [{ start: 0, end: 99 }] },
        { ...timeline, camera: { ...timeline.camera, visible: true } },
        { ...timeline, cursor: { ...timeline.cursor, visible: true } },
      ]) results.push(await window.easyshot.exportRecordingTimeline(id, value, 0, 'mp4'));
      return results;
    }, clip.id);
    for (const result of invalid) { expect(result.ok).toBe(false);expect(!result.ok && result.error).not.toContain('Unexpected save dialog'); }
    const draft = { source: 'master' as const, segments: [{ start: 0, end: 600 }], camera: { visible: false, x: 0, y: 0, width: 0.25, height: 0.25 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffff00' } };
    const saved = await page.evaluate(async ({ id, timeline }) => {
      const project = await window.easyshot.recordingProject(id);if (!project.ok || !project.value) throw new Error('Missing project');
      return window.easyshot.saveRecordingEdit(id, { ...project.value.edit, timeline }, 0);
    }, { id: clip.id, timeline: draft });expect(saved.ok).toBe(true);
    const stale = await page.evaluate(({ id, timeline }) => window.easyshot.exportRecordingTimeline(id, timeline, 0, 'mp4'), { id: clip.id, timeline: draft });
    expect(stale.ok).toBe(false);expect(!stale.ok && stale.error).toContain('版本');
    await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' }); });
    expect(await page.evaluate(({ id, timeline }) => window.easyshot.exportRecordingTimeline(id, timeline, 1, 'mp4'), { id: clip.id, timeline: draft })).toEqual({ ok: true, value: null });
    await writeFile(file, 'existing output');
    await app.evaluate(({ dialog, BrowserWindow }, filePath) => {
      dialog.showSaveDialog = async () => {
        BrowserWindow.getAllWindows()[0].webContents.send('easyshot:export-progress', { fraction: 0.123 });
        await new Promise(resolve => setTimeout(resolve, 300));return { canceled: false, filePath };
      };
    }, file);
    const cancelled = await page.evaluate(async ({ id, timeline }) => {
      let started!: () => void;const ready = new Promise<void>(resolve => { started = resolve; });
      const release = window.easyshot.onExportProgress(value => { if (value.fraction === 0.123) started(); });
      const pending = window.easyshot.exportRecordingTimeline(id, timeline, 1, 'mp4');
      await ready;release();
      const busy = await window.easyshot.previewRecordingTimeline(id, timeline, 1);
      await window.easyshot.cancelExport();return { result: await pending, busy };
    }, { id: clip.id, timeline: draft });
    expect(cancelled.busy.ok).toBe(false);expect(!cancelled.busy.ok && cancelled.busy.error).toContain('正在进行');
    expect(cancelled.result.ok).toBe(false);expect(!cancelled.result.ok && cancelled.result.error).toContain('取消');expect(await readFile(file, 'utf8')).toBe('existing output');
  } finally { await finish(app, root);await rm(output, { recursive: true, force: true }); }
});
