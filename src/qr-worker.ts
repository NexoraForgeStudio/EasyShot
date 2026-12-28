import { decodeQr } from './shared/qr';
import type { Result } from './shared/model';

self.onmessage = (event: MessageEvent<{ pixels: Uint8ClampedArray; width: number; height: number }>) => {
  let result: Result<string | null>;
  try { result = { ok: true, value: decodeQr(event.data.pixels, event.data.width, event.data.height) }; }
  catch (error) { result = { ok: false, error: error instanceof Error ? error.message : '二维码识别失败' }; }
  self.postMessage(result);
};
