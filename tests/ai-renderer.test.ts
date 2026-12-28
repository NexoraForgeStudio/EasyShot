import assert from 'node:assert/strict';
import test from 'node:test';
import { AiRendererService } from '../electron/ai-renderer.ts';

function fakeWindow(result?: unknown) {
  let closed = false;
  return {
    webContents: {
      executeJavaScript: async (script: string) => {
        assert.match(script, /easyshotAiRender\.render/);
        return result ?? { dataUrl: 'data:image/png;base64,cG5n', options: { format: 'png', width: 2, height: 1, quality: 92, matte: '#ffffff' } };
      },
    },
    loadFile: async () => {},
    destroy: () => { closed = true; },
    isDestroyed: () => closed,
  };
}

const document = { source: 'data:image/png;base64,cG5n', width: 2, height: 1, crop: { x: 0, y: 0, width: 2, height: 1 }, annotations: [] } as any;
const options = { format: 'png', width: 2, height: 1, quality: 92, matte: '#ffffff' } as const;

test('hidden renderer calls the local rendering protocol and returns PNG bytes', async () => {
  const service = new AiRendererService(() => fakeWindow() as any);
  const result = await service.export(document, options, new AbortController().signal);
  assert.deepEqual(result, Buffer.from('png'));
  await service.close();
});

test('renderer cancellation rejects pending work and allows the next render', async () => {
  let reject!: (error: Error) => void;
  const window = fakeWindow();
  window.webContents.executeJavaScript = () => new Promise((_resolve, r) => { reject = r; });
  const service = new AiRendererService(() => window as any);
  const controller = new AbortController();
  const pending = service.export(document, options, controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, /cancel|取消/i);
  reject(new Error('late failure'));
  assert.equal(window.isDestroyed(), true);
  const service2 = new AiRendererService(() => fakeWindow() as any);
  assert.deepEqual(await service2.export(document, options, new AbortController().signal), Buffer.from('png'));
  await Promise.all([service.close(), service2.close()]);
});

test('renderer rejects invalid protocol output and call timeouts', async () => {
  const bad = new AiRendererService(() => fakeWindow({ dataUrl: 'https://example.com/x.png' }) as any);
  await assert.rejects(bad.export(document, options, new AbortController().signal), /invalid|render/i);
  await bad.close();
  const hanging = fakeWindow();
  hanging.webContents.executeJavaScript = () => new Promise(() => {});
  const slow = new AiRendererService(() => hanging as any, 20);
  await assert.rejects(slow.export(document, options, new AbortController().signal), /timeout|超时/i);
  await slow.close();
});
