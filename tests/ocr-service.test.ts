import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OcrService } from '../electron/ocr.ts';

const png = Buffer.from('synthetic image bytes for protocol-only fixtures');
async function fixture(body: string, timeout = 3000) {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-ocr-protocol-')), binary = join(root, 'helper.mjs');
  await writeFile(binary, `process.stdin.resume(); process.stdin.once('end', () => { ${body} });`);
  return { root, service: new OcrService([binary], timeout) };
}
const success = `process.stdout.write(JSON.stringify({type:'result',text:'LOCAL OCR 2026',confidence:90})+'\\n');`;

test('OCR preserves split UTF-8 text and real line geometry, then waits for successful process exit', async () => {
  const { root, service } = await fixture(`
    if (process.argv.slice(2).join(',') !== 'eng,layout') process.exit(8);
    const output = Buffer.from(JSON.stringify({type:'result',text:'本地识别 2026',confidence:90,
      lines:[{x:20,y:30,width:400,height:40,confidence:90,angle:0}]})+'\\n');
    const index = output.indexOf(Buffer.from('本')) + 1;
    process.stdout.write(output.subarray(0,index));
    setTimeout(() => process.stdout.write(output.subarray(index)), 10);
    setTimeout(() => process.exit(0), 150);
  `);
  let returned = false;
  try {
    const pending = service.recognize(png, process.execPath, () => {}, ['eng'], true).then(result => { returned = true; return result; });
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(returned, false);
    await assert.rejects(service.recognize(png, process.execPath, () => {}, ['eng']), /已有/);
    const result = await pending;
    assert.equal(result.text, '本地识别 2026'); assert.equal(result.lines?.[0].height, 40);
  } finally { service.cancel(); await rm(root, { recursive: true, force: true }); }
});

test('OCR rejects invalid results, missing requested layout and duplicate terminal output', async () => {
  const bad = [
    { text: 42, confidence: 90 }, { text: '', confidence: -1 }, { text: '', confidence: 101 },
    { text: '', confidence: null }, { text: '', confidence: 90 },
    { text: '', confidence: 90, lines: [{ x: -1, y: 0, width: 20, height: 20, confidence: 90, angle: 0 }] },
    { text: '', confidence: 90, lines: Array(10001).fill({}) },
  ];
  for (const data of bad) {
    const { root, service } = await fixture(`console.log(${JSON.stringify(JSON.stringify({ type: 'result', ...data }))});`);
    try { await assert.rejects(service.recognize(png, process.execPath, () => {}, ['eng'], true), /无效/); }
    finally { service.cancel(); await rm(root, { recursive: true, force: true }); }
  }
  const { root, service } = await fixture(success + success);
  try { await assert.rejects(service.recognize(png, process.execPath, () => {}, ['eng']), /重复|顺序/); }
  finally { service.cancel(); await rm(root, { recursive: true, force: true }); }
});

test('OCR does not publish valid-looking text if the helper exits unsuccessfully', async () => {
  const { root, service } = await fixture(success + `process.stderr.write('本地引擎异常'); process.exit(7);`);
  try { await assert.rejects(service.recognize(png, process.execPath, () => {}, ['eng']), /7.*本地引擎异常/); }
  finally { service.cancel(); await rm(root, { recursive: true, force: true }); }
});

test('OCR cancellation waits for helper exit before permitting restart', async () => {
  const { root, service } = await fixture(`console.log('{"type":"progress","status":"loading"}'); setInterval(()=>{},100);`);
  let ready!: () => void;
  const progressed = new Promise<void>(resolve => { ready = resolve; });
  try {
    const pending = service.recognize(png, process.execPath, ready, ['eng']);
    await progressed; service.cancel(); service.cancel();
    await Promise.all([
      assert.rejects(pending, /取消/),
      assert.rejects(service.recognize(png, process.execPath, () => {}, ['eng']), /已有/),
    ]);
    await writeFile(join(root, 'helper.mjs'), `process.stdin.resume(); process.stdin.once('end', () => { ${success} });`);
    assert.equal((await service.recognize(png, process.execPath, () => {}, ['eng'])).text, 'LOCAL OCR 2026');
  } finally { service.cancel(); await rm(root, { recursive: true, force: true }); }
});

test('OCR timeout stops a nonresponsive helper and releases the job', async () => {
  const { root, service } = await fixture(`setInterval(()=>{},100);`, 700);
  try {
    await assert.rejects(service.recognize(png, process.execPath, () => {}, ['eng']), /3 分钟/);
    await writeFile(join(root, 'helper.mjs'), `process.stdin.resume(); process.stdin.once('end', () => { ${success} });`);
    assert.equal((await service.recognize(png, process.execPath, () => {}, ['eng'])).confidence, 90);
  } finally { service.cancel(); await rm(root, { recursive: true, force: true }); }
});

test('OCR bounds unterminated protocol output and terminates a malformed helper', async () => {
  const { root, service } = await fixture(`process.stdout.write(Buffer.alloc(10_000_010,97)); setInterval(()=>{},100);`);
  try { await assert.rejects(service.recognize(png, process.execPath, () => {}, ['eng']), /超出长度/); }
  finally { service.cancel(); await rm(root, { recursive: true, force: true }); }
});

test('OCR missing executables and progress callback failures release their sessions', async () => {
  const empty = new OcrService();
  await assert.rejects(empty.recognize(png, 'missing-ocr-executable', () => {}, ['eng']), /无法启动/);
  const { root, service } = await fixture(`console.log('{"type":"progress","status":"loading"}'); setInterval(()=>{},100);`);
  try {
    await assert.rejects(service.recognize(png, process.execPath, () => { throw new Error('progress failed'); }, ['eng']), /progress failed/);
  } finally { service.cancel(); await rm(root, { recursive: true, force: true }); }
});

test('OCR background warm-up runs once and never occupies the job slot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'easyshot-ocr-warm-'));
  const binary = join(root, 'helper.mjs'), starts = join(root, 'starts.txt');
  await writeFile(binary, `import { appendFileSync } from 'node:fs';
    appendFileSync(${JSON.stringify(starts)}, 'x');
    process.stdin.resume(); process.stdin.once('end', () => { ${success} });`);
  const service = new OcrService([binary]);
  try {
    service.prewarm(process.execPath, png, ['eng']);
    service.prewarm(process.execPath, png, ['eng']);
    // The warm-up is a separate process: a real request must not report "OCR is already running".
    const result = await service.recognize(png, process.execPath, () => {}, ['eng']);
    assert.equal(result.text, 'LOCAL OCR 2026');
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal((await readFile(starts, 'utf8')).length, 2);
  } finally { service.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('OCR validates input and language selection before starting any helper', async () => {
  const service = new OcrService();
  for (const image of [Buffer.alloc(0), Buffer.alloc(50 * 1024 * 1024 + 1)]) {
    await assert.rejects(service.recognize(image, 'missing-ocr-executable', () => {}, ['eng']), /50 MiB/);
  }
  await assert.rejects(service.recognize(png, 'missing-ocr-executable', () => {}, ['../eng' as any]), /不支持/);
});
