import { app, Notification, shell } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import electronUpdater from 'electron-updater';
import type { UpdateInfo } from 'electron-updater';
import type { UpdateState } from '../src/shared/updates.js';
import { defaultUpdatePreferences, dueForAutoCheck, officialDownloadUrl, releaseNotesText } from '../src/shared/updates.ts';
import { t } from '../src/shared/messages/index.ts';
import type { UpdatePreferenceStore, UpdateSettings } from './update-preferences.ts';

const { autoUpdater } = electronUpdater;
const startupDelayMs = 10_000;

// macOS installs the signed, notarised ZIP in place, so "download automatically" keeps its meaning
// there. Windows refuses to install an unsigned package, so the installer is handed to the browser and
// the same preference becomes "open the download page when an update is found".
const inAppInstall = process.platform === 'darwin';
const autoDownloadEnabled = (preference: boolean): boolean => inAppInstall && preference;

// The download URL comes from the update feed, which is read without needing a
// code signature. We surface it so the UI can open the installer in the browser
// instead of relying on in-app installation (which Windows refuses for unsigned
// builds). Returns an absolute https URL, or undefined when it cannot be resolved.
function downloadUrlFrom(info: UpdateInfo): string | undefined {
  const file = info.files?.[0]?.url;
  if (!file) return undefined;
  if (/^https?:\/\//i.test(file)) return file;
  const base = autoUpdater.getFeedURL();
  if (!base) return undefined;
  try { return new URL(file, base).href; } catch { return undefined; }
}

function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/CHANNEL_FILE_NOT_FOUND|404/.test(message)) return t('更新源还没有发布信息，请稍后重试');
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ERR_INTERNET|ERR_NAME|ERR_CONNECTION|timed? ?out/i.test(message)) {
    return t('无法连接更新服务器，请检查网络后重试');
  }
  if (/checksum|sha512|sha256/i.test(message)) return t('更新包校验失败，已停止安装，请稍后重试');
  if (/signature|signed/i.test(message)) return t('更新包签名校验失败，已停止安装');
  return t('更新失败，请稍后重试并查看应用日志');
}

