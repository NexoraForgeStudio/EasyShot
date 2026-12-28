import { prepareZXingModule, readBarcodes, writeBarcode } from 'zxing-wasm';
import wasm from 'zxing-wasm/full/zxing_full.wasm?url&inline';
import { codeFormats, normalizeCodeResults, qrRaster, validateQrGeneration } from './shared/code-tools';
import { validateQrSize } from './shared/qr';
import type { CodeRequest, CodeResponse } from './shared/code-tools';
import type { Result } from './shared/model';

if (!wasm.startsWith('data:application/wasm;base64,')) throw new Error('离线条码引擎未内嵌，拒绝访问网络');
prepareZXingModule({ overrides: {
  wasmBinary: Uint8Array.from(atob(wasm.slice(wasm.indexOf(',') + 1)), char => char.charCodeAt(0)).buffer,
  locateFile: () => wasm,
} });
self.onmessage = async (event: MessageEvent<CodeRequest>) => {
  let result: Result<CodeResponse>;
  try {
    const input = event.data;
    if (input.type === 'scan') {
      validateQrSize(input.width, input.height);
      if (!(input.pixels instanceof Uint8ClampedArray) || input.pixels.length !== input.width * input.height * 4) throw new Error('扫码图片像素数据无效');
      const codes = await readBarcodes(new ImageData(new Uint8ClampedArray(input.pixels), input.width, input.height), { formats: [...codeFormats], tryHarder: true, tryRotate: true, tryInvert: true, maxNumberOfSymbols: 65, textMode: 'Plain' });
      result = { ok: true, value: { type: 'scan', codes: normalizeCodeResults(codes, input.width, input.height) } };
    } else if (input.type === 'generate') {
      validateQrGeneration(input.text, input.size);
      const encoded = await writeBarcode(input.text, { format: 'QRCode', scale: 1, addQuietZones: true, options: 'ecLevel=M' });
      if (encoded.error) throw new Error(`二维码生成失败：${encoded.error}`);
      result = { ok: true, value: { type: 'generate', pixels: qrRaster(encoded.symbol, input.size), size: input.size } };
    } else throw new Error('无效的条码工具操作');
  } catch (error) { result = { ok: false, error: error instanceof Error ? error.message : '离线条码操作失败' }; }
  if (result.ok && result.value.type === 'generate') self.postMessage(result, { transfer: [result.value.pixels.buffer] });
  else self.postMessage(result);
};
