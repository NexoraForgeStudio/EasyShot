import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { dragRegion, dragRegionFraction, regionToolData } from './region-selection';

// The redesign moved recording preparation out of the app window: the preflight page became the floating desktop
// record bar, and the live transport became a second bar. Each helper here therefore takes that window's own
// Page, which a spec opens with openRecordBar before it answers “what to record”.
// Windows keeps a destroyed tool window's Page object in app.windows() until later, so every lookup here drops
// closed pages — otherwise a spec that opens a second bar or picker grabs the handle of the one just destroyed.
export function recordBarWindow(app: ElectronApplication) {
  return app.windows().find(candidate => !candidate.isClosed() && candidate.url().includes('tool=record-bar'));
}
export function recordingControlsWindow(app: ElectronApplication) {
  return app.windows().find(candidate => !candidate.isClosed() && candidate.url().includes('tool=record-controls'));
}
/** A start the desktop refuses never reaches the recorder, so the bar comes back holding the reason. */
export async function returnedBar(app: ElectronApplication) {
  await expect.poll(() => Boolean(recordBarWindow(app))).toBe(true);
  return recordBarWindow(app)!;
}
/** Every picker the page list still offers a mounted overlay for, newest first. */
async function liveRegionOverlays(app: ElectronApplication): Promise<Page[]> {
  // Newest first: Windows can list a destroyed tool window's Page as open, and pressing a key into that handle
  // reaches nobody while the live picker behind it stays open. The mounted surface is the readiness test, because a
  // page that answers at all is still too early — the overlay registers its Escape handler after first commit.
  const candidates = app.windows().filter(candidate => !candidate.isClosed() && candidate.url().includes('tool=region')).reverse();
  const mounted: Page[] = [];
  for (const candidate of candidates) {
    try { if (await candidate.evaluate(() => Boolean(document.querySelector('.region-window')))) mounted.push(candidate); }
    catch { /* torn down between the listing and the probe */ }
  }
  return mounted;
}
/** The picker is over once no live region window is left. */
function openPickers(app: ElectronApplication) {
  // The main process owns these windows, so its destroy flag is the only count a spec can poll: Windows keeps a
  // destroyed tool window's Playwright Page listed and unreadable as closed for seconds afterwards. A window the
  // overlay just destroyed can also still be listed with its contents already detached, which reads as no webContents.
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
    .filter(window => !window.isDestroyed() && window.webContents && window.webContents.getURL().includes('tool=region')).length);
}
export async function openRecordBar(app: ElectronApplication, page: Page) {
  await page.evaluate(() => window.easyshot.openRecordingToolbar());
  await expect.poll(() => Boolean(recordBarWindow(app))).toBe(true);
  const bar = recordBarWindow(app)!;
  await expect(bar.locator('.record-bar')).toBeVisible();
  return bar;
}
/** The Entire screen tile takes the display under the cursor, and the record button's hint names what it resolved to. */
export function recordButton(bar: Page) {
  return bar.getByRole('button', { name: '开始录制视频', exact: true });
}
export async function pickSource(bar: Page, name: string) {
  const record = recordButton(bar);
  await bar.getByRole('button', { name: '录制整个屏幕', exact: true }).click();
  await expect(record).toBeEnabled();
  if (name) await expect.poll(async () => (await record.getAttribute('title'))?.includes(name)).toBe(true);
}
/** macOS needs a grant and an unpackaged dev host refuses system audio; the bar reads its own capability channel. */
export async function allowSystemAudio(app: ElectronApplication) {
  await app.evaluate(({ ipcMain, systemPreferences }) => {
    systemPreferences.askForMediaAccess = async () => true;
    const value = { ok: true, value: { systemAudio: true, reason: 'Synthetic media acquisition' } };
    for (const channel of ['easyshot:audio-capabilities', 'easyshot:record-bar-audio-capabilities']) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => value);
    }
  });
}
// The Area tile leaves the bar hidden behind a bare drag overlay that confirms on pointerup, so a spec that
// wants to observe the pending selection opens it first and commits it itself.
export async function openRegionSelection(app: ElectronApplication, bar: Page) {
  await bar.getByRole('button', { name: '录制区域', exact: true }).click();
  let overlay: Page | undefined;
  await expect.poll(async () => { overlay = (await liveRegionOverlays(app))[0]; return Boolean(overlay); }).toBe(true);
  return overlay!;
}
export async function commitRegionSelection(app: ElectronApplication, bar: Page, overlay: Page, fractions: [number, number, number, number] = [0.2, 0.2, 0.5, 0.5]) {
  await dragRegionFraction(overlay, ...fractions);
  await expect.poll(() => openPickers(app)).toBe(0);
  await expect(recordButton(bar)).toBeEnabled();
}
/** Everything the old preflight disclosure held now sits in the Recording options popover. */
export async function openRecordingSettings(bar: Page) {
  const trigger = bar.getByRole('button', { name: '录制选项', exact: true });
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  await expect(bar.getByRole('dialog', { name: '录制选项', exact: true })).toBeVisible();
}
/** The record bar opens the region picker as a bare macOS-style drag: no HUD, no Use this area button, and the
 * selection commits on pointerup (DesktopWindow.tsx:1093). A spec that measures exact pixels therefore drags the
 * whole rectangle it wants, in display coordinates, rather than typing it into the panel the tile hides. */
