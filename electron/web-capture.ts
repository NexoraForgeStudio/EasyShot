import { BrowserWindow, session } from 'electron';
import type { NativeImage } from 'electron';
import { nativeImage } from 'electron';
import { randomUUID } from 'node:crypto';
import { validateLongImage } from '../src/shared/scroll.ts';
import { isPublicInternetAddress, validatePublicHttpUrl, type Lookup } from './web-url.ts';

export class WebCapture {
  private active?: BrowserWindow;
  constructor(private resolve: Lookup = async host => (await import('node:dns/promises')).lookup(host, { all: true })) {}
  cancel(): void { if (this.active && !this.active.isDestroyed()) this.active.destroy(); }
  async capture(value: unknown, signal?: AbortSignal): Promise<NativeImage> {
    if (this.active) throw new Error('已有网页截图任务正在进行');
    const url = await validatePublicHttpUrl(value, this.resolve);
    if (signal?.aborted) throw new Error('网页截图已取消');
    const isolated = session.fromPartition(`easyshot-web-${randomUUID()}`);
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.on('will-download', event => event.preventDefault());
    isolated.resolveHost = async host => {
      const addresses = await this.resolve(host);
      if (!addresses.length || addresses.some(item => !isPublicInternetAddress(item.address))) throw new Error('禁止访问内网、本机或保留地址');
      return { endpoints: addresses.map(item => ({ address: item.address, family: item.family === 6 ? 'ipv6' as const : 'ipv4' as const })) };
    };
    isolated.webRequest.onBeforeRequest((details, callback) => {
      try { callback({ cancel: !['http:', 'https:', 'data:', 'blob:'].includes(new URL(details.url).protocol) }); }
      catch { callback({ cancel: true }); }
    });
    const target = new BrowserWindow({
      width: 1280, height: 800, useContentSize: true, show: false,
      webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    this.active = target;
    const cancel = () => { if (!target.isDestroyed()) target.destroy(); };
    signal?.addEventListener('abort', cancel, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; this.cancel(); }, 45000);
    target.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    try {
      await target.loadURL(url.href);
      // Windows' classic scrollbar takes 16px out of the layout viewport, which would shrink the measured
      // cssContentSize and the screenshot to 1264px. macOS uses overlay scrollbars, so hide it on every host
      // and capture the same 1280px page.
      await target.webContents.insertCSS('::-webkit-scrollbar { display: none !important; }');
      target.webContents.debugger.attach('1.3');
      await target.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: 1280, height: 800, deviceScaleFactor: 1, mobile: false,
      });
      for (let position = 0; position < 30000; position += 650) {
        const size = await target.webContents.executeJavaScript('({width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight})') as { width: number; height: number };
        validateLongImage(size.width, size.height);
        await target.webContents.executeJavaScript(`window.scrollTo(0, ${position}); new Promise(resolve => setTimeout(resolve, 120))`);
        if (position + 800 >= size.height) break;
      }
      await target.webContents.executeJavaScript('window.scrollTo(0,0); Promise.race([document.fonts.ready, new Promise(resolve => setTimeout(resolve, 1500))])');
      const metrics = await target.webContents.debugger.sendCommand('Page.getLayoutMetrics');
      const { width, height } = metrics.cssContentSize as { width: number; height: number };
      validateLongImage(Math.ceil(width), Math.ceil(height));
      const result = await target.webContents.debugger.sendCommand('Page.captureScreenshot', {
        format: 'png', captureBeyondViewport: true, fromSurface: true,
        clip: { x: 0, y: 0, width: Math.ceil(width), height: Math.ceil(height), scale: 1 },
      });
      return nativeImage.createFromBuffer(Buffer.from(result.data as string, 'base64'));
    } catch (error) {
      if (timedOut) throw new Error('网页截图超过 45 秒，请检查网络或缩小网页范围');
      if (target.isDestroyed()) throw new Error('网页截图已取消');
      throw new Error(`网页截图失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (!target.isDestroyed()) target.destroy();
      this.active = undefined;
      await isolated.clearStorageData();
    }
  }
}
