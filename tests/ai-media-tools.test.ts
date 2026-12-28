import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ArtifactStore } from '../electron/ai-artifacts.ts';
import { createMediaTools, type MediaToolDependencies } from '../electron/ai-media-tools.ts';

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function fixture(t: test.TestContext) {
  const calls = { capture: 0, export: 0, ocr: 0, copy: 0, remove: 0, cancelOcr: 0 };
  const dependencies: MediaToolDependencies = {
    listSources: async () => [{ id: 'screen:1', name: 'Built-in display', kind: 'screen', thumbnail: 'data:image/png;base64,AA==' }],
    capture: async () => { calls.capture += 1; return { id: '11111111-1111-4111-8111-111111111111', name: 'Built-in display', width: 800, height: 600, png }; },
    listHistory: async () => [{ id: '11111111-1111-4111-8111-111111111111', name: 'Shot', createdAt: '2026-01-01T00:00:00.000Z', width: 800, height: 600 }],
    openCapture: async id => {
      if (id !== '11111111-1111-4111-8111-111111111111') throw new Error('Capture not found');
      return { id, name: 'Shot', createdAt: '2026-01-01T00:00:00.000Z', width: 800, height: 600, png };
    },
    inspectImage: () => ({ width: 800, height: 600 }),
    exportImage: async (_bytes, options) => { calls.export += 1; return options.format === 'jpeg' ? Buffer.from([0xff, 0xd8, 0xff]) : png; },
    recognize: async (_bytes, _languages, _layout, progress) => { calls.ocr += 1; progress({ status: 'recognizing', progress: 0.5 }); return { text: 'Hello EasyShot', confidence: 99 }; },
    cancelOcr: () => { calls.cancelOcr += 1; },
    copyImage: async () => { calls.copy += 1; },
    deleteCapture: async () => { calls.remove += 1; },
    captureWeb: async () => png,
  };
  return { dependencies, calls };
}

function tool(tools: ReturnType<typeof createMediaTools>, name: string) {
  const found = tools.find(item => item.name === name);
  assert.ok(found, `${name} must be registered`);
  return found;
}

const context = { signal: new AbortController().signal, progress: (_value: number, _message?: string) => {} };

test('capture sources and history expose metadata without Base64 image bodies', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-media-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { dependencies } = fixture(t);
  const tools = createMediaTools(dependencies, new ArtifactStore(root));
  assert.equal((await tool(tools, 'easyshot.capture.sources').handler({}, context) as any).sources[0].id, 'screen:1');
  const history = await tool(tools, 'easyshot.history.list').handler({ limit: 20 }, context) as any;
  assert.equal(history.items[0].name, 'Shot');
  assert.equal(history.items[0].dataUrl, undefined);
});

test('capture requires confirmation and returns a managed artifact', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-media-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { dependencies, calls } = fixture(t);
  const artifacts = new ArtifactStore(root);
  const tools = createMediaTools(dependencies, artifacts);
  const capture = tool(tools, 'easyshot.capture');
  await assert.rejects(async () => capture.handler({ target: 'fullscreen', confirm: false }, context), /confirm/i);
  assert.equal(calls.capture, 0);
  const result = await capture.handler({ target: 'fullscreen', confirm: true }, context) as any;
  assert.equal(result.capture.id, '11111111-1111-4111-8111-111111111111');
  assert.equal(result.artifact.mimeType, 'image/png');
  assert.equal((await artifacts.read(result.artifact.id))?.data.toString('hex'), png.toString('hex'));
  assert.equal(calls.capture, 1);
});

test('image export accepts capture or artifact IDs and validates dimensions', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-media-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { dependencies, calls } = fixture(t);
  const artifacts = new ArtifactStore(root);
  const source = await artifacts.put('source.png', png, 'image/png');
  const tools = createMediaTools(dependencies, artifacts);
  const exportTool = tool(tools, 'easyshot.image.export');
  const result = await exportTool.handler({ artifactId: source.id, format: 'jpeg', width: 400, height: 300, quality: 80, name: 'small.jpg' }, context) as any;
  assert.equal(result.artifact.name, 'small.jpg');
  assert.equal(result.artifact.mimeType, 'image/jpeg');
  assert.equal(calls.export, 1);
  await assert.rejects(async () => exportTool.handler({ artifactId: source.id, width: 0 }, context), /width|尺寸/i);
  await assert.rejects(async () => exportTool.handler({}, context), /captureId|artifactId/i);
  assert.equal(calls.export, 1);
});

test('OCR reads managed images reports progress and wires cancellation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-media-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { dependencies, calls } = fixture(t);
  const artifacts = new ArtifactStore(root);
  const source = await artifacts.put('source.png', png, 'image/png');
  const tools = createMediaTools(dependencies, artifacts);
  const controller = new AbortController();
  const progress: number[] = [];
  const result = await tool(tools, 'easyshot.ocr').handler({ artifactId: source.id, languages: ['eng'], layout: true }, {
    signal: controller.signal,
    progress: value => progress.push(value),
  }) as any;
  assert.equal(result.text, 'Hello EasyShot');
  assert.deepEqual(progress, [0.5]);
  assert.equal(calls.ocr, 1);
  const pending = new Promise(() => {});
  dependencies.recognize = async () => pending;
  const job = tool(tools, 'easyshot.ocr').handler({ artifactId: source.id }, { signal: controller.signal, progress: () => {} });
  controller.abort();
  await assert.rejects(job, /cancelled/i);
  assert.equal(calls.cancelOcr, 1);
});

test('web capture requires confirmation, passes cancellation and returns a managed PNG', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-media-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { dependencies } = fixture(t);
  let signal: AbortSignal | undefined;
  dependencies.captureWeb = async (_url, value) => { signal = value; return png; };
  const artifacts = new ArtifactStore(root);
  const capture = tool(createMediaTools(dependencies, artifacts), 'easyshot.capture.web');
  await assert.rejects(capture.handler({ url: 'https://example.test', confirm: false }, context), /confirm/i);
  const controller = new AbortController();
  const result = await capture.handler({ url: 'https://example.test', confirm: true }, { signal: controller.signal, progress: () => {} }) as any;
  assert.equal(signal, controller.signal);
  assert.equal(result.artifact.mimeType, 'image/png');
  assert.deepEqual((await artifacts.read(result.artifact.id))?.data, png);
});

test('clipboard and history deletion require explicit confirmation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-media-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { dependencies, calls } = fixture(t);
  const tools = createMediaTools(dependencies, new ArtifactStore(root));
  const id = '11111111-1111-4111-8111-111111111111';
  await assert.rejects(async () => tool(tools, 'easyshot.image.copy').handler({ captureId: id, confirm: false }, context), /confirm/i);
  await assert.rejects(async () => tool(tools, 'easyshot.history.delete').handler({ id, confirm: false }, context), /confirm/i);
  assert.equal(calls.copy, 0);
  assert.equal(calls.remove, 0);
  await tool(tools, 'easyshot.image.copy').handler({ captureId: id, confirm: true }, context);
  await tool(tools, 'easyshot.history.delete').handler({ id, confirm: true }, context);
  assert.equal(calls.copy, 1);
  assert.equal(calls.remove, 1);
});