export async function selectRecordingRegion(app: ElectronApplication, bar: Page, rect: { x: number; y: number; width: number; height: number }) {
  const overlay = await openRegionSelection(app, bar);
  await expect(overlay.locator('.region-bar')).toHaveCount(0);
  await dragRegion(overlay, rect);
  await expect.poll(() => openPickers(app)).toBe(0);
  await expect(recordButton(bar)).toBeEnabled();
}
/** Window opens the capturable-window list, so a spec clicks the card for its own fixture target. The overlay
 *  route (footer link) is left untested here — the list is what a pointer reaches first. */
export async function selectRecordingWindow(_app: ElectronApplication, bar: Page, id: string) {
  await bar.getByRole('button', { name: '录制窗口', exact: true }).click();
  const card = bar.locator(`.record-bar-window[data-window-id^="window:${id}:"]`);
  // A card only appears once the host has answered for both the native list and the capturer, so this waits
  // out the round trip instead of racing the skeleton grid.
  await expect(card).toHaveCount(1);
  await card.click();
  await expect(bar.getByRole('dialog', { name: '选择录制窗口', exact: true })).toHaveCount(0);
  await expect(recordButton(bar)).toBeEnabled();
}
/** The record bar keeps no confirm button while it opens the picker, so a spec cancels with the overlay's own Esc. */
export async function cancelRegionSelection(app: ElectronApplication, bar: Page) {
  const overlay = await openRegionSelection(app, bar);
  // The overlay destroys its own window between the keydown it answers and the keyup Playwright still waits for,
  // which arrives as a closed page. The polls below decide whether the cancel really happened.
  await overlay.keyboard.press('Escape').catch(error => { if (!/has been closed/.test(String(error))) throw error; });
  await expect.poll(() => openPickers(app)).toBe(0);
  await expect(bar.getByRole('button', { name: '开始录制视频', exact: true })).toBeDisabled();
}
/** Maximum resolution is a Native／Auto segment and the width row writes on blur, so a value is committed, not typed.
 * The popover stays open: a spec that still has rows to drive closes it itself. */
