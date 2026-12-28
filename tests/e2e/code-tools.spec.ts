import { test, expect } from '@playwright/test';
import { setup, finish, openCodesTool, openMoreMenu, openQrViewer, closeOcrViewer } from './annotation-fixture';
import QRCode from 'qrcode';
import { prepareZXingModule, writeBarcode } from 'zxing-wasm';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(await readFile(require.resolve('zxing-wasm/full/zxing_full.wasm'))).buffer } });

test('offline same-image multi-QR and barcode batch preserves locations and repeated payloads, copies plain content and leaves the editor unchanged', async () => {
  const { app, page, root } = await setup();
  try {
    const qr = await QRCode.toDataURL('多码 payload', { width: 180, margin: 4 });
    const bar = await writeBarcode('LOCAL-128-2026', { format: 'Code128', scale: 3 });
    if (!bar.image) throw new Error(bar.error);
    const png = await page.evaluate(async ({ qr, barcode }) => {
      const canvas = document.createElement('canvas');canvas.width = 900;canvas.height = 450;const c = canvas.getContext('2d')!;c.fillStyle = 'white';c.fillRect(0, 0, 900, 450);
      for (const [url, x, y] of [[qr, 30, 20], [qr, 300, 20], [`data:image/png;base64,${barcode}`, 30, 260]] as const) {
        const image = new Image();image.src = url;await image.decode();c.drawImage(image, x, y);
      }
      return canvas.toDataURL();
    }, { qr, barcode: Buffer.from(await bar.image.arrayBuffer()).toString('base64') });
    const file = join(root, 'multi.png'), blank = join(root, 'blank.png');
    await writeFile(file, Buffer.from(png.split(',')[1], 'base64'));
    await writeFile(blank, Buffer.from((await page.getByLabel('截图编辑画布').evaluate(c => (c as HTMLCanvasElement).toDataURL())).split(',')[1], 'base64'));
    const network: string[] = [];page.context().on('request', request => { if (/^https?:/.test(request.url())) network.push(request.url()); });
    await openCodesTool(page);
    await page.getByLabel('批量扫码图片', { exact: true }).setInputFiles([file, blank]);
    await page.getByRole('button', { name: '开始批量识别', exact: true }).click();
    await expect(page.getByText('多码 payload', { exact: true })).toHaveCount(2);await expect(page.getByText('LOCAL-128-2026', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '复制 multi.png 结果 1', exact: true }).click();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('多码 payload');
    await page.getByRole('button', { name: '复制全部识别结果 JSON', exact: true }).click();
    const results = JSON.parse(await app.evaluate(({ clipboard }) => clipboard.readText()));
    expect(results).toHaveLength(3);expect(results.every((r: { position: { topLeft: { x: number } } }) => r.position.topLeft.x >= 0)).toBe(true);
    expect(network).toEqual([]);
    await page.getByRole('button', { name: '关闭条码与二维码工具', exact: true }).click();await expect(page.getByTestId('annotation-count')).toHaveText('5 个标注');
    expect(await page.evaluate(() => window.easyshot.history())).toEqual({ ok: true, value: [] });
  } finally { await finish(app, root); }
});

test('QR generation preserves Unicode/newlines, exports exact-size PNG and copies image bytes that decode through the independent legacy QR reader', async () => {
  const { app, page, root } = await setup();
  try {
    const payload = '你好 EasyShot\nhttps://example.invalid/?a=1&b=本地';
    await openCodesTool(page);await page.getByRole('tab', { name: '生成二维码', exact: true }).click();
    await page.getByLabel('二维码生成内容', { exact: true }).fill(payload);await page.getByLabel('二维码边长（像素）', { exact: true }).fill('384');
    await page.getByRole('button', { name: '生成二维码图片', exact: true }).click();await expect(page.getByLabel('生成的二维码', { exact: true })).toBeVisible();
    const file = join(root, 'generated.png');await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
    await page.getByRole('button', { name: '保存二维码 PNG', exact: true }).click();await expect(page.getByRole('status').filter({ hasText: '二维码 PNG 已保存' })).toBeVisible();
    const bytes = await readFile(file);expect(bytes.readUInt32BE(16)).toBe(384);expect(bytes.readUInt32BE(20)).toBe(384);
    await page.getByRole('button', { name: '复制二维码图片', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '二维码图片已复制' })).toBeVisible();
    expect(await app.evaluate(async ({ clipboard, nativeImage }) => {
      const blob = await (await clipboard.read())[0].getType('image/png');
      return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).getSize();
    })).toEqual({ width: 384, height: 384 });
    await page.getByLabel('二维码生成内容', { exact: true }).fill('changed');await expect(page.getByRole('button', { name: '保存二维码 PNG', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '关闭条码与二维码工具', exact: true }).click();
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, file);
    // Import lives in the hidden sidebar, so return to the library and pick the whole-image QR reader.
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '返回图库', exact: true }).click();
    await page.getByRole('button', { name: '导入图片', exact: true }).first().click();
    await openMoreMenu(page);
    await page.getByRole('button', { name: '识别二维码', exact: true }).click();
    const viewer = await openQrViewer(app);
    await expect(viewer.getByLabel('二维码内容', { exact: true })).toHaveText(payload);
    await closeOcrViewer(app);
  } finally { await finish(app, root); }
});

