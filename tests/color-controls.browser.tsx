import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ColorControl, ColorPaletteProvider } from '../src/components/ColorControl';
import { FrameControls } from '../src/components/FrameControls';
import { AnnotationControls } from '../src/components/AnnotationControls';
import { ImageExportControls } from '../src/components/ImageExportControls';
import { defaultFrame } from '../src/shared/frame';
import type { Annotation, FrameStyle, ImageExportOptions } from '../src/shared/model';

const host = document.createElement('div');
document.body.replaceChildren(host);
const root = createRoot(host);
let colors: string[] = [], failSave = false, failLoad = true, loads = 0;
Object.defineProperty(window, 'easyshot', { configurable: true, value: {
  colorPalette: async () => { loads++; return failLoad ? { ok: false, error: '读取测试失败' } : { ok: true, value: [...colors] }; },
  saveFavoriteColor: async (color: string) => {
    if (failSave) return { ok: false, error: '保存测试失败' };
    if (!colors.includes(color)) colors.push(color);
    return { ok: true, value: [...colors] };
  },
  deleteFavoriteColor: async (color: string) => {
    colors = colors.filter(c => c !== color);
    return { ok: true, value: [...colors] };
  },
  framePresets: async () => ({ ok: true, value: [] }),
} });

let resolvePick: ((value: { sRGBHex: string }) => void) | undefined;
let rejectPick: ((reason: Error) => void) | undefined;
let signal: AbortSignal | undefined;
class Picker {
  open(options: { signal: AbortSignal }) {
    signal = options.signal;
    return new Promise<{ sRGBHex: string }>((resolve, reject) => { resolvePick = resolve; rejectPick = reject; });
  }
}
Object.defineProperty(window, 'EyeDropper', { configurable: true, value: Picker });

