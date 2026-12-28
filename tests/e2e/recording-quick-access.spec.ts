import { test, expect, _electron as electron } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { setup, finish, openSettings, closeSettings, tapHoverRevealed, openRecorder, openRecordingQuickAccess } from './annotation-fixture';
import { seedTimelineRecording } from './recording-timeline-fixture';

async function setScreenshotQuickAccess(page: Page, enabled: boolean) {
  const dialog = await openSettings(page, 'floating');
  const toggle = dialog.getByRole('checkbox', { name: '自动显示截图快捷浮窗', exact: true });
  if (enabled) await toggle.check(); else await toggle.uncheck();
  await closeSettings(dialog);
}

async function flatRecording(page: Page, bytes: Buffer, durationMs: number) {
  return page.evaluate(async ({ bytes, durationMs }) => {
    const begin = await window.easyshot.beginRecording();
    if (!begin.ok) throw new Error(begin.error);
    const appended = await window.easyshot.appendRecording(begin.value, Uint8Array.from(bytes));
    if (!appended.ok) throw new Error(appended.error);
    const result = await window.easyshot.finishRecording(begin.value, durationMs);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  }, { bytes: [...bytes], durationMs });
}

test('recording Quick Access has a separate off-by-default switch, plays actual video and persists without restoring cards', async () => {
  const initial = await setup(false, false, []); let app = initial.app;
  const { root } = initial; let page = initial.page;
  try {
    await setScreenshotQuickAccess(page, true);
    const toggle = await openRecordingQuickAccess(page);
    await expect(toggle).not.toBeChecked();
    await seedTimelineRecording(page, { camera: false, audio: false, events: false });
    expect(app.windows()).toHaveLength(1);
    await toggle.check();
    const opened = app.waitForEvent('window');
    const clip = await seedTimelineRecording(page, { camera: false, audio: false, events: false });
    const quick = await opened;
    await expect(quick.getByRole('button', { name: '临时折叠浮窗' })).toBeVisible();
    await expect(quick.getByRole('article')).toHaveCount(1);
    await expect(quick.getByRole('article')).toHaveAttribute('aria-label', /^录屏 /);
    const video = quick.locator('video');
    await expect.poll(() => video.evaluate(v => v.videoWidth)).toBe(320);
    await video.evaluate(v => v.play());
    await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(0.1);
    await quick.screenshot({ path: test.info().outputPath('recording-quick-access.png') });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.getTitle() === 'EasyShot 快捷浮窗')!.hide());
    await expect.poll(() => video.evaluate(v => v.paused)).toBe(true);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.getTitle() === 'EasyShot 快捷浮窗')!.showInactive());
    expect((await quick.evaluate(() => window.easyshot.recordings())).ok).toBe(false);
    expect((await quick.evaluate(id => window.easyshot.sendRecordingQuickAccess(id), clip.id)).ok).toBe(false);
    await setScreenshotQuickAccess(page, false);
    await expect(quick.getByRole('article')).toHaveCount(1);
    await app.close();
    app = await electron.launch({ args: [process.env.EASYSHOT_TEST_APP ?? '.'], env: { ...process.env, EASYSHOT_DATA_DIR: root } });
    page = await app.firstWindow();
    const dialog = await openSettings(page, 'floating');
    await expect(dialog.getByRole('checkbox', { name: '自动显示截图快捷浮窗', exact: true })).not.toBeChecked();
    await closeSettings(dialog);
    await expect(await openRecordingQuickAccess(page)).toBeChecked();
    expect(app.windows()).toHaveLength(1);
  } finally { await finish(app, root); }
});

