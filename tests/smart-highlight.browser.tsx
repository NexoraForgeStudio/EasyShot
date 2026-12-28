import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { HighlightHeightControls } from '../src/components/HighlightHeightControls';
import { renderDocument } from '../src/render';
import { highlightRecognitionDocument } from '../src/shared/smart-highlight';
import type { Annotation, EditorDocument, OcrProgress, OcrResult, Result } from '../src/shared/model';

const host = document.createElement('div');
document.body.replaceChildren(host);
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
const root = createRoot(host), results: string[] = [];
function check(value: unknown, message: string) { if (!value) throw new Error(message); }
const settle = () => act(async () => { await Promise.resolve(); });
function click(name: string) {
  const button = [...host.querySelectorAll('button')].find(button => button.textContent === name);
  if (!button) throw new Error(`Missing button ${name}`);
  act(() => button.click());
}
const mark: Annotation = { id: 'h', type: 'highlight', x: 80, y: 100, width: 160, height: 10, color: '#ffe066', opacity: 0.35, stroke: 4 };
const original: EditorDocument = { source: '', width: 400, height: 300, crop: { x: 20, y: 30, width: 350, height: 240 },
  annotations: [mark, { ...mark, id: 'mask', type: 'redact', x: 180, y: 90, width: 40, height: 30, opacity: undefined }],
  frame: { background: 'solid', color: '#ffffff', colorEnd: '#ffffff', padding: 24, radius: 12, shadow: 'soft' } };
const source = document.createElement('canvas');
source.width = 400; source.height = 300;
source.getContext('2d')!.fillStyle = '#ffffff'; source.getContext('2d')!.fillRect(0, 0, 400, 300);
original.source = source.toDataURL();
let resolve: (result: Result<OcrResult>) => void;
let listener: (progress: OcrProgress) => void = () => {};
let calls = 0, cancels = 0, busy = false, applied: Annotation | undefined, failSample = false, failCancel = false;
Object.defineProperty(window, 'easyshot', { configurable: true, value: {
  recognizeText: (_png: string, languages: unknown, layout: unknown) => {
    check(languages === undefined && layout === true, 'Uses configured languages and explicitly requests layout');
    calls++;
    return new Promise<Result<OcrResult>>(done => { resolve = done; });
  },
  cancelOcr: async () => { cancels++; return failCancel ? { ok: false, error: '取消测试失败' } : { ok: true, value: undefined }; },
  onOcrProgress: (next: typeof listener) => { listener = next; return () => { listener = () => {}; }; },
} });
let current = original;
function mount(document = original) {
  current = document;
  act(() => root.render(<HighlightHeightControls document={document} annotationId="h" disabled={false}
    onBusy={value => { busy = value; }}
    sample={sample => {
      if (failSample) throw new Error('采样测试失败');
      const output = window.document.createElement('canvas');
      renderDocument(output, source, sample);
      return output.toDataURL();
    }}
    apply={(expected, annotation) => {
      check(expected === current, 'Only the same document may be changed'); applied = annotation;
    }} />));
}
const success: Result<OcrResult> = { ok: true, value: { text: 'TEXT', confidence: 95,
  lines: [{ x: 10, y: 22, width: 200, height: 24, confidence: 95, angle: 0 }] } };