let changeScope: (value: string) => void, disable: (value: boolean) => void;
function Fixture() {
  const [a, setA] = useState('#123456'), [b, setB] = useState('#ffffff');
  const [scope, setScope] = useState('one'), [disabled, setDisabled] = useState(false);
  changeScope = setScope; disable = setDisabled;
  return <ColorPaletteProvider>
    <ColorControl scope={scope} label="测试颜色一" value={a} disabled={disabled} change={setA} />
    <ColorControl label="测试颜色二" value={b} disabled={disabled} change={setB} />
    <output aria-label="颜色结果">{a},{b}</output>
  </ColorPaletteProvider>;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const results: string[] = [];
function check(condition: unknown, message: string) { if (!condition) throw new Error(message); }
function button(name: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find(el => (el.getAttribute('aria-label') ?? el.textContent) === name);
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}
function result() { return host.querySelector('output')?.textContent; }

async function run() {
  flushSync(() => root.render(<Fixture />)); await settle();
  check(host.textContent?.includes('读取测试失败'), 'Load error is visible');
  failLoad = false; button('重试读取常用色板').click(); await settle();
  check(loads === 2, 'One shared load and one retry, not one load per control');
  results.push('shared load failure and retry');

  button('收藏测试颜色一').click(); await settle();
  check(host.querySelectorAll('[aria-label="使用收藏颜色 #123456"]').length === 2, 'Favorites sync across controls');
  button('使用收藏颜色 #123456').click(); await settle();
  check(result() === '#123456,#ffffff', 'Only target draft changes');
  const uses = host.querySelectorAll<HTMLButtonElement>('[aria-label="使用收藏颜色 #123456"]');
  uses[1].click(); await settle();
  check(result() === '#123456,#123456', 'Second control uses favorite');
  button('删除收藏颜色 #123456').click(); await settle();
  check(!host.querySelector('[aria-label="使用收藏颜色 #123456"]'), 'Deletion syncs across controls');
  results.push('shared save, use and delete');

  failSave = true; button('收藏测试颜色一').click(); await settle();
  check(host.textContent?.includes('保存测试失败'), 'Save failure is visible');
  check(result() === '#123456,#123456' && colors.length === 0, 'Failed save preserves colors and palette');
  failSave = false; button('收藏测试颜色一').click(); await settle();
  check(colors.length === 1, 'Failed save can be retried');
  results.push('save failure preserves state and retry succeeds');

  button('屏幕取色：测试颜色一').click(); await settle();
  rejectPick!(new DOMException('Cancelled', 'AbortError')); await settle();
  check(result() === '#123456,#123456', 'Escape cancellation preserves draft');
  check(host.textContent?.includes('已取消取色'), 'Cancellation is announced');
  button('屏幕取色：测试颜色一').click(); await settle();
  resolvePick!({ sRGBHex: '#AABBCC' }); await settle();
  check(result() === '#aabbcc,#123456' && colors.length === 1, 'Pick changes draft but does not auto-save');
  check(host.querySelectorAll('[role="status"]').length === 0, 'Inline messages do not duplicate the application status landmark');
  results.push('screen selection and cancellation');

  button('屏幕取色：测试颜色一').click(); await settle();
  flushSync(() => changeScope('two'));
  check(signal?.aborted, 'Changing target scope without unmount aborts pick');
  resolvePick!({ sRGBHex: '#ff0000' }); await settle();
  check(result() === '#aabbcc,#123456', 'Late result cannot affect new target');
  button('屏幕取色：测试颜色一').click(); await settle();
  flushSync(() => disable(true));
  check(signal?.aborted, 'Disabling aborts pick');
  resolvePick!({ sRGBHex: '#00ff00' }); await settle();
  check(result() === '#aabbcc,#123456', 'Disabled control ignores late result');
  flushSync(() => disable(false));
  results.push('target change and disabling cancel stale requests');

  button('屏幕取色：测试颜色一').click(); await settle();
  rejectPick!(new DOMException('Permission denied', 'NotAllowedError')); await settle();
  check(host.textContent?.includes('Permission denied'), 'Permission failure is visible');
  Object.defineProperty(window, 'EyeDropper', { configurable: true, value: undefined });
  button('屏幕取色：测试颜色一').click(); await settle();
  check(host.textContent?.includes('不支持'), 'Unsupported environments are explicit');
  check(result() === '#aabbcc,#123456', 'Failures preserve color');
  results.push('permission and unsupported errors');

  let appliedFrame: FrameStyle | undefined;
  flushSync(() => root.render(<ColorPaletteProvider><FrameControls value={{ ...defaultFrame, background: 'solid' }} crop={{ x: 0, y: 0, width: 400, height: 300 }} disabled={false} apply={frame => { appliedFrame = frame; }} /></ColorPaletteProvider>));
  await settle();
  button('使用收藏颜色 #123456').click(); await settle();
  check(appliedFrame?.color === '#123456', 'Frame color commits picked favorite immediately');
  results.push('background commits on selection');

  const annotation: Annotation = { id: 'one', type: 'rectangle', x: 1, y: 1, width: 20, height: 20, color: '#ffffff', stroke: 3 };
  let appliedColor = '';
  flushSync(() => root.render(<ColorPaletteProvider><AnnotationControls annotation={annotation} bounds={annotation} disabled={false} order={{ index: 0, count: 1 }}
    apply={properties => { appliedColor = properties.color ?? ''; }} resize={() => {}} rotate={() => {}} reorder={() => {}} move={() => {}} remove={() => {}} /></ColorPaletteProvider>));
  await settle();
  button('使用收藏颜色 #123456').click(); await settle();
  check(appliedColor === '#123456', 'Annotation color commits picked favorite immediately');
  results.push('annotation commits on selection');

  Object.defineProperty(window, 'EyeDropper', { configurable: true, value: Picker });
  let changeExport: (value: ImageExportOptions) => void;
  let exportValue: ImageExportOptions = { format: 'jpeg', width: 400, height: 300 };
  function ExportFixture() {
    const [value, setValue] = useState(exportValue);
    exportValue = value; changeExport = setValue;
    return <ColorPaletteProvider><ImageExportControls value={value} natural={{ width: 400, height: 300 }} disabled={false} attempt={0} change={setValue} /></ColorPaletteProvider>;
  }
  flushSync(() => root.render(<ExportFixture />)); await settle();
  button('屏幕取色：JPEG 透明底色').click(); await settle();
  flushSync(() => changeExport({ ...exportValue, width: 200, height: 150 }));
  check(signal?.aborted, 'Changing export settings cancels stale picker');
  resolvePick!({ sRGBHex: '#ff0000' }); await settle();
  check(exportValue.width === 200 && exportValue.matte === undefined, 'Late pick cannot overwrite newer export settings');
  results.push('export settings protect against stale callback overwrite');
  flushSync(() => root.unmount());
  document.body.textContent = JSON.stringify({ passed: results.length, results });
}
run().catch(error => { document.body.textContent = JSON.stringify({ error: String(error), results }); });