test('manual recording cards save and hand off WebM bytes, open the editor and survive original deletion as independent snapshots', async () => {
  const { app, page, root } = await setup(false, false, []);
  const output = await mkdtemp(join(tmpdir(), 'easyshot-quick-webm-export-'));
  try {
    const clip = await seedTimelineRecording(page);
    const original = await readFile(join(root, 'recordings/projects', clip.id, 'master.webm'));
    await openRecorder(page, clip.id);
    // Save motion blur at 80 and the segment end at 2.3 seconds. Reopen Speed to check persistence.
    const seeded = await page.evaluate(async id => {
      const project = await window.easyshot.recordingProject(id);if (!project.ok || !project.value) throw new Error(project.error ?? 'Missing project');
      const timeline = { source: 'screen' as const, segments: [{ start: 0, end: 2300 }], camera: { visible: false, x: 0.75, y: 0.65, width: 0.23, height: 0.32 }, cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' }, motionBlur: 80 };
      return window.easyshot.saveRecordingEdit(id, { ...project.value.edit, timeline }, project.value.revision);
    }, clip.id);
    if (!seeded.ok) throw new Error(seeded.error);
    await expect.poll(async () => JSON.parse(await readFile(join(root, 'recordings/projects', clip.id, 'project.json'), 'utf8')).edit.timeline?.motionBlur).toBe(80);
    const opened = app.waitForEvent('window');
    await page.getByRole('button', { name: '导出设置', exact: true }).click();
    await page.getByRole('button', { name: '发送原片到快捷浮窗', exact: true }).click();
    const quick = await opened, card = quick.getByRole('article');
    await expect(card.getByRole('button', { name: '复制图片', exact: true })).toHaveCount(0);
    await expect(card.getByRole('button', { name: '保存 PNG', exact: true })).toHaveCount(0);
    await expect(card.getByRole('button', { name: '置顶贴图', exact: true })).toHaveCount(0);
    const id = await quick.evaluate(async () => {
      const result = await window.easyshot.toolWindowData();
      if (!result.ok) throw new Error(result.error); return result.value.quick![0].id;
    });
    expect((await quick.evaluate(id => window.easyshot.quickAccessAction('pin', id), id)).ok).toBe(false);
    await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: true, filePath: undefined }); });
    const canceled = await quick.evaluate(id => window.easyshot.quickAccessAction('save', id), id);
    expect(canceled).toEqual({ ok: true, value: null });
    const saved = join(output, 'original.webm');
    await app.evaluate(({ dialog }, saved) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: saved.slice(0, -5) }); }, saved);
    await tapHoverRevealed(card.getByRole('button', { name: '保存原始 WebM', exact: true }));
    await expect.poll(async () => (await readFile(saved).catch(() => Buffer.alloc(0))).length).toBeGreaterThan(0);
    expect(await readFile(saved)).toEqual(original);
    await tapHoverRevealed(card.getByRole('button', { name: '复制录屏文件', exact: true }));
    await expect(card.locator('.quick-card-copied')).toBeVisible();
    const url = await app.evaluate(async ({ clipboard }) => {
      const type = 'electron application/osclipboard;format="public.file-url"';
      if (await clipboard.has('image/png')) throw new Error('A video must not be copied as a poster PNG');
      const items = await clipboard.read();
      for (const item of items) {
        const format = item.types.find(format => format === type || format === 'text/uri-list');
        if (format) return (await item.getType(format)).text();
      }
      throw new Error(`Cannot read native file URL (${items.flatMap(item => item.types).join(', ')})`);
    });
    // NSPasteboard's public.file-url is macOS-only; Windows publishes the same file URL through the
    // Electron clipboard read above, which every host asserts.
    if (process.platform === 'darwin') {
      const native = JSON.parse(execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e',
        'ObjC.import("AppKit"); const p = $.NSPasteboard.generalPasteboard; const file = $.NSURL.URLFromPasteboard(p); JSON.stringify({types: ObjC.deepUnwrap(p.types), url: ObjC.unwrap(p.stringForType("public.file-url")), isFile: Boolean(file.isFileURL), fileURL: ObjC.unwrap(file.absoluteString)});',
      ], { encoding: 'utf8' }));
      expect(native.types).toContain('public.file-url');
      expect(native.url).toBe(url);
      expect(native.isFile).toBe(true);
      expect(native.fileURL).toBe(url);
    }
    const staged = fileURLToPath(url);
    expect(staged.startsWith(join(root, 'quick-access/video-drag/'))).toBe(true);
    expect(await readFile(staged)).toEqual(original);
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows().find(w => w.getTitle() === 'EasyShot 快捷浮窗')!.webContents;
      contents.startDrag = item => { void contents.executeJavaScript(`window.__recordingDrag = ${JSON.stringify(item.file)}`); };
    });
    await card.locator('video').dispatchEvent('dragstart');
    await expect.poll(() => quick.evaluate(() => Reflect.get(window, '__recordingDrag'))).toBe(staged);
    await page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    await tapHoverRevealed(card.getByRole('button', { name: '打开录屏编辑', exact: true }));
    await expect(page.getByLabel('录制预览', { exact: true })).toHaveAttribute('src', `easyshot-media://recording/${clip.id}`);
    await page.getByRole('navigation', { name: '编辑工具' }).getByRole('button', { name: '速度', exact: true }).click();
    await expect(page.getByLabel('片段 1 终点（秒）', { exact: true })).toHaveValue('2.3');
    await page.getByLabel('片段 1 终点（秒）', { exact: true }).fill('2.1');
    const confirmation = page.waitForEvent('dialog');
    await tapHoverRevealed(card.getByRole('button', { name: '打开录屏编辑', exact: true }));
    await (await confirmation).dismiss();
    await expect(page.getByLabel('片段 1 终点（秒）', { exact: true })).toHaveValue('2.1');
    // Leave the editor with an unsaved draft and delete the clip from its library card.
    // Closing triggers a synchronous confirmation. Handle it before awaiting the click.
    const leave = page.waitForEvent('dialog');
    const closed = page.getByRole('button', { name: '关闭编辑器', exact: true }).click();
    const leaveDialog = await leave;
    expect(leaveDialog.message()).toBe('录屏编辑信息尚未保存，放弃这些修改？原始素材不会改变。');
    await leaveDialog.accept();
    await closed;
    const libraryCard = page.locator(`.library-card.recording[data-recording-id="${clip.id}"]`);
    const deletion = page.waitForEvent('dialog');
    const clickedDelete = libraryCard.locator('.library-card-delete').click();
    const deleteDialog = await deletion;
    expect(deleteDialog.message()).toBe('删除这段本地录制？已导出的文件不受影响。');
    await deleteDialog.accept();
    await clickedDelete;
    await expect(libraryCard).toHaveCount(0);
    await tapHoverRevealed(card.getByRole('button', { name: '打开录屏编辑', exact: true }));
    await expect(quick.getByRole('alert')).toContainText('已删除');
    expect(await readFile(staged)).toEqual(original);
    await card.locator('video').evaluate(v => { v.load(); });
    await expect.poll(() => card.locator('video').evaluate(v => v.videoWidth)).toBe(320);
    await tapHoverRevealed(card.getByRole('button', { name: '移出', exact: true }));
    await expect.poll(() => app.windows().length).toBe(1);
    expect(await readFile(staged)).toEqual(original);
  } finally { await finish(app, root); await rm(output, { recursive: true, force: true }); }
});

