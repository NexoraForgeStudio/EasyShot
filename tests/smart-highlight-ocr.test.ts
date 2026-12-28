import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { OcrService } from '../electron/ocr.ts';
import { matchHighlightHeight } from '../src/shared/smart-highlight.ts';
import type { Annotation, OcrLanguage } from '../src/shared/model.ts';

test('real offline OCR exposes line geometry only when requested and retains ordinary text behavior', async () => {
  const service = new OcrService();
  const png = await readFile(new URL('./fixtures/smart-highlight.png', import.meta.url));
  const languages: OcrLanguage[] = ['eng'];
  const args = [
    png,
    fileURLToPath(new URL(`../vendor/input/${process.platform}-${process.arch}/${process.platform === 'win32' ? 'easyshot-ocr.exe' : 'easyshot-ocr'}`, import.meta.url)),
    () => {},
    languages,
  ] as const;
  const layout = await service.recognize(...args, true);
  assert.match(layout.text, /HIGHLIGHT TEXT 2026/);
  assert.ok(Array.isArray(layout.lines) && layout.lines.length === 1, 'Requested layout includes actual recognized line boxes');
  const [line] = layout.lines;
  assert.ok(line.confidence >= 60 && Math.abs(line.angle) <= 5);
  assert.ok(line.x >= 20 && line.x < 40 && line.y >= 40 && line.y < 65);
  assert.ok(line.height >= 30 && line.height <= 50 && line.width > 450 && line.width < 570);
  const annotation: Annotation = { id: 'h', type: 'highlight', x: 24, y: 60, width: 550, height: 5, color: '#ffe066', opacity: 0.35, stroke: 4 };
  const crop = { x: 0, y: 0, width: 600, height: 140 };
  const fitted = matchHighlightHeight({ source: '', width: 600, height: 140, crop, annotations: [annotation] }, 'h', crop, layout.lines);
  const padding = Math.max(1, Math.round(line.height * 0.1));
  // The engine reports sub-pixel line boxes, so the derived edges carry float noise; compare them at
  // a fraction of a pixel and keep every other field exact.
  const expected = { ...annotation, y: line.y - padding, height: line.height + 2 * padding };
  assert.ok(Math.abs(fitted.y - expected.y) < 1e-6 && Math.abs(fitted.height - expected.height) < 1e-6,
    `edges ${fitted.y}/${fitted.height} vs ${expected.y}/${expected.height}`);
  assert.deepEqual({ ...fitted, y: expected.y, height: expected.height }, expected);
  const ordinary = await service.recognize(...args);
  assert.match(ordinary.text, /HIGHLIGHT TEXT 2026/);
  assert.equal('lines' in ordinary, false, 'Existing OCR response shape is unchanged unless layout is requested');
});