test('all named offline formats decode real generated images in one sequential batch', async () => {
  const { app, page, root } = await setup();
  try {
    const samples = [
      ['Code128', 'CODE-128'], ['Code39', 'CODE39'], ['EAN13', '5901234123457'], ['EAN8', '96385074'],
      ['UPCA', '036000291452'], ['UPCE', '01234565'], ['ITF', '12345678'], ['Codabar', 'A12345B'],
      ['PDF417', 'PDF417 payload'], ['DataMatrix', 'DataMatrix payload'], ['Aztec', 'Aztec payload'], ['QRCode', 'QR payload'],
    ] as const;
    const files: string[] = [];
    for (const [format, text] of samples) {
      const encoded = await writeBarcode(text, { format, scale: 4, addQuietZones: true });if (!encoded.image) throw new Error(encoded.error);
      const file = join(root, `${format}.png`);await writeFile(file, Buffer.from(await encoded.image.arrayBuffer()));files.push(file);
    }
    await openCodesTool(page);await page.getByLabel('批量扫码图片', { exact: true }).setInputFiles(files);
    await page.getByRole('button', { name: '开始批量识别', exact: true }).click();await expect(page.getByRole('status').filter({ hasText: '本批处理已结束' })).toBeVisible();
    for (const [i, [format, text]] of samples.entries()) {
      const row = page.getByRole('region', { name: `扫码图片 ${i + 1}`, exact: true });
      const expected = format === 'UPCA' ? `0${text}` : format === 'UPCE' ? '0012345000065' : text;
      await expect(row.getByText(expected, { exact: true })).toBeVisible();
    }
  } finally { await finish(app, root); }
});

test('batch cancellation retains only completed rows; exact 15-second worker deadline terminates the worker and reports errors', async () => {
  const { app, page, root } = await setup();
  try {
    const one = join(root, 'one.png'), two = join(root, 'two.png');
    await writeFile(one, await QRCode.toBuffer('completed payload', { width: 240 }));await writeFile(two, await QRCode.toBuffer('never acknowledged', { width: 240 }));
    await page.evaluate(() => {
      const RealWorker = window.Worker;let created = 0, terminated = 0;
      Object.assign(window, { codeWorkerStats: () => ({ created, terminated }) });
      window.Worker = class extends RealWorker {
        constructor(url: string | URL, options?: WorkerOptions) { super(url, options);if (++created > 1) this.addEventListener('message', e => e.stopImmediatePropagation()); }
        terminate() { terminated++;super.terminate(); }
      };
    });
    await openCodesTool(page);await page.getByLabel('批量扫码图片', { exact: true }).setInputFiles([one, two]);
    await page.getByRole('button', { name: '开始批量识别', exact: true }).click();await expect(page.getByText('completed payload', { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as Window & { codeWorkerStats: () => { created: number } }).codeWorkerStats().created)).toBe(2);
    await page.getByRole('button', { name: '取消条码操作', exact: true }).click();await expect(page.getByRole('alert')).toContainText('已取消');
    await expect(page.getByText('completed payload', { exact: true })).toBeVisible();await expect(page.getByText('never acknowledged', { exact: true })).toHaveCount(0);
    const now = new Date('2030-01-01T00:00:00Z');await page.clock.install({ time: new Date(now.getTime() - 60000) });await page.clock.pauseAt(now);
    await page.getByLabel('批量扫码图片', { exact: true }).setInputFiles(two);await page.getByRole('button', { name: '开始批量识别', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as Window & { codeWorkerStats: () => { created: number } }).codeWorkerStats().created)).toBe(3);
    await page.clock.fastForward(14999);await expect(page.getByRole('button', { name: '取消条码操作', exact: true })).toBeVisible();
    await page.clock.fastForward(1);await expect(page.getByRole('alert')).toContainText('超过 15 秒');
    expect(await page.evaluate(() => (window as Window & { codeWorkerStats: () => { terminated: number } }).codeWorkerStats().terminated)).toBe(3);
  } finally { await finish(app, root); }
});
