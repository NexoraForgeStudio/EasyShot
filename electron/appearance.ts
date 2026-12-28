import { BrowserWindow, nativeTheme } from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import type { AppearancePreference, AppearanceState } from '../src/shared/model.js';
import { resolveAppearance } from '../src/shared/appearance.js';
import type { AppearancePreferenceStore } from './appearance-preferences.js';

let preference: AppearancePreference = 'system';
let error: string | undefined;
const windows = new Set<BrowserWindow>();
// Vibrancy windows draw the system material themselves; any opaque base colour would hide it.
const vibrantWindows = new Set<BrowserWindow>();
// Painted before the page's CSS arrives, so it has to equal --bg in src/redesign.css or the window flashes a different tone.
export function windowBackground(theme: AppearanceState['theme']): string { return theme === 'dark' ? '#161617' : '#f5f5f7'; }
export function appearanceState(): AppearanceState {
  return { preference, theme: resolveAppearance(preference, nativeTheme.shouldUseDarkColors), ...(error ? { error } : {}) };
}
export function registerAppearanceWindow(window: BrowserWindow, vibrant = false): void {
  windows.add(window);
  if (vibrant) vibrantWindows.add(window);
  window.once('closed', () => { windows.delete(window); vibrantWindows.delete(window); });
}
export function checkAppearanceSender(event: IpcMainEvent | IpcMainInvokeEvent): void {
  const owner = BrowserWindow.fromWebContents(event.sender);
  if (!owner || !windows.has(owner) || event.senderFrame !== event.sender.mainFrame) throw new Error('拒绝来自未知页面的外观请求');
}
export function publishAppearance(): AppearanceState {
  const state = appearanceState();
  for (const window of windows) if (!window.isDestroyed()) {
    window.setBackgroundColor(vibrantWindows.has(window) ? '#00000000' : windowBackground(state.theme));
    window.webContents.send('easyshot:appearance-changed', state);
  }
  return state;
}
export function applyAppearance(next: AppearancePreference): AppearanceState {
  preference = next; error = undefined;
  nativeTheme.themeSource = next;
  return publishAppearance();
}
export async function initializeAppearance(store: AppearancePreferenceStore): Promise<void> {
  try { applyAppearance(await store.get()); }
  catch (cause) {
    console.error('[EasyShot:appearance-startup]', cause);
    error = `外观设置读取失败：${cause instanceof Error ? cause.message : String(cause)}。当前临时跟随系统，不会覆盖原文件。`;
    nativeTheme.themeSource = 'system';
  }
  nativeTheme.on('updated', publishAppearance);
}
