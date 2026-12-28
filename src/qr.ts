import { loadImage } from './render';
import { validateQrSize } from './shared/qr';
import type { Result } from './shared/model';

export function recognizeQr(png: string, signal: AbortSignal): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let worker: Worker | undefined, finished = false;
    const finish = (error?: Error, value: string | null = null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer); worker?.terminate(); signal.removeEventListener('abort', abort);
      if (error) reject(error); else resolve(value);
    };
    const abort = () => finish(new Error('已取消二维码识别'));
    const timer = setTimeout(() => finish(new Error('二维码识别超过 15 秒，请裁剪到二维码区域后重试')), 15000);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) { abort(); return; }
    void loadImage(png).then(image => {
      if (finished) return;
      const width = image.naturalWidth, height = image.naturalHeight;
      validateQrSize(width, height);
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('无法创建二维码识别画布');
      context.fillStyle = 'white'; context.fillRect(0, 0, width, height); context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, width, height).data;
      canvas.width = canvas.height = 0;
      worker = new Worker(new URL('./qr-worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<Result<string | null>>) => {
        const result = event.data;
        if (!result || typeof result.ok !== 'boolean') { finish(new Error('二维码识别引擎返回无效结果')); return; }
        if (!result.ok) finish(new Error(result.error));
        else if (result.value === null || typeof result.value === 'string') finish(undefined, result.value);
        else finish(new Error('二维码识别引擎返回无效内容'));
      };
      worker.onerror = event => { event.preventDefault(); finish(new Error(`二维码识别引擎启动或执行失败：${event.message}`)); };
      worker.onmessageerror = () => finish(new Error('无法读取二维码识别结果'));
      worker.postMessage({ pixels, width, height }, [pixels.buffer]);
    }).catch(error => finish(error instanceof Error ? error : new Error(String(error))));
  });
}
