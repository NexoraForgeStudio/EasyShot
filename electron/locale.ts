import { app, BrowserWindow } from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import type { AppLocale, LocalePreference, LocaleState } from '../src/shared/model.js';
import { resolveLocale } from '../src/shared/locale.ts';
import { setCurrentLocale } from '../src/shared/locale-state.ts';
import type { LocalePreferenceStore } from './locale-preferences.js';

let preference: LocalePreference = 'system';
let error: string | undefined;
const windows = new Set<BrowserWindow>();
const listeners = new Set<(state: LocaleState) => void>();

// EASYSHOT_LOCALE replaces the operating-system language tag, which lets acceptance runs pin
// or preview a catalogue without changing the host account's language.
export function systemLocaleTag(): string { return process.env.EASYSHOT_LOCALE?.trim() || app.getLocale(); }

export function activeLocale(): AppLocale { return resolveLocale(preference, systemLocaleTag()); }
export function localeState(): LocaleState {
  return { preference, locale: activeLocale(), ...(error ? { error } : {}) };
}
export function registerLocaleWindow(window: BrowserWindow): void {
  windows.add(window);
  window.once('closed', () => windows.delete(window));
}
export function checkLocaleSender(event: IpcMainEvent | IpcMainInvokeEvent): void {
  const owner = BrowserWindow.fromWebContents(event.sender);
  if (!owner || !windows.has(owner) || event.senderFrame !== event.sender.mainFrame) throw new Error('拒绝来自未知页面的界面语言请求');
}
export function onLocaleChange(listener: (state: LocaleState) => void): void { listeners.add(listener); }
export function publishLocale(): LocaleState {
  const state = localeState();
  // Main-process menus, tray items and dialogs read the same catalogue helpers the pages do.
  setCurrentLocale(state.locale);
  for (const window of windows) if (!window.isDestroyed()) window.webContents.send('easyshot:locale-changed', state);
  for (const listener of listeners) listener(state);
  return state;
}
export function applyLocale(next: LocalePreference): LocaleState {
  preference = next; error = undefined;
  return publishLocale();
}
export async function initializeLocale(store: LocalePreferenceStore): Promise<void> {
  try { applyLocale(await store.get()); }
  catch (cause) {
    console.error('[EasyShot:locale-startup]', cause);
    error = `界面语言设置读取失败：${cause instanceof Error ? cause.message : String(cause)}。当前临时跟随系统，不会覆盖原文件。`;
    preference = 'system';
    publishLocale();
  }
}