export async function setRecordingOutput(bar: Page, output: { width?: number; fps?: 15 | 30 | 60 }) {
  await openRecordingSettings(bar);
  if (output.width !== undefined) {
    await bar.getByRole('group', { name: '最大分辨率', exact: true }).getByRole('button', { name: '自动', exact: true }).click();
    const field = bar.getByLabel('录屏输出宽度', { exact: true });
    await field.fill(String(output.width));
    await field.blur();
  }
  if (output.fps !== undefined) await bar.getByRole('group', { name: '帧率', exact: true }).getByRole('button', { name: `${output.fps} FPS`, exact: true }).click();
}
/** The record button sits under the popover, so a spec dismisses it with the panel's own Done action. */
export async function closeRecordingOptions(bar: Page) {
  await bar.getByRole('button', { name: '完成', exact: true }).click();
  await expect(bar.getByRole('dialog', { name: '录制选项', exact: true })).toHaveCount(0);
}
/** The Camera only tile owns the camera-only preflight. */
export async function useCameraOnly(bar: Page) {
  const tile = bar.getByRole('button', { name: '仅摄像头', exact: true });
  await tile.click();
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
}
export type DeviceName = '摄像头' | '麦克风' | '系统音频';
const DEVICE_LABEL: Record<DeviceName, string> = { 摄像头: '摄像头画中画', 麦克风: '麦克风', 系统音频: '系统音频' };
export function deviceToggle(bar: Page, name: DeviceName) {
  return bar.getByRole('button', { name: new RegExp(`^${DEVICE_LABEL[name]}：(开|关)$`) });
}
/** Device rows are On／Off toggle buttons, so a spec states the state it wants. */
export async function setDevice(bar: Page, name: DeviceName, enabled: boolean) {
  const toggle = deviceToggle(bar, name);
  if ((await toggle.getAttribute('aria-pressed')) !== String(enabled)) await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', String(enabled));
}
/** The default three-second countdown opens its own desktop window, so a spec that drives the take itself turns it
 * off at the source of truth: the bar reads Start delay from the same preferences the countdown window consumes.
 * The write is polled because a spec runs it while the app window is still mounting its preference store. */
export async function noCountdown(page: Page) {
  await expect.poll(() => page.evaluate(async () => {
    const current = await window.easyshot.recordingPreferences();
    if (!current.ok) throw new Error(current.error);
    if (current.value.countdownSeconds !== 0) await window.easyshot.setRecordingPreferences({ ...current.value, countdownSeconds: 0 });
    return true;
  })).toBe(true);
}
/** Zoom emphasis, Open the drawing toolbar when recording starts and Dim outside the recording area are the three desktop-overlay checkboxes in the
 * Recording options popover. They are preference writes, and RecorderPanel reads the stored value only when the bar hands it the
 * take (RecorderPanel.tsx:140), so a spec that wants an overlay both ticks the box and waits for the library to agree.
 * The popover stays open, exactly as setRecordingOutput leaves it. */
export async function setRecordingOverlays(page: Page, bar: Page, overlays: { zoom?: boolean; annotations?: boolean; dim?: boolean }) {
  const label = { zoom: '缩放强调', annotations: '开始录制时打开绘图工具栏', dim: '压暗录制区域外画面' } as const;
  const key = { zoom: 'zoom', annotations: 'annotations', dim: 'dimOutsideSelection' } as const;
  await openRecordingSettings(bar);
  for (const name of Object.keys(overlays) as (keyof typeof overlays)[]) {
    const field = bar.getByLabel(label[name], { exact: true });
    if (overlays[name]) await field.check(); else await field.uncheck();
    await expect.poll(() => page.evaluate(async property => {
      const result = await window.easyshot.recordingPreferences();
      return result.ok && result.value[property as 'zoom' | 'annotations' | 'dimOutsideSelection'];
    }, key[name])).toBe(overlays[name]);
  }
}
/** The transport opens before the clip file exists, so a spec that holds RecordingStore.begin in the air waits for
 * the window only and reads Preparing from its status chip itself; the Recording half belongs to startRecording. */
