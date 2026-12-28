import type { EditorDocument, ImageExportOptions } from '../src/shared/model.ts';
import { maxImageExportBytes } from '../src/shared/image-export.ts';

interface RendererWindow {
  webContents: { executeJavaScript(code: string): Promise<unknown> };
  loadFile(path: string): Promise<void>;
  destroy(): void;
  isDestroyed(): boolean;
}

interface RenderResponse { dataUrl: string; options: ImageExportOptions; error?: string }

export class AiRendererService {
  private createWindow: () => RendererWindow;
  private timeoutMs: number;
  private entry: string;
  private window: RendererWindow | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private active: (() => void) | undefined;
  private closed = false;

  constructor(createWindow: () => RendererWindow, timeoutMs = 30_000, entry = 'ai-render.html') {
    this.createWindow = createWindow;
    this.timeoutMs = timeoutMs;
    this.entry = entry;
  }

  export(document: EditorDocument, options: ImageExportOptions, signal: AbortSignal): Promise<Buffer> {
    const result = this.queue.then(() => this.run(document, options, signal), () => this.run(document, options, signal));
    this.queue = result.catch(() => {});
    return result;
  }

  private async run(document: EditorDocument, options: ImageExportOptions, signal: AbortSignal): Promise<Buffer> {
    if (this.closed) throw new Error('Renderer is closed');
    if (signal.aborted) throw new Error('Render cancelled');
    if (!this.window || this.window.isDestroyed()) {
      this.window = this.createWindow();
      await this.window.loadFile(this.entry);
    }
    const window = this.window;
    let onAbort: () => void;
    try {
      const response = await new Promise<RenderResponse>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Editor render timeout')), this.timeoutMs);
        const finish = (callback: () => void) => {
          clearTimeout(timeout);
          signal.removeEventListener('abort', onAbort);
          if (this.active === cancel) this.active = undefined;
          callback();
        };
        const cancel = () => {
          finish(() => { window.destroy(); reject(new Error('Render cancelled')); });
        };
        onAbort = cancel;
        this.active = cancel;
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) { cancel(); return; }
        window.webContents.executeJavaScript(`window.easyshotAiRender?.render ? window.easyshotAiRender.render(${JSON.stringify(document)}, ${JSON.stringify(options)}) : ({ error: 'Renderer API unavailable' })`)
          .then(value => finish(() => resolve(value as RenderResponse)), error => finish(() => reject(error)));
      });
      if (response?.error) throw new Error(`Editor render failed: ${response.error}`);
      if (!response || typeof response.dataUrl !== 'string' || !response.dataUrl.startsWith('data:image/png;base64,') && !response.dataUrl.startsWith('data:image/jpeg;base64,')) {
        throw new Error('Invalid editor render response');
      }
      const payload = response.dataUrl.slice(response.dataUrl.indexOf(',') + 1);
      const bytes = Buffer.from(payload, 'base64');
      if (!payload || bytes.length > maxImageExportBytes || bytes.toString('base64') !== payload) throw new Error('Invalid or oversized rendered image');
      return bytes;
    } catch (error) {
      if (!window.isDestroyed()) window.destroy();
      throw error;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.active?.();
    this.window?.destroy();
    this.window = undefined;
    await this.queue.catch(() => {});
  }
}
