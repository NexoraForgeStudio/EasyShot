import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { nativeHelperPath } from '../electron/native-platform.ts';
import { OcrService } from '../electron/ocr.ts';
import { ocrLanguages } from '../src/shared/recognition.ts';
import type { OcrLanguage } from '../src/shared/model.ts';

const binary = process.platform === 'win32' ? nativeHelperPath(resolve('vendor'), false, 'ocr') : '';
async function capabilities(): Promise<{ engine: string; languages: OcrLanguage[]; maxImageDimension: number }> {
  return JSON.parse((await promisify(execFile)(binary, ['--capabilities'], { timeout: 10000, windowsHide: true })).stdout);
}

test('Windows OCR capabilities enumerate only installed supported languages without image or desktop reads', { skip: process.platform !== 'win32' }, async () => {
  const value = await capabilities();
  assert.equal(value.engine, 'windows-media-ocr');
  assert.ok(Number.isSafeInteger(value.maxImageDimension) && value.maxImageDimension > 0);
  assert.ok(Array.isArray(value.languages));
  assert.equal(new Set(value.languages).size, value.languages.length);
  assert.ok(value.languages.every(id => ocrLanguages.some(language => language.id === id)));
});

test('Windows native OCR recognizes a generated fixture and returns bounded actual line geometry', { skip: process.platform !== 'win32' }, async context => {
  const info = await capabilities();
  if (!info.languages.includes('eng')) { context.skip('English system OCR language not installed'); return; }
  const service = new OcrService(), image = await readFile(new URL('./fixtures/smart-highlight.png', import.meta.url));
  const progress: string[] = [];
  const layout = await service.recognize(image, binary, value => progress.push(value.status), ['eng'], true);
  assert.match(layout.text, /HIGHLIGHT TEXT 2026/);
  assert.ok(layout.lines?.length);
  for (const line of layout.lines) {
    assert.ok(line.x >= 0 && line.y >= 0 && line.width > 0 && line.height > 0);
    assert.ok(line.x + line.width <= 600 && line.y + line.height <= 140);
  }
  const ordinary = await service.recognize(image, binary, () => {}, ['eng']);
  assert.match(ordinary.text, /HIGHLIGHT TEXT 2026/); assert.equal('lines' in ordinary, false);
  assert.ok(progress.includes('loading'));
});

test('Windows OCR rejects uninstalled selected languages instead of silently using the user profile', { skip: process.platform !== 'win32' }, async context => {
  const info = await capabilities();
  const unavailable = ocrLanguages.find(language => !info.languages.includes(language.id));
  if (!unavailable) { context.skip('All supported system OCR languages are installed'); return; }
  const image = await readFile(new URL('./fixtures/smart-highlight.png', import.meta.url));
  await assert.rejects(new OcrService().recognize(image, binary, () => {}, [unavailable.id]), /所选.*未安装/);
});

test('Windows OCR reports corrupt image and native argument failures explicitly', { skip: process.platform !== 'win32' }, async context => {
  const info = await capabilities(), language = info.languages[0];
  if (!language) { context.skip('No supported system OCR languages installed'); return; }
  await assert.rejects(new OcrService().recognize(Buffer.from('not PNG'), binary, () => {}, [language]), /无法解析图片/);
  await assert.rejects(promisify(execFile)(binary, ['../eng'], { timeout: 10000, windowsHide: true }),
    (error: any) => /不重复的有效识别语言/.test(JSON.parse(error.stdout).message));
});