export async function openRecordingControls(app: ElectronApplication, bar: Page) {
  await bar.getByRole('button', { name: '开始录制视频', exact: true }).click();
  // Native capture startup can take longer than the default expect timeout on a loaded machine; the
  // assertion is unchanged, only the time allowed for the transport window to appear.
  await expect.poll(() => Boolean(recordingControlsWindow(app)), { timeout: 20000 }).toBe(true);
  return recordingControlsWindow(app)!;
}
/** Pressing record hands the transport to the second bar, which reports state and owns pause and stop. */
export async function startRecording(app: ElectronApplication, bar: Page) {
  const controls = await openRecordingControls(app, bar);
  await expect(controls.getByRole('status')).toContainText('正在录制');
  return controls;
}
/** One icon button carries both halves of the pause, and its label is the state the bar reports back. */
export async function pauseRecording(controls: Page) {
  await controls.getByRole('button', { name: '暂停录制', exact: true }).click();
  await expect(controls.getByRole('status')).toContainText('已暂停');
}
export async function resumeRecording(controls: Page) {
  await controls.getByRole('button', { name: '继续录制', exact: true }).click();
  await expect(controls.getByRole('status')).toContainText('正在录制');
}
export async function stopRecording(app: ElectronApplication, page: Page, controls: Page) {
  await controls.getByRole('button', { name: '停止并预览', exact: true }).click();
  await expect(page.getByLabel('录制预览', { exact: true })).toBeVisible();
}
/** Stopping hands the clip to the app window, whose library is where a spec reads the file back. */
export async function finishRecording(app: ElectronApplication, page: Page, controls: Page, root: string) {
  await stopRecording(app, page, controls);
  return settledClip(page, root, await previewClipId(page));
}
/** The studio's player names the clip it opened, and that id is the one the library and the file tree agree on. */
export async function previewClipId(page: Page) {
  const src = await page.getByLabel('录制预览', { exact: true }).getAttribute('src');
  const id = /\/recording\/([^/?]+)/.exec(src ?? '')?.[1];
  if (!id) throw new Error(`录制预览素材地址无法解析：${src ?? '（无）'}`);
  return id;
}
async function settledEntry(page: Page, root: string, id: string) {
  const result = await page.evaluate(() => window.easyshot.recordings());
  if (!result.ok) throw new Error(result.error);
  const clip = result.value.find(value => value.id === id);
  // The redesign made the studio the preview host, and opening a plain clip there adopts it into an editable project
  // (RecordingStudio.tsx:374 → easyshot:record-project-adopt): the bytes are hard-linked to
  // recordings/projects/<id>/master.webm and recordings/<id>.webm is deleted. A spec that measured the library
  // while that ran read a file that no longer exists, so it waits for the entry the library keeps.
  if (!clip?.editable) return undefined;
  const path = clipPath(root, clip);
  return existsSync(path) ? { clip, path } : undefined;
}
export async function settledClip(page: Page, root: string, id: string) {
  let settled: Awaited<ReturnType<typeof settledEntry>>;
  await expect.poll(async () => { settled = await settledEntry(page, root, id); return Boolean(settled); },
    { message: `录屏 ${id} 没有成为可编辑项目`, timeout: 20000 }).toBe(true);
  return settled!;
}
/** Keep editable media turns the clip into a project, whose composed master sits in a subdirectory instead of the flat library. */
export function clipPath(root: string, clip: { id: string; editable?: boolean }) {
  return clip.editable
    ? join(root, 'recordings', 'projects', clip.id, 'master.webm')
    : join(root, 'recordings', `${clip.id}.webm`);
}
/** The record bar dies with the capture, so a spec that wants another take asks the studio for a fresh one. A project
 * open in the studio offers New recording twice — the header action and the Current project chip — so a spec names the header. */
export async function newRecording(app: ElectronApplication, page: Page) {
  await page.locator('.studio-header-actions').getByRole('button', { name: '新建录制', exact: true }).click();
  await expect.poll(() => Boolean(recordBarWindow(app))).toBe(true);
  return recordBarWindow(app)!;
}