async function run() {
  const sample = highlightRecognitionDocument(original, 'h'), output = document.createElement('canvas');
  renderDocument(output, source, sample);
  check(output.width === 224 && output.height === 74, 'Frame excluded; source-pixel dimensions retained');
  const context = output.getContext('2d')!;
  check([...context.getImageData(140, 30, 1, 1).data].join(',') === '23,23,23,255', 'Opaque mask remains in recognition image');
  check([...context.getImageData(40, 35, 1, 1).data].join(',') === '255,255,255,255', 'Target highlight alone is hidden');
  results.push('actual recognition renderer retains masks and removes target/frame');
  mount();
  check(calls === 0, 'Matching never starts automatically');
  click('匹配文字高度'); await settle();
  check(busy && calls === 1, 'Matching is explicit and locks edits');
  act(() => listener({ status: 'recognizing text', progress: 0.5 })); await settle();
  check(host.textContent?.includes('50%'), 'Progress is announced');
  await act(async () => resolve(success));
  check(applied?.x === 80 && applied.width === 160 && applied.y === 88 && applied.height === 28 && !busy, 'Exact height fit preserves horizontal range');
  results.push('explicit matching, progress and exact fit');

  const rendered = document.createElement('canvas'), expected = document.createElement('canvas');
  renderDocument(rendered, source, { ...original, frame: undefined, annotations: [applied!, original.annotations[1]] });
  expected.width = 350; expected.height = 240;
  const reference = expected.getContext('2d', { willReadFrequently: true })!;
  reference.fillStyle = '#ffffff'; reference.fillRect(0, 0, 350, 240);
  reference.fillStyle = '#fff4c9'; reference.fillRect(60, 58, 160, 28);
  reference.fillStyle = '#171717'; reference.fillRect(160, 60, 41, 31);
  const actualPixels = rendered.getContext('2d')!.getImageData(0, 0, 350, 240).data;
  const expectedPixels = reference.getImageData(0, 0, 350, 240).data;
  const mismatch = actualPixels.findIndex((value, index) => value !== expectedPixels[index]);
  check(mismatch === -1, `All 84,000 output pixels match; first difference at byte ${mismatch}: ${actualPixels[mismatch]} vs ${expectedPixels[mismatch]}`);
  check(rendered.toDataURL() === expected.toDataURL(), 'Actual encoded PNG matches reference');
  results.push('fitted geometry renders exact 84000 content pixels and PNG with privacy last');

  applied = undefined;
  click('匹配文字高度'); await settle();
  await act(async () => resolve({ ok: false, error: '离线模型缺失' }));
  check(!applied && !busy && host.textContent?.includes('离线模型缺失'), 'Recognition failures preserve original with error');
  click('匹配文字高度'); await settle();
  await act(async () => resolve({ ok: true, value: { text: '', confidence: 0, lines: [] } }));
  check(!applied && host.textContent?.includes('没有识别到'), 'No text never creates a fallback edit');
  results.push('engine failure and empty layout preserve original');

  click('匹配文字高度'); await settle();
  click('取消高度匹配'); await settle();
  await act(async () => resolve(success));
  check(!applied && !busy && cancels === 1 && host.textContent?.includes('已取消'), 'Cancellation ignores late success');
  results.push('cancelled request cannot apply late result');

  failCancel = true;
  click('匹配文字高度'); await settle();
  click('取消高度匹配'); await settle();
  check(host.textContent?.includes('取消测试失败'), 'Cancel failure is surfaced');
  await act(async () => resolve(success));
  check(!applied && !busy, 'Even failed cancellation does not apply unwanted result');
  failCancel = false;
  results.push('cancel failure remains explicit and cannot commit');

  click('匹配文字高度'); await settle();
  mount({ ...original, annotations: [{ ...mark, x: 90 }, original.annotations[1]] });
  await act(async () => resolve(success));
  check(!applied && !busy && cancels === 3, 'Document changes cancel stale requests');
  results.push('document replacement invalidates pending request');

  failSample = true;
  click('匹配文字高度'); await settle();
  check(!busy && host.textContent?.includes('采样测试失败'), 'Render failure restores controls without OCR');
  failSample = false;
  results.push('sample rendering failure is recoverable');

  mount({ ...original, annotations: [{ ...mark, rotation: 10 }] });
  const previousCalls = calls;
  click('匹配文字高度'); await settle();
  check(calls === previousCalls && !busy && host.textContent?.includes('旋转'), 'Unsupported geometry never invokes OCR');
  results.push('unsupported rotation is explicit with manual editing retained');
  act(() => root.unmount());
  document.body.textContent = JSON.stringify({ passed: results.length, results });
}
run().catch(error => { document.body.textContent = JSON.stringify({ error: String(error), results }); });
