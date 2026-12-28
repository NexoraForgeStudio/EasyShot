import { test, expect, _electron as electron } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { decodedRecordingPixels } from './recording-timeline-fixture';
import { ffprobe } from '../fixtures/media-engine';

const exec = promisify(execFile);
const effects = { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } as const;
const camera = { visible: false, x: 0, y: 0, width: 0.2, height: 0.2 };
const cursor = { visible: false, clicks: false, size: 20, color: '#ffffff' };

async function seedMember(page: Page, options: { width: number; height: number; fps: number; duration: number; color: string }) {
  return page.evaluate(async ({ width, height, fps, duration, color, effects }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d')!;
    const draw = () => { context.fillStyle = color; context.fillRect(0, 0, width, height); };
    draw();
    const timer = setInterval(draw, 1000 / fps);
    const stream = canvas.captureStream(fps), recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9' }), chunks: Blob[] = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    const stopped = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
    recorder.start();
    await new Promise(resolve => setTimeout(resolve, duration));
    recorder.stop(); await stopped;
    clearInterval(timer); stream.getTracks().forEach(track => track.stop());
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    const begin = await window.easyshot.beginRecordingProject({ width, height, fps, effects });
    if (!begin.ok) throw new Error(begin.error);
    for (const role of ['master', 'screen'] as const) {
      const append = await window.easyshot.appendRecordingAsset(begin.value, role, bytes);
      if (!append.ok) throw new Error(append.error);
    }
    const finish = await window.easyshot.finishRecordingProject(begin.value, duration, []);
    if (!finish.ok) throw new Error(finish.error);
    return finish.value;
  }, { ...options, effects });
}

test('a v17 compound exports two differing-size and differing-rate members through the real IPC path with correct pixels and length', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-compound-e2e-')), output = await mkdtemp(join(tmpdir(), 'easyshot-compound-output-'));
  const app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
  const page = await app.firstWindow();
  try {
    const first = await seedMember(page, { width: 320, height: 180, fps: 30, duration: 1000, color: '#ff0000' });
    const second = await seedMember(page, { width: 160, height: 120, fps: 15, duration: 800, color: '#00ff00' });
    const folder = (id: string) => join(root, 'recordings/projects', id);
    const firstProject = JSON.parse(await readFile(join(folder(first.id), 'project.json'), 'utf8'));
    const secondProject = JSON.parse(await readFile(join(folder(second.id), 'project.json'), 'utf8'));
    const pin = (project: { id: string; durationMs: number; assets: Record<string, { bytes: number; sha256: string }> }) =>
      ({ id: project.id, role: 'master', durationMs: project.durationMs, bytes: project.assets.master.bytes, sha256: project.assets.master.sha256 });
    const durationMs = firstProject.durationMs + secondProject.durationMs;
    const timeline = { source: 'master', segments: [{ start: 0, end: 500 }, { start: 1200, end: 1800 }], camera, cursor };
    const id = randomUUID(), manifest = { format: 'easyshot-recording', version: 17, id, revision: 0, createdAt: new Date().toISOString(), durationMs,
      video: { width: 320, height: 180, fps: 30 }, sources: [pin(firstProject), pin(secondProject)], events: [],
      edit: { trim: { start: 0, end: durationMs }, effects, timeline } };
    const manifestPath = join(folder(id), 'project.json');
    await mkdir(folder(id), { mode: 0o700 });
    await writeFile(manifestPath, JSON.stringify(manifest));
    const originals = await Promise.all([readFile(join(folder(first.id), 'master.webm')), readFile(join(folder(second.id), 'master.webm'))]);

    const mp4 = join(output, 'compound.mp4');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, mp4);
    expect(await page.evaluate(({ id, timeline }) => window.easyshot.exportRecordingTimeline(id, timeline, 0, 'mp4'), { id, timeline }))
      .toEqual({ ok: true, value: mp4 });

    const info = JSON.parse((await exec(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-count_frames', '-of', 'json', mp4])).stdout);
    const video = info.streams.find((stream: { codec_type: string }) => stream.codec_type === 'video');
    expect([video.width, video.height]).toEqual([320, 180]);
    expect(video.nb_read_frames).toBe('33');
    expect(Math.abs(Number(info.format.duration) - 1.1)).toBeLessThan(0.1);
    expect(info.streams.some((stream: { codec_type: string }) => stream.codec_type === 'audio')).toBe(false);

    const red = await decodedRecordingPixels(page, mp4, 0.1, [[160, 90], [10, 90]]);
    expect(red[0][0]).toBeGreaterThan(200); expect(red[0][1]).toBeLessThan(60); expect(red[0][2]).toBeLessThan(60);
    const green = await decodedRecordingPixels(page, mp4, 0.6, [[160, 90], [10, 90]]);
    expect(green[0][1]).toBeGreaterThan(200); expect(green[0][0]).toBeLessThan(60); expect(green[0][2]).toBeLessThan(60);
    expect(green[1].slice(0, 3).every(value => value < 30)).toBe(true);
    expect(await Promise.all([readFile(join(folder(first.id), 'master.webm')), readFile(join(folder(second.id), 'master.webm'))])).toEqual(originals);

    const before = await readFile(manifestPath), missing = join(output, 'missing.mp4');
    await rm(folder(second.id), { recursive: true, force: true });
    const failed = await page.evaluate(({ id, timeline }) => window.easyshot.exportRecordingTimeline(id, timeline, 0, 'mp4'), { id, timeline });
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error).toContain(`合并成员 ${second.id}`);
    expect(await readFile(manifestPath)).toEqual(before);
    await expect.poll(async () => readFile(missing).then(() => true, () => false)).toBe(false);
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close(); await rm(root, { recursive: true, force: true }); await rm(output, { recursive: true, force: true });
  }
});
