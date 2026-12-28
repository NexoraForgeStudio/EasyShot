import { loadImage } from './render';
import { validateQrSize } from './shared/qr';
import { validateQrGeneration } from './shared/code-tools';
import type { CodeRequest, CodeResponse } from './shared/code-tools';
import type { Result } from './shared/model';

function codeJob(input: CodeRequest, signal: AbortSignal): Promise<CodeResponse> {
  return new Promise((resolve, reject) => {
    let worker: Worker | undefined, done = false;
    const finish = (error?: Error, value?: CodeResponse) => {
      if (done) return;
      done = true;clearTimeout(timer);worker?.terminate();signal.removeEventListener('abort', abort);
      if (error) reject(error);else if (value) resolve(value);else reject(new Error('条码引擎未返回结果'));
    };
    const abort = () => finish(new Error('已取消条码操作'));
    const timer = setTimeout(() => finish(new Error('条码操作超过 15 秒，请缩小图片或减少内容')), 15000);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) { abort();return; }
    try {
      worker = new Worker(new URL('./code-worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<Result<CodeResponse>>) => {
        const r = event.data;
        if (!r || typeof r.ok !== 'boolean') { finish(new Error('条码引擎返回无效结果'));return; }
        if (!r.ok) finish(new Error(r.error));
        else if (r.value?.type === input.type) finish(undefined, r.value);
        else finish(new Error('条码引擎返回无效操作结果'));
      };
      worker.onerror = event => { event.preventDefault();finish(new Error(`本地条码引擎失败：${event.message}`)); };
      worker.onmessageerror = () => finish(new Error('无法读取条码引擎结果'));
      worker.postMessage(input, input.type === 'scan' ? [input.pixels.buffer] : []);
    } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
  });
}
export async function scanCodes(source: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const image = await loadImage(source);signal.throwIfAborted();
  const width = image.naturalWidth, height = image.naturalHeight;validateQrSize(width, height);
  const canvas = document.createElement('canvas');canvas.width = width;canvas.height = height;
  const c = canvas.getContext('2d');if (!c) throw new Error('无法创建条码识别画布');
  c.fillStyle = '#fff';c.fillRect(0, 0, width, height);c.drawImage(image, 0, 0);
  const pixels = c.getImageData(0, 0, width, height).data;canvas.width = canvas.height = 0;
  const result = await codeJob({ type: 'scan', pixels, width, height }, signal);
  if (result.type !== 'scan') throw new Error('条码识别返回无效结果');
  return result.codes;
}
export async function generateQr(text: string, size: number, signal: AbortSignal) {
  validateQrGeneration(text, size);
  const result = await codeJob({ type: 'generate', text, size }, signal);
  if (result.type !== 'generate' || !(result.pixels instanceof Uint8ClampedArray) || result.size !== size || result.pixels.length !== size * size * 4) throw new Error('二维码引擎返回无效图片');
  const canvas = document.createElement('canvas');canvas.width = canvas.height = size;
  const c = canvas.getContext('2d');if (!c) throw new Error('无法创建二维码输出画布');
  c.putImageData(new ImageData(new Uint8ClampedArray(result.pixels), size, size), 0, 0);
  const png = canvas.toDataURL('image/png');canvas.width = canvas.height = 0;return png;
}