test('mixed image and flattened recording cards share five slots and each automatic switch removes only its own media', async () => {
  const { app, page, root, project } = await setup(false, false, []);
  try {
    const base = await seedTimelineRecording(page, { camera: false, audio: false, events: false });
    const bytes = await readFile(join(root, 'recordings/projects', base.id, 'master.webm'));
    await (await openRecordingQuickAccess(page)).check();
    const image = await page.evaluate(async png => {
      const result = await window.easyshot.retainImage(png, 'Mixed image');
      if (!result.ok) throw new Error(result.error);
      const sent = await window.easyshot.sendQuickAccess(png, 'Mixed image', result.value.id);
      if (!sent.ok) throw new Error(sent.error); return result.value;
    }, project.document.source);
    const quick = app.windows().find(window => window !== page)!;
    const clips = [];
    for (let i = 0; i < 4; i++) clips.push(await flatRecording(page, bytes, base.durationMs));
    await expect(quick.getByRole('article')).toHaveCount(5);
    expect((await page.evaluate(id => window.easyshot.sendRecordingQuickAccess(id), clips[0].id)).ok).toBe(true);
    await expect(quick.getByRole('article')).toHaveCount(5);
    await setScreenshotQuickAccess(page, true);
    await setScreenshotQuickAccess(page, false);
    await expect(quick.getByRole('article')).toHaveCount(4);
    for (let i = 0; i < 2; i++) await flatRecording(page, bytes, base.durationMs);
    await expect(quick.getByRole('article')).toHaveCount(5);
    expect((await page.evaluate(({ png, id }) => window.easyshot.sendQuickAccess(png, 'Mixed image', id), { png: project.document.source, id: image.id })).ok).toBe(true);
    await expect(quick.getByRole('article')).toHaveCount(5);
    await (await openRecordingQuickAccess(page)).uncheck();
    await expect(quick.getByRole('article')).toHaveCount(1);
    await expect(quick.getByRole('article')).toHaveAttribute('aria-label', 'Mixed image');
    await quick.getByRole('button', { name: '保存 PNG', exact: true }).focus();
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows().find(w => w.getTitle() === 'EasyShot 快捷浮窗')!.webContents;
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    });
    await expect.poll(() => app.windows().length).toBe(1);
    const recordings = await page.evaluate(() => window.easyshot.recordings());
    expect(recordings.ok && recordings.value.length).toBe(7);
  } finally { await finish(app, root); }
});

test('a full video handoff cache does not fail publication of the completed original recording and manual retry works', async () => {
  const { app, page, root } = await setup(false, false, []);
  try {
    await (await openRecordingQuickAccess(page)).check();
    const cache = join(root, 'quick-access/video-drag');
    const occupied = [1, 2].map(n => join(cache, `00000000-0000-4000-8000-${String(n).padStart(12, '0')}.webm`));
    for (const path of occupied) { await writeFile(path, Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1])); await truncate(path, 1024 * 1024 * 1024); }
    const clip = await seedTimelineRecording(page, { camera: false, audio: false, events: false });
    expect(clip.quickAccessError).toMatch(/录屏已保留.*暂存空间已满/);
    expect((await page.evaluate(async id => {
      const result = await window.easyshot.recordings(); return result.ok && result.value.some(clip => clip.id === id);
    }, clip.id))).toBe(true);
    expect(app.windows()).toHaveLength(1);
    for (const path of occupied) await rm(path);
    const opened = app.waitForEvent('window');
    expect((await page.evaluate(id => window.easyshot.sendRecordingQuickAccess(id), clip.id)).ok).toBe(true);
    const quick = await opened;
    await expect.poll(() => quick.locator('video').evaluate(v => v.videoWidth)).toBe(320);
    await rm(join(cache, `${clip.id}.webm`));
    await tapHoverRevealed(quick.getByRole('button', { name: '复制录屏文件', exact: true }));
    await expect(quick.getByRole('alert')).toContainText('ENOENT');
    expect((await readFile(join(root, 'recordings/projects', clip.id, 'master.webm'))).length).toBe(clip.bytes);
  } finally { await finish(app, root); }
});