export class UpdateService {
  private state: UpdateState;
  private listeners = new Set<(state: UpdateState) => void>();
  private timer?: NodeJS.Timeout;
  private automatic = false;
  private notified?: string;
  private failure?: unknown;
  private openSettings?: () => void;
  private store: UpdatePreferenceStore;
  constructor(store: UpdatePreferenceStore, openSettings?: () => void) {
    this.store = store;
    this.openSettings = openSettings;
    // `inAppInstall` stays in the state because the panel switches between the in-app installer
    // (macOS, signed) and the official download page (Windows, unsigned builds).
    this.state = { phase: 'idle', currentVersion: app.getVersion(), preferences: defaultUpdatePreferences(), inAppInstall };
  }
  private patch(next: Partial<UpdateState>): void {
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener(this.state);
  }
  subscribe(listener: (state: UpdateState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  current(): UpdateState { return this.state; }
  // A failed check both emits `error` and rejects, so the same failure is only reported once.
  private fail(error: unknown): void {
    if (this.failure === error) return;
    this.failure = error;
    console.error('[EasyShot:update]', error);
    this.patch({ phase: 'error', error: describe(error), percent: undefined, transferred: undefined, total: undefined });
  }
  private announce(version: string, ready: boolean): void {
    if (this.notified === version || !Notification.isSupported()) return;
    this.notified = version;
    const notification = new Notification({
      title: ready ? t('EasyShot {version} 已下载', { version }) : t('EasyShot {version} 可用', { version }),
      body: ready ? t('重启 EasyShot 即可完成安装；点击前往官网下载。') : t('点击前往官网下载最新安装包。'),
    });
    // Unsigned Windows builds cannot install in-app, so the notification always has a way to the
    // official download page. macOS keeps the signed installer it ships with: a finished download
    // should land on the install button instead of sending the user to a website.
    notification.on('click', () => {
      if (inAppInstall && this.openSettings) { this.openSettings(); return; }
      void shell.openExternal(officialDownloadUrl).catch(error => console.error('[EasyShot:update]', error));
    });
    notification.show();
  }
  async start(): Promise<void> {
    let settings: UpdateSettings;
    try { settings = await this.store.get(); }
    catch (error) {
      console.error('[EasyShot:update-preferences]', error);
      this.patch({ phase: 'error', error: error instanceof Error ? error.message : String(error) });
      return;
    }
    this.patch({ preferences: settings.preferences, checkedAt: settings.lastCheckedAt });
    // electron-updater refuses to run against an unpackaged source tree, so a development build says
    // so instead of pretending a check happened.
    if (!app.isPackaged) { this.patch({ phase: 'unsupported' }); return; }
    // `--dir` builds carry no feed config; without it a check would only report a misleading failure.
    if (!existsSync(join(process.resourcesPath, 'app-update.yml'))) { this.patch({ phase: 'unsupported' }); return; }
    autoUpdater.logger = {
      info: message => console.info('[EasyShot:update]', message),
      warn: message => console.warn('[EasyShot:update]', message),
      error: message => console.error('[EasyShot:update]', message),
    };
    autoUpdater.autoDownload = autoDownloadEnabled(settings.preferences.autoDownload);
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.disableDifferentialDownload = true;
    autoUpdater.on('checking-for-update', () => { this.failure = undefined; this.patch({ phase: 'checking', error: undefined }); });
    autoUpdater.on('update-available', (info: UpdateInfo) => {
      const downloadUrl = downloadUrlFrom(info);
      this.patch({
        phase: autoUpdater.autoDownload ? 'downloading' : 'available',
        latestVersion: info.version, releaseDate: info.releaseDate,
        releaseNotes: releaseNotesText(info.releaseNotes) || undefined,
        downloadUrl, error: undefined,
      });
      if (!autoUpdater.autoDownload) this.announce(info.version, false);
      // With no in-app installer on this platform, an opted-in automatic check opens the download page.
      if (!inAppInstall && this.automatic && settings.preferences.autoDownload && downloadUrl) {
        void shell.openExternal(downloadUrl).catch(error => console.error('[EasyShot:update]', error));
      }
    });
    autoUpdater.on('update-not-available', (info: UpdateInfo) => {
      this.patch({ phase: 'current', latestVersion: info.version, error: undefined });
    });
    autoUpdater.on('download-progress', progress => this.patch({
      phase: 'downloading', percent: progress.percent, transferred: progress.transferred, total: progress.total,
    }));
    autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
      this.dispose();
      this.patch({ phase: 'ready', latestVersion: info.version, percent: 100, error: undefined });
      this.announce(info.version, true);
    });
    autoUpdater.on('error', error => this.fail(error));
    if (dueForAutoCheck(settings.preferences, settings.lastCheckedAt, Date.now())) {
      this.timer = setTimeout(() => { this.automatic = true; void this.check(); }, startupDelayMs);
      this.timer.unref();
    }
  }
  async check(): Promise<UpdateState> {
    // The launch timer has done its job once any check runs, and re-checking a staged update would
    // hand Squirrel a second download and cancel the install the user is about to trigger.
    this.dispose();
    if (this.state.phase === 'unsupported' || this.state.phase === 'checking' || this.state.phase === 'downloading'
      || this.state.phase === 'ready') return this.state;
    this.patch({ phase: 'checking', error: undefined });
    try {
      const result = await autoUpdater.checkForUpdates();
      // An automatic download reports its own failure through the `error` event; nobody else awaits
      // this promise, so it needs a handler of its own.
      void result?.downloadPromise?.catch(() => undefined);
      const settings = await this.store.markChecked();
      this.patch({ checkedAt: settings.lastCheckedAt });
      if (this.current().phase === 'checking') this.patch({ phase: result?.isUpdateAvailable ? 'available' : 'current' });
    } catch (error) { this.fail(error); }
    return this.state;
  }
  async download(): Promise<UpdateState> {
    if (this.state.phase !== 'available') return this.state;
    this.patch({ phase: 'downloading', percent: 0, error: undefined });
    try { await autoUpdater.downloadUpdate(); }
    catch (error) { this.fail(error); }
    return this.state;
  }
  install(): void {
    if (this.state.phase !== 'ready') return;
    console.info('[EasyShot:update] Restarting to install', this.state.latestVersion);
    autoUpdater.quitAndInstall();
  }
  async save(value: unknown): Promise<UpdateState> {
    const settings = await this.store.save(value);
    autoUpdater.autoDownload = autoDownloadEnabled(settings.preferences.autoDownload);
    this.patch({ preferences: settings.preferences, checkedAt: settings.lastCheckedAt });
    return this.state;
  }
  dispose(): void { if (this.timer) clearTimeout(this.timer); }
}