import { test, expect, _electron as electron } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import QRCode from 'qrcode';

const token = 'easyshot-e2e-token';

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') { reject(new Error('No TCP port')); return; }
      server.close(error => error ? reject(error) : resolve(address.port));
    });
  });
}

async function rpc(port: number, method: string, params: Record<string, unknown> = {}, auth = token) {
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', connection: 'close' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const text = await response.text();
  if (!response.ok) return { status: response.status, text };
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    const line = text.split('\n').find(value => value.startsWith('data: '));
    return { status: response.status, body: line ? JSON.parse(line.slice(6)) : null };
  }
  return { status: response.status, body: JSON.parse(text) };
}

function value(response: Awaited<ReturnType<typeof rpc>>): any {
  expect(response.status).toBe(200);
  expect(response.body?.result?.isError, response.body?.result?.content?.[0]?.text).not.toBe(true);
  return JSON.parse(response.body.result.content[0].text);
}

async function waitForJob(port: number, jobId: string): Promise<any> {
  let job: any;
  await expect.poll(async () => {
    job = value(await rpc(port, 'tools/call', { name: 'easyshot.job.get', arguments: { id: jobId } }));
    if (job.status === 'failed') throw new Error(job.error);
    return job.status;
  }, { timeout: 150000, intervals: [100, 250, 500, 1000] }).toBe('succeeded');
  return job;
}

function pngSize(bytes: Buffer): { width: number; height: number } {
  expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test('MCP captures a synthetic screen, exports it, downloads the artifact and runs OCR', async () => {
  test.setTimeout(180000);
  const root = await mkdtemp(join(tmpdir(), 'easyshot-mcp-e2e-'));
  const port = await freePort();
  const app: ElectronApplication = await electron.launch({
    args: [process.env.EASYSHOT_TEST_APP ?? '.'],
    env: { ...process.env, EASYSHOT_DATA_DIR: root, EASYSHOT_LOCALE: 'zh-CN', EASYSHOT_API_TOKEN: token, EASYSHOT_API_PORT: String(port) },
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('button', { name: '新建截图', exact: true })).toBeVisible();
    const qr = QRCode.create('https://example.test/easyshot', { errorCorrectionLevel: 'L' });
    const image = await page.evaluate(matrix => {
      const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 300;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#ffffff'; context.fillRect(0, 0, 400, 300);
      context.fillStyle = '#000000'; context.font = '32px Arial'; context.fillText('Hello EasyShot', 40, 100);
      const scale = 2, size = (matrix.size + 8) * scale, left = (400 - size) / 2, top = 200;
      context.fillStyle = '#ffffff'; context.fillRect(left, top, size, size);
      context.fillStyle = '#000000';
      matrix.data.forEach((filled, index) => {
        if (!filled) return;
        const x = index % matrix.size, y = Math.floor(index / matrix.size);
        context.fillRect(left + (x + 4) * scale, top + (y + 4) * scale, scale, scale);
      });
      return canvas.toDataURL('image/png');
    }, qr.modules);
    await app.evaluate(({ desktopCapturer, systemPreferences, nativeImage, screen }, source) => {
      systemPreferences.getMediaAccessStatus = () => 'granted';
      const display = screen.getAllDisplays()[0];
      screen.getAllDisplays = () => [{ ...display, id: 701, bounds: { x: 0, y: 0, width: 400, height: 300 }, size: { width: 400, height: 300 }, scaleFactor: 1 }];
      screen.getDisplayNearestPoint = () => screen.getAllDisplays()[0];
      const thumbnail = nativeImage.createFromDataURL(source);
      desktopCapturer.getSources = async () => [{ id: 'screen:701:0', display_id: '701', name: 'Synthetic display', appIcon: null, thumbnail }];
    }, image);

    await expect.poll(async () => (await fetch(`http://127.0.0.1:${port}/health`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    expect((await rpc(port, 'initialize', {}, 'wrong')).status).toBe(401);
    const initialized = await rpc(port, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'easyshot-e2e', version: '1.0.0' } });
    expect(initialized.body?.result?.serverInfo?.name).toBe('EasyShot');
    const listed = await rpc(port, 'tools/list', {});
    expect(listed.body?.result?.tools?.map((item: any) => item.name)).toEqual(expect.arrayContaining(['easyshot.capture', 'easyshot.capture.web', 'easyshot.qr.decode', 'easyshot.settings.get', 'easyshot.diagnostics.get', 'easyshot.image.export', 'easyshot.ocr', 'easyshot.project.edit', 'easyshot.project.export', 'easyshot.audio.import', 'easyshot.recording.source.import', 'easyshot.recording.edit', 'easyshot.recording.export']));

    const queued = value(await rpc(port, 'tools/call', { name: 'easyshot.capture', arguments: { target: 'source', sourceId: 'screen:701:0', confirm: true, idempotencyKey: 'capture-e2e' } }));
    const captureJob = await waitForJob(port, queued.jobId);
    const capture = captureJob.result;
    expect(capture.capture.width).toBe(400);
    expect(capture.capture.height).toBe(300);
    const captured = await fetch(`http://127.0.0.1:${port}/artifacts/${capture.artifact.id}`, { headers: { authorization: `Bearer ${token}` } });
    expect(captured.status).toBe(200);
    const capturedBytes = Buffer.from(await captured.arrayBuffer());
    expect(pngSize(capturedBytes)).toEqual({ width: 400, height: 300 });
    const qrQueued = value(await rpc(port, 'tools/call', { name: 'easyshot.qr.decode', arguments: { artifactId: capture.artifact.id } }));
    const qrResult = (await waitForJob(port, qrQueued.jobId)).result;
    expect(qrResult.text).toBe('https://example.test/easyshot');
    expect(qrResult.found).toBe(true);

    const currentSettings = value(await rpc(port, 'tools/call', { name: 'easyshot.settings.get', arguments: {} }));
    const settingsApplied = value(await rpc(port, 'tools/call', { name: 'easyshot.settings.apply', arguments: { settings: currentSettings.settings, confirm: true } }));
    expect(settingsApplied.settings.format).toBe('easyshot-settings');
    expect((await rpc(port, 'tools/call', { name: 'easyshot.settings.apply', arguments: { settings: currentSettings.settings } })).body?.result?.isError).toBe(true);
    expect((await rpc(port, 'tools/call', { name: 'easyshot.presets.list', arguments: {} })).status).toBe(200);
    expect((await rpc(port, 'tools/call', { name: 'easyshot.diagnostics.get', arguments: {} })).status).toBe(200);
    expect((await rpc(port, 'tools/call', { name: 'easyshot.quick-access.get', arguments: {} })).status).toBe(200);
    expect((await rpc(port, 'tools/call', { name: 'easyshot.app.show', arguments: {} })).status).toBe(200);

    const exported = value(await rpc(port, 'tools/call', { name: 'easyshot.image.export', arguments: { artifactId: capture.artifact.id, format: 'png', width: 200, height: 150, name: 'resized.png' } }));
    const exportJob = await waitForJob(port, exported.jobId);
    const downloaded = await fetch(`http://127.0.0.1:${port}/artifacts/${exportJob.result.artifact.id}`, { headers: { authorization: `Bearer ${token}` } });
    expect(pngSize(Buffer.from(await downloaded.arrayBuffer()))).toEqual({ width: 200, height: 150 });

    const wav = Buffer.alloc(244);
    wav.write('RIFF', 0); wav.writeUInt32LE(236, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
    wav.write('data', 36); wav.writeUInt32LE(200, 40);
    const audioImport = value(await rpc(port, 'tools/call', { name: 'easyshot.audio.import', arguments: { dataUrl: `data:audio/wav;base64,${wav.toString('base64')}`, name: 'tone.wav' } }));
    const audioArtifact = (await waitForJob(port, audioImport.jobId)).result.artifact;
    expect(audioArtifact).toMatchObject({ name: 'tone.wav', mimeType: 'audio/wav', size: wav.length });
    const audioDownload = await fetch(`http://127.0.0.1:${port}/artifacts/${audioArtifact.id}`, { headers: { authorization: `Bearer ${token}` } });
    expect(Buffer.from(await audioDownload.arrayBuffer())).toEqual(wav);
    const invalidAudio = await rpc(port, 'tools/call', { name: 'easyshot.audio.import', arguments: { dataUrl: `data:audio/wav;base64,${Buffer.from('not audio').toString('base64')}`, name: 'fake.wav' } });
    expect(invalidAudio.body?.result?.isError).toBe(true);

    const history = value(await rpc(port, 'tools/call', { name: 'easyshot.history.list', arguments: {} }));
    expect(history.items.some((item: any) => item.id === capture.capture.id)).toBe(true);
    const ocr = value(await rpc(port, 'tools/call', { name: 'easyshot.ocr', arguments: { artifactId: capture.artifact.id, languages: ['eng'], layout: true } }));
    const ocrJob = await waitForJob(port, ocr.jobId);
    expect(ocrJob.result.text).toMatch(/Hello\s+EasyShot/i);
    expect(ocrJob.result.confidence).toBeGreaterThan(50);

    const original = capturedBytes;
    const project = value(await rpc(port, 'tools/call', { name: 'easyshot.project.create', arguments: { name: 'MCP edit', document: {
      source: `data:image/png;base64,${original.toString('base64')}`, width: 400, height: 300,
      crop: { x: 0, y: 0, width: 400, height: 300 }, annotations: [],
    } } }));
    expect(project.revision).toBe(1);
    expect(project.path).toBeUndefined();
    const edited = value(await rpc(port, 'tools/call', { name: 'easyshot.project.edit', arguments: { id: project.id, revision: 1, operations: [
      { type: 'annotation.add', annotation: { id: 'red', type: 'rectangle', x: 0, y: 0, width: 400, height: 300, color: '#ff0000', stroke: 2, filled: true } },
      { type: 'frame.set', frame: { background: 'solid', color: '#ffffff', colorEnd: '#ffffff', padding: 10, radius: 0, shadow: 'none' } },
    ] } }));
    expect(edited.revision).toBe(2);
    const conflict = await rpc(port, 'tools/call', { name: 'easyshot.project.edit', arguments: { id: project.id, revision: 1, operations: [{ type: 'annotation.clear' }] } });
    expect(conflict.body?.result?.isError).toBe(true);
    expect(conflict.body.result.content[0].text).toMatch(/revision|版本/i);
    const renderQueued = value(await rpc(port, 'tools/call', { name: 'easyshot.project.export', arguments: { projectId: project.id, format: 'png', name: 'edited.png' } }));
    const renderJob = await waitForJob(port, renderQueued.jobId);
    const rendered = await fetch(`http://127.0.0.1:${port}/artifacts/${renderJob.result.artifact.id}`, { headers: { authorization: `Bearer ${token}` } });
    const renderedBytes = Buffer.from(await rendered.arrayBuffer());
    expect(pngSize(renderedBytes)).toEqual({ width: 420, height: 320 });
    const pixel = await page.evaluate(async encoded => {
      const image = new Image(); image.src = `data:image/png;base64,${encoded}`; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
      return [...context.getImageData(210, 160, 1, 1).data].slice(0, 3);
    }, renderedBytes.toString('base64'));
    expect(pixel).toEqual([255, 0, 0]);

    const recordingSource = await page.evaluate(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240;
      const context = canvas.getContext('2d')!;
      const stream = canvas.captureStream(15), chunks: Blob[] = [];
      const audio = new AudioContext(), destination = audio.createMediaStreamDestination();
      const oscillator = audio.createOscillator(), gain = audio.createGain();
      oscillator.connect(gain).connect(destination);
      gain.gain.value = .2;
      await audio.resume();
      oscillator.start();
      gain.gain.setValueAtTime(0, audio.currentTime + .25);
      gain.gain.setValueAtTime(.2, audio.currentTime + .95);
      stream.addTrack(destination.stream.getAudioTracks()[0]);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8,opus' });
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      const stopped = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
      recorder.start();
      const started = performance.now();
      const draw = () => { context.fillStyle = '#246bfd';context.fillRect(0, 0, 320, 240);if (performance.now() - started < 1200) requestAnimationFrame(draw); };
      draw();
      await new Promise(resolve => setTimeout(resolve, 1200));
      recorder.stop();await stopped;stream.getTracks().forEach(track => track.stop());
      await audio.close();
      const blob = new Blob(chunks, { type: 'video/webm' });
      return await new Promise<string>(resolve => { const reader = new FileReader();reader.onload = () => resolve(String(reader.result));reader.readAsDataURL(blob); });
    });
    const imported = value(await rpc(port, 'tools/call', { name: 'easyshot.recording.source.import', arguments: { dataUrl: recordingSource, name: 'source.webm' } }));
    const sourceJob = await waitForJob(port, imported.jobId);
    const clip = sourceJob.result.recording;
    expect(clip.id).toBeTruthy();
    const recordings = value(await rpc(port, 'tools/call', { name: 'easyshot.recording.list', arguments: {} }));
    expect(recordings.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: clip.id, editable: true })]));
    const recording = value(await rpc(port, 'tools/call', { name: 'easyshot.recording.get', arguments: { id: clip.id } }));
    expect(recording.durationMs).toBeGreaterThanOrEqual(900);
    const analysis = value(await rpc(port, 'tools/call', { name: 'easyshot.recording.analyze',
      arguments: { id: clip.id, revision: recording.revision, minimumMs: 400 } }));
    const { silence, activity } = (await waitForJob(port, analysis.jobId)).result;
    expect(silence).toHaveLength(1);
    expect(activity.length).toBeGreaterThan(0);
    const preview = value(await rpc(port, 'tools/call', { name: 'easyshot.recording.plan', arguments: {
      id: clip.id, revision: recording.revision, operations: [
        { type: 'ranges.remove', ranges: [{ start: 300, end: 500 }] },
        { type: 'caption.add', id: 'demo', text: 'Demo', start: 0, end: 300 },
      ],
    } }));
    expect(preview.summary.after.durationMs).toBe(preview.summary.before.durationMs - 200);
    expect(preview.summary.after.captions).toBe(1);
    const recordingEdit = value(await rpc(port, 'tools/call', { name: 'easyshot.recording.edit', arguments: { id: clip.id, revision: recording.revision, operations: [{ type: 'segment.split', index: 0, at: 500 }] } }));
    expect(recordingEdit.revision).toBe(recording.revision + 1);
    expect(recordingEdit.timeline.segments.length).toBe(2);
    const recordingExport = value(await rpc(port, 'tools/call', { name: 'easyshot.recording.export', arguments: { projectId: clip.id, revision: recordingEdit.revision, timeline: recordingEdit.timeline, format: 'mp4', name: 'recording.mp4' } }));
    const recordingJob = await waitForJob(port, recordingExport.jobId);
    const mp4 = await fetch(`http://127.0.0.1:${port}/artifacts/${recordingJob.result.artifact.id}`, { headers: { authorization: `Bearer ${token}` } });
    const mp4Bytes = Buffer.from(await mp4.arrayBuffer());
    expect(mp4Bytes.subarray(4, 8).toString('ascii')).toBe('ftyp');
    expect(mp4Bytes.length).toBeGreaterThan(1000);
    const restored = value(await rpc(port, 'tools/call', { name: 'easyshot.recording.undo', arguments: { id: clip.id, revision: recordingEdit.revision } }));
    expect(restored.revision).toBe(recordingEdit.revision + 1);
    expect(restored.timeline.segments).toHaveLength(1);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('MCP transcribes speech, cuts a quote and commits the reviewed draft',async()=>{
  test.skip(!process.env.EASYSHOT_SPEECH_FIXTURE,'Requires local Whisper and a clip saying this is a simple test');
  test.setTimeout(150000);
  const root=await mkdtemp(join(tmpdir(),'easyshot-mcp-speech-')),port=await freePort();
  const app=await electron.launch({args:[process.env.EASYSHOT_TEST_APP ?? '.'],env:{...process.env,EASYSHOT_DATA_DIR:root,EASYSHOT_API_TOKEN:token,EASYSHOT_API_PORT:String(port)}});
  try {
    const page=await app.firstWindow();
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},process.env.EASYSHOT_SPEECH_FIXTURE!);
    const id=await page.evaluate(async()=>{
      const result=await window.easyshot.importRecordingProject();
      if(!result.ok || !result.value) throw Error('Import failed');
      return result.value.id;
    });
    const call=async(name:string,args:object)=>value(await rpc(port,'tools/call',{name:'easyshot.recording.'+name,arguments:{id,...args}}));
    const {revision}=await call('get',{});
    const {jobId}=await call('transcribe',{revision,removeQuotes:['this is a simple test'],smartCamera:true});
    const {result}=await waitForJob(port,jobId);
    expect(result.summary.after.durationMs).toBeLessThan(result.summary.before.durationMs);
    expect(result.summary.after.zooms).toBeGreaterThan(0);
    expect(result.summary.after.captions).toBeGreaterThan(0);
    expect((await call('get',{})).revision).toBe(revision);
    const saved=await call('edit',{revision,operations:result.operations});
    expect(saved.timeline).toEqual(result.timeline);
    const restored=await call('undo',{revision:saved.revision});
    expect(restored.timeline.composition.zooms).toHaveLength(0);
    expect(restored.timeline.segments).toHaveLength(1);
    expect(restored.timeline.texts).toBeUndefined();
  }finally{await app.close();await rm(root,{recursive:true,force:true});}
});
