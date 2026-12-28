import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { AppWindow, Globe, Monitor } from '@phosphor-icons/react';
import { FeatureDialog } from './FeatureDialog';
import { SourceList } from './SourceList';
import { PermissionHelp } from './PermissionHelp';
import { loadImage } from '../render';
import { normalizeRect } from '../shared/editor';
import { compositeDesktopId } from '../shared/desktop-composite';
import { cropScrollBand, detectFixedScrollEdges, maxFixedScrollPixels, planBandRestart, planScrollFrame, runAutoScroll, runManualScroll, scrollSelection } from '../shared/scroll';
import { t } from '../shared/messages';
import type { PixelFrame, ScrollAxis, ScrollBand, ScrollPlacement } from '../shared/scroll';
import type { Capture, CaptureFrame, CaptureSource, ManualScrollStart, Point, Rect, Result, ScrollControlAction, ScrollProgress } from '../shared/model';

function unwrap<T>(result: Result<T>): T { if (!result.ok) throw new Error(result.error); return result.value; }
function canvasFor(image: HTMLImageElement, region: Rect): HTMLCanvasElement {
  const canvas = document.createElement('canvas'); canvas.width = region.width; canvas.height = region.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error(t('无法创建拼接画布'));
  context.drawImage(image, region.x, region.y, region.width, region.height, 0, 0, region.width, region.height);
  return canvas;
}
function pixels(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d');
  if (!context) throw new Error(t('无法读取拼接像素'));
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

const categories = [
  { id: 'window', label: '窗口', icon: AppWindow },
  { id: 'screen', label: '屏幕', icon: Monitor },
  { id: 'web', label: '网页地址', icon: Globe },
] as const;

export function ScrollPanel({ close, captured }: { close: () => void; captured: (capture: Capture) => Promise<void> }) {
  const [mode, setMode] = useState<typeof categories[number]['id']>('window');
  const [method, setMethod] = useState<'continuous' | 'automatic' | 'frames'>('continuous');
  const [axis, setAxis] = useState<ScrollAxis>('vertical');
  const [url, setUrl] = useState('');
  const [source, setSource] = useState<CaptureSource>();
  const [first, setFirst] = useState<CaptureFrame>();
  const [region, setRegion] = useState<Rect>({ x: 0, y: 0, width: 1, height: 1 });
  const [fixedCandidate, setFixedCandidate] = useState<Rect>();
  const [started, setStarted] = useState(false);
  const [summary, setSummary] = useState({ frames: 0, height: 0, width: 0 });
  const [busy, setBusy] = useState(false);
  const [direct, setDirect] = useState<'picking' | 'ready' | 'cancelled' | 'unavailable'>('picking');
  const [fallback, setFallback] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [delay, setDelay] = useState(3);
  const [countdown, setCountdown] = useState(0);
  const [collecting, setCollecting] = useState(false);
  const [preview, setPreview] = useState('');
  const [band, setBand] = useState<ScrollBand>();
  const auto = useRef<{ controller: AbortController; action?: ScrollControlAction } | null>(null);
  const progress = useRef<ScrollProgress | undefined>(undefined);
  const frameCount = useRef(0);
  const stitch = useRef<ScrollPlacement['state'] | undefined>(undefined);
  // Each frame contributes only the strip it actually added. A stitch therefore never recomposes the
  // whole growing image per frame, which used to cost O(total height) pixel copies and allocate a huge canvas
  // on every capture; memory stays proportional to the final picture and the full image is composed
  // once when the user finishes.
  const strips = useRef<{ canvas: HTMLCanvasElement; x: number; y: number }[]>([]);
  const size = useRef<{ width: number; height: number } | undefined>(undefined);
  const previewCanvas = useRef<HTMLCanvasElement | null>(null);
  const previewAt = useRef(0);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const drag = useRef<Point | null>(null);
  // The strip every collector narrowed to, and the untouched first frame frames-mode restarts from.
  const bandRef = useRef<ScrollBand | undefined>(undefined);
  const seed = useRef<PixelFrame | undefined>(undefined);

  useEffect(() => {
    const remove = window.easyshot.onAutoScrollControl(action => {
      if (auto.current && !auto.current.controller.signal.aborted) { auto.current.action = action; auto.current.controller.abort(); }
    });
    return () => {
      remove();
      if (previewTimer.current) { clearTimeout(previewTimer.current); previewTimer.current = undefined; }
      if (auto.current) {
        auto.current.controller.abort();
        void window.easyshot.stopAutoScroll().then(result => { if (!result.ok) console.error('[EasyShot:auto-stop]', result.error); }).catch(error => console.error('[EasyShot:auto-stop]', error));
      }
    };
  }, []);

  useEffect(() => {
    if (!started && !busy) return;
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [started, busy]);

  useEffect(() => { void startDirect(); }, []);

  async function run(action: () => Promise<void>) {
    setBusy(true); setError(''); setMessage('');
    try { await action(); } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); setCountdown(0); }
  }
  async function startDirect() {
    setDirect('picking'); setFallback(false); setBusy(true); setError(''); setMessage('');
    try {
      const target = unwrap(await window.easyshot.startScrollTarget());
      if (!target) { setDirect('cancelled'); setMessage(t('已取消窗口选择。可以重新选择窗口，或在“更多来源”中手动拼接。')); return; }
      setDirect('ready');
      setSource(target.source); setFirst(target.frame); setRegion(target.region); setAxis('vertical'); setMethod('continuous');
      await startContinuous('manual', { source: target.source, first: target.frame, region: target.region, manual: target });
    } catch (error) {
      setDirect('unavailable');
      setError(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }
  async function web() {
    await run(async () => { await captured(unwrap(await window.easyshot.captureWeb(url))); });
  }
  async function initialFrame() {
    if (!source) return;
    await run(async () => {
      const frame = unwrap(await window.easyshot.captureFrame(source.id, true));
      setFixedCandidate(undefined);
      setFirst(frame); setRegion({ x: 0, y: 0, width: frame.width, height: frame.height });
    });
  }
  function changeRegion(value: Rect) { setRegion(value); setFixedCandidate(undefined); setMessage(''); }
  function applyBand(value: ScrollBand | undefined) { bandRef.current = value; setBand(value); }
  // Narrowing to the moving band restarts the stitch, so everything already drawn has to go.
  function restart() {
    if (previewTimer.current) { clearTimeout(previewTimer.current); previewTimer.current = undefined; }
    strips.current = []; stitch.current = undefined; frameCount.current = 0; size.current = undefined;
    previewAt.current = 0; progress.current = undefined; setPreview(''); setSummary({ frames: 0, width: 0, height: 0 });
  }
  function stripFor(frame: PixelFrame, source: Rect): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = source.width; canvas.height = source.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error(t('无法创建拼接画布'));
    if (source.x === 0 && source.y === 0 && source.width === frame.width && source.height === frame.height) {
      context.putImageData(new ImageData(new Uint8ClampedArray(frame.data), frame.width, frame.height), 0, 0);
      return canvas;
    }
    // Copy only the rows/columns this frame contributes; the rest of the frame overlaps the stitch.
    const data = new Uint8ClampedArray(source.width * source.height * 4);
    for (let row = 0; row < source.height; row++) {
      const from = ((source.y + row) * frame.width + source.x) * 4;
      data.set(frame.data.subarray(from, from + source.width * 4), row * source.width * 4);
    }
    context.putImageData(new ImageData(data, source.width, source.height), 0, 0);
    return canvas;
  }
  function renderPreview(): string {
    const dimensions = size.current;
    if (!dimensions) return '';
    const scale = Math.min(1, 220 / dimensions.width, 280 / dimensions.height);
    const canvas = previewCanvas.current ?? (previewCanvas.current = document.createElement('canvas'));
    canvas.width = Math.max(1, Math.round(dimensions.width * scale));
    canvas.height = Math.max(1, Math.round(dimensions.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error(t('无法创建长图预览'));
    context.clearRect(0, 0, canvas.width, canvas.height);
    for (const strip of strips.current) {
      // Strips tile the picture, so rounding every edge the same way keeps the scaled preview free of
      // one-pixel seams between neighbours.
      const left = Math.round(strip.x * scale), top = Math.round(strip.y * scale);
      const right = Math.round((strip.x + strip.canvas.width) * scale), bottom = Math.round((strip.y + strip.canvas.height) * scale);
      context.drawImage(strip.canvas, left, top, right - left, bottom - top);
    }
    return canvas.toDataURL('image/png');
  }
  function composeStitch(): HTMLCanvasElement | undefined {
    const dimensions = size.current;
    if (!dimensions) return undefined;
    const output = document.createElement('canvas');
    output.width = dimensions.width; output.height = dimensions.height;
    const context = output.getContext('2d');
    if (!context) throw new Error(t('无法创建拼接画布'));
    for (const strip of strips.current) context.drawImage(strip.canvas, strip.x, strip.y);
    return output;
  }
  async function detectFixedEdges() {
    if (!source || !first) return;
    setFixedCandidate(undefined);
    await run(async () => {
      scrollSelection(region, first);
      if (region.width * region.height > maxFixedScrollPixels) throw new Error(t('固定边缘检测最多支持 1600 万像素，请缩小框选区域'));
      setMessage(t('请在目标窗口沿{direction}方向滚动一小段，保留重叠；3 秒后采样，不发送滚轮事件。', { direction: t(axis === 'vertical' ? '上下' : '左右') }));
      for (let seconds = 3; seconds > 0; seconds--) { setCountdown(seconds); await new Promise(resolve => setTimeout(resolve, 1000)); }
      const next = unwrap(await window.easyshot.captureFrame(source.id, true));
      if (next.displayConfiguration !== first.displayConfiguration) throw new Error(t('显示器配置已变化，请重新选择来源'));
      if (next.width !== first.width || next.height !== first.height) throw new Error(t('窗口尺寸发生变化，请重新选择来源'));
      const previousPixels = pixels(canvasFor(await loadImage(first.dataUrl), region));
      const nextPixels = pixels(canvasFor(await loadImage(next.dataUrl), region));
      const { region: candidate } = detectFixedScrollEdges(previousPixels, nextPixels, axis);
      if (candidate.x === 0 && candidate.y === 0 && candidate.width === region.width && candidate.height === region.height) {
        setMessage(t('未发现可确认的固定外缘，原选区未改变；仍可手动框选或继续拼接。'));
        return;
      }
      setFixedCandidate({ ...candidate, x: region.x + candidate.x, y: region.y + candidate.y });
      setMessage(t('已检测到固定边缘候选，选区尚未改变。请检查预览后确认排除，或保留原区域。静止空白也可能被列为候选，不保证识别所有固定内容。'));
    });
  }
  async function begin() {
    if (!first) return;
    await run(async () => {
      scrollSelection(region, first);
      const canvas = canvasFor(await loadImage(first.dataUrl), region);
      const initial = pixels(canvas);
      restart(); applyBand(undefined);
      seed.current = initial;
      await appendFrame(initial, axis === 'vertical' ? initial.height : initial.width); setStarted(true);
    });
  }
  // A fast scroll captures several frames per second, and rebuilding the thumbnail and crossing IPC for
  // every one of them queued work faster than the panel could show it. Pushes are therefore throttled to
  // one per 200 ms - but a throttled push is deferred, never discarded: a user who stops scrolling right
  // after a captured frame must not be left looking at an image shorter than what Finish and edit saves.
  function publishPreview() {
    const dimensions = size.current;
    // A deferred push may land after the session ended - that is exactly when it is needed, since the
    // last accepted frame is the picture the user is about to finish. Cancellation goes through
    // `restart`, which clears the timer instead.
    if (!dimensions) return;
    previewAt.current = Date.now();
    const dataUrl = renderPreview();
    setPreview(dataUrl);
    progress.current = { dataUrl, width: dimensions.width, height: dimensions.height, frames: frameCount.current, axis };
    // This runs from a timer, after the capture step that scheduled it has returned, so the IPC result
    // has no one to throw into; a rejected preview only has to reach the panel's error line.
    void window.easyshot.updateAutoScroll(progress.current)
      .then(result => { if (!result.ok) setError(result.error); })
      .catch(error => setError(String(error)));
  }
  async function appendFrame(frame: PixelFrame, offset: number, seam?: number, placement = planScrollFrame(stitch.current, frame, axis, { offset, seam, error: 0 })) {
    auto.current?.controller.signal.throwIfAborted();
    // One line per capture step in the main log: an offset of 0 and an accepted travel read very
    // differently when the capture path is suspected rather than the matcher.
    void window.easyshot.scrollTrace({ offset, added: placement.added, width: frame.width, height: frame.height }).catch(() => {});
    if (!placement.added) { stitch.current = placement.state; return; }
    // The reported source rect starts at the seam, which lies inside the overlap, so it also covers
    // rows that are already stitched. Draw exactly the band beyond the previous edge instead: the
    // frame's top sits at `position - start`, and everything past the old length is genuinely new.
    const vertical = axis === 'vertical';
    const frameOffset = vertical ? placement.destination.y - placement.source.y : placement.destination.x - placement.source.x;
    const grewBefore = vertical ? placement.previous.y > 0 : placement.previous.x > 0;
    const newStart = grewBefore ? 0 : (vertical ? placement.height : placement.width) - placement.added;
    const source = vertical
      ? { x: placement.source.x, y: newStart - frameOffset, width: placement.source.width, height: placement.added }
      : { x: newStart - frameOffset, y: placement.source.y, width: placement.added, height: placement.source.height };
    const strip = stripFor(frame, source);
    auto.current?.controller.signal.throwIfAborted();
    // Growing upward or to the left moves every already stitched strip inside the new canvas; the
    // placement reports that shift so the stored tiles stay aligned with the final image.
    if (placement.previous.x || placement.previous.y) {
      for (const placed of strips.current) { placed.x += placement.previous.x; placed.y += placement.previous.y; }
    }
    strips.current.push({ canvas: strip, x: vertical ? placement.destination.x : newStart, y: vertical ? newStart : placement.destination.y });
    stitch.current = placement.state;
    size.current = { width: placement.width, height: placement.height };
    frameCount.current++;
    setSummary({ frames: frameCount.current, width: placement.width, height: placement.height });
    const now = Date.now(), session = auto.current;
    if (session && now - previewAt.current < 200) {
      // A throttled frame still leaves the stitched picture shorter than the panel shows, and a page
      // that has stopped moving never sends another one, so the push is rescheduled instead of dropped.
      previewTimer.current ??= setTimeout(() => {
        previewTimer.current = undefined;
        // A push deferred past the end of the session is refused by the capture side, and that refusal
        // would surface as an error on a panel the user has already stopped; stopping flushes instead.
        if (auto.current === session) publishPreview();
      }, 200 - (now - previewAt.current));
      return;
    }
    if (previewTimer.current) { clearTimeout(previewTimer.current); previewTimer.current = undefined; }
    previewAt.current = now;
    const dataUrl = renderPreview();
    setPreview(dataUrl);
    if (auto.current) {
      auto.current.controller.signal.throwIfAborted();
      progress.current = { dataUrl, width: placement.width, height: placement.height, frames: frameCount.current, axis };
      unwrap(await window.easyshot.updateAutoScroll(progress.current));
    }
  }
  async function startContinuous(kind: 'manual' | 'automatic', override?: { source: CaptureSource; first: CaptureFrame; region: Rect; manual?: ManualScrollStart }) {
    const target = override ?? { source, first, region, manual: undefined as ManualScrollStart | undefined };
    if (!target.source || !target.first) return;
    const currentRegion = target.region;
    const label = t(kind === 'manual' ? '连续拼接#scroll' : '自动滚动#scroll');
    const session: { controller: AbortController; action?: ScrollControlAction } = { controller: new AbortController() };
    let stopped = false;
    auto.current = session;
    setBusy(true); setCollecting(true); setError(''); setMessage(t('正在准备{label}…', { label })); applyBand(undefined);
    restart();
    try {
      scrollSelection(currentRegion, target.first);
      const manual = kind === 'manual' ? target.manual ?? unwrap(await window.easyshot.startManualScroll(target.source.id, currentRegion, { width: target.first.width, height: target.first.height })) : undefined;
      // The automatic session hands back the instant its frames stop being accepted, so the loop below
      // expires at the same moment instead of a hard-coded budget that only fits one platform.
      const automatic = manual ? undefined : unwrap(await window.easyshot.startAutoScroll(target.source.id, currentRegion, { width: target.first.width, height: target.first.height }));
      session.controller.signal.throwIfAborted();
      setStarted(true); setMessage('');
      const options = {
        signal: session.controller.signal,
        capture: async () => {
          const frame = unwrap(await window.easyshot.autoScrollFrame());
          // A streamed frame arrives already cropped to the region and already decoded: going through
          // an image element here would cost more than the capture itself.
          if ('pixels' in frame) {
            if (frame.width !== currentRegion.width || frame.height !== currentRegion.height) throw new Error(t('窗口尺寸发生变化，请重新开始'));
            return { width: frame.width, height: frame.height, data: new Uint8ClampedArray(frame.pixels) };
          }
          if (frame.width !== target.first!.width || frame.height !== target.first!.height) throw new Error(t('窗口尺寸发生变化，请重新开始'));
          return pixels(canvasFor(await loadImage(frame.dataUrl), currentRegion));
        },
        append: appendFrame,
      };
      // A whole-window or whole-screen selection carries fixed chrome. Once the scrolling strip is
      // known the stitch restarts on that strip alone, so those rows cannot repeat once per frame.
      // Both live collectors get this: continuous restarts on its first confirmed match, automatic
      // works it out from the wheel step it has to send before the first frame anyway.
      const banded = {
        reset: restart,
        narrowed: (value: ScrollBand) => { applyBand(value); setMessage(''); },
      };
      const result = manual ? await runManualScroll({
        ...options, ...banded, axis,
        // The first frame of the stitch is captured, not decoded from the image the picker showed.
        // That seed is already hundreds of milliseconds old by the time it arrives here - a PNG of
        // several megapixels has to be encoded, copied and decoded first - and a user who starts
        // scrolling in that gap leaves the seed's viewport behind for good. The stream is already
        // warm at this point, so its first frame costs nothing and matches every later frame's
        // capture path exactly.
        initial: await options.capture(), deadline: manual.deadline,
        trace: info => { void window.easyshot.scrollTrace(info).catch(() => {}); },
        status: async message => {
          void window.easyshot.scrollTrace({ note: message }).catch(() => {});
          setMessage(t(message));
          if (progress.current) {
            progress.current = { ...progress.current, status: message };
            unwrap(await window.easyshot.updateAutoScroll(progress.current));
          }
        },
      }) : await runAutoScroll({ ...options, ...banded, deadline: automatic?.deadline, step: async () => { unwrap(await window.easyshot.stepAutoScroll()); } });
      setMessage(result === 'unchanged' ? t('连续 3 次滚动后画面未变化，已停止：可能已到底，或此区域不支持滚动。请检查预览后完成。') : t('已达到 200 次或时间上限，已停止并保留预览。'));
    } catch (error) {
      if (session.controller.signal.aborted) setMessage(session.action === 'cancel' ? t('已取消{label}，未保存任何截图。', { label }) : t('已停止{label}，已拼内容仍可完成并编辑。', { label }));
      else setError(error instanceof Error ? error.message : String(error));
    } finally {
      try { unwrap(await window.easyshot.stopAutoScroll()); stopped = true; }
      catch (error) { setError(error instanceof Error ? error.message : String(error)); }
      if (session.action === 'cancel') { restart(); applyBand(undefined); if (override) setFirst(undefined); }
      setStarted(strips.current.length > 0);
      if (auto.current === session) auto.current = null;
      setCollecting(false); setBusy(false);
    }
    if (session.action === 'finish') {
      // The main window stays hidden while the floating preview is up. Reveal it only once the long
      // image has opened in the editor, so the setup panel never appears between the two; the reveal
      // therefore has to be unconditional — a compose or retain that fails still has to bring the
      // window back, or the user is left with a floating preview and nothing behind it.
      try {
        if (stopped && strips.current.length) await finish();
      } finally {
        await window.easyshot.scrollReveal().catch(error => setError(String(error)));
      }
    }
  }
  function stopContinuous(action: ScrollControlAction) {
    // A frame accepted inside the throttle window has not reached the panel yet; send it before the
    // session ends, or the preview the user keeps would be missing the rows they just captured.
    if (action !== 'cancel' && previewTimer.current) { clearTimeout(previewTimer.current); previewTimer.current = undefined; publishPreview(); }
    if (auto.current && !auto.current.controller.signal.aborted) { auto.current.action = action; auto.current.controller.abort(); }
    void window.easyshot.stopAutoScroll().then(result => { if (!result.ok) setError(result.error); }).catch(error => setError(String(error)));
  }
  async function nextFrame() {
    const held = stitch.current;
    if (!source || !first || !held || !size.current) return;
    await run(async () => {
      for (let i = delay; i > 0; i--) { setCountdown(i); await new Promise(resolve => setTimeout(resolve, 1000)); }
      const frame = unwrap(await window.easyshot.captureFrame(source.id, true));
      if (frame.displayConfiguration !== first.displayConfiguration) throw new Error(t('显示器配置已变化，请重新开始拼接；已拼内容仍可完成并编辑'));
      if (frame.width !== first.width || frame.height !== first.height) throw new Error(t('窗口尺寸发生变化，请重新开始'));
      let captured: PixelFrame = pixels(canvasFor(await loadImage(frame.dataUrl), region));
      // A strip chosen by an earlier continuous run still applies: the stitch holds cropped frames.
      if (bandRef.current) captured = cropScrollBand(captured, bandRef.current, axis);
      const previousSeed = seed.current;
      let placement = planScrollFrame(held, captured, axis);
      // Frames mode has no feedback loop: the first pair of frames is the only evidence of which rows
      // actually scroll, so it applies the same narrowing as the live collectors — restarting on the
      // moving strip rather than repeating a fixed title bar or status bar once per captured frame.
      // It is only safe while nothing but that untouched first frame is stitched.
      if (!bandRef.current && previousSeed && frameCount.current === 1) {
        const restartWith = planBandRestart(previousSeed, held.frame, captured, axis, placement.match);
        if (restartWith) {
          applyBand(restartWith.band);
          captured = restartWith.next;
          restart();
          const seedPlacement = planScrollFrame(undefined, restartWith.seed, axis);
          await appendFrame(restartWith.seed, axis === 'vertical' ? restartWith.seed.height : restartWith.seed.width, undefined, seedPlacement);
          placement = planScrollFrame(seedPlacement.state, captured, axis);
        }
      }
      if (!placement.match.offset) { setMessage(t('画面未变化，本帧未重复添加。请沿所选方向滚动后再捕获。')); return; }
      await appendFrame(captured, placement.match.offset, placement.match.seam, placement);
      setMessage(placement.added ? t('已拼接新增的 {count} {unit}。', { count: placement.added, unit: t(axis === 'vertical' ? '行像素' : '列像素') }) : t('已回到捕获范围内，未重复添加；继续越过任一端可扩展长图。'));
    });
  }
  async function finish() {
    if (!size.current) return;
    await run(async () => {
      const output = composeStitch();
      if (!output) return;
      await captured(unwrap(await window.easyshot.retainImage(output.toDataURL('image/png'), t('窗口滚动长截图'), true)));
    });
  }
  function pointer(event: PointerEvent<HTMLImageElement>): Point {
    const bounds = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(first!.width, (event.clientX - bounds.left) / bounds.width * first!.width)), y: Math.max(0, Math.min(first!.height, (event.clientY - bounds.top) / bounds.height * first!.height)) };
  }
  function closePanel() {
    if (started && !window.confirm(t('放弃尚未完成的滚动拼接？'))) return;
    close();
  }
  function changeCategory(value: typeof mode) {
    setMode(value); setSource(undefined); setFirst(undefined); setFixedCandidate(undefined); setError(''); setMessage('');
    setMethod(value === 'screen' ? 'frames' : 'continuous');
  }
  function categoryKey(event: KeyboardEvent<HTMLButtonElement>) {
    const current = categories.findIndex(category => category.id === mode);
    const index = event.key === 'ArrowRight' ? (current + 1) % categories.length
      : event.key === 'ArrowLeft' ? (current + categories.length - 1) % categories.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? categories.length - 1 : undefined;
    if (index === undefined) return;
    event.preventDefault();
    changeCategory(categories[index].id);
    document.getElementById(`scroll-source-${categories[index].id}`)?.focus();
  }
  return <FeatureDialog title={t('滚动截图')} close={closePanel} preventClose={busy}>
    <div className="feature-content scroll-capture-content">
      {mode !== 'web' && <ol className="scroll-steps" aria-label={t('长截图步骤')}>{(fallback ? ['选择来源', '框选区域', '滚动并完成'] : ['选择窗口', '框选区域', '滚动并完成']).map((label, index) => {
        const current = started ? 2 : first ? 1 : 0;
        return <li key={label} aria-current={current === index ? 'step' : undefined} data-complete={index < current}><span aria-hidden="true">{index + 1}</span>{t(label)}</li>;
      })}</ol>}
      {!fallback && !started && !collecting && <section className="scroll-direct" aria-label={t('直接滚动截图')}>
        <div className="scroll-direct-copy">
          <h3>{t(direct === 'picking' ? '正在选择窗口…' : direct === 'cancelled' ? '已取消选择' : direct === 'unavailable' ? '直接选择窗口不可用' : '准备滚动截图')}</h3>
          <p>{t(direct === 'picking' ? '在屏幕上点击要滚动截图的目标窗口，或直接拖动框选窗口内的滚动内容；EasyShot 会切换到该窗口并立即开始采集。' : direct === 'unavailable' ? '可以在“更多来源”中手动选择窗口、屏幕或网页并拼接。' : '可以重新选择窗口，或在“更多来源”中手动拼接。')}</p>
        </div>
        <div className="feature-actions">
          <button className="button primary" disabled={busy} onClick={() => void startDirect()}>{t('重新选择窗口')}</button>
          <button className="button secondary" disabled={busy} onClick={() => { setFallback(true); setDirect('ready'); setError(''); setMessage(''); }}>{t('更多来源')}</button>
        </div>
        <details className="scroll-options"><summary>{t('窗口滚动截图说明')}</summary><p>{t('只支持其他应用的窗口；EasyShot 自身窗口不会出现在列表中。选择窗口后会切换到真实窗口再框选区域，采集期间主窗口保持隐藏，可在浮窗查看实时预览。')}</p></details>
      </section>}
      {fallback && !first && !started && <div className="feature-tabs scroll-source-tabs" role="tablist" aria-label={t('滚动截图来源')}>{categories.map(({ id, label, icon: Icon }) => <button key={id} id={`scroll-source-${id}`} role="tab" aria-controls="scroll-source-panel" aria-selected={mode === id} tabIndex={mode === id ? 0 : -1} disabled={busy} onKeyDown={categoryKey} onClick={() => changeCategory(id)}><Icon size={18} aria-hidden="true" />{t(label)}</button>)}</div>}
      {error && <p className="feature-error" role="alert">{error}<PermissionHelp key={error} error={error} disabled={busy} /></p>}
      {message && <p className="feature-success" role="status">{message}</p>}
      <div id="scroll-source-panel" role={fallback && !first && !started ? 'tabpanel' : undefined} aria-labelledby={fallback && !first && !started ? `scroll-source-${mode}` : undefined}>
      {mode === 'web' ? <>
        <div className="scroll-stage-heading"><h3>{t('通过地址截取公开网页')}</h3><p>{t('不继承浏览器登录状态。需要登录的页面，请切换到“窗口”并选择已登录的浏览器窗口。')}</p></div>
        <label className="feature-field">{t('网页地址')}<input aria-label={t('网页地址')} type="url" placeholder="https://example.com" value={url} disabled={busy} onChange={event => setUrl(event.target.value)} /></label>
        <div className="feature-actions"><button className="button primary" disabled={busy || !url.trim()} onClick={() => void web()}>{t('捕获整页')}</button>{busy && <button className="button secondary" onClick={() => { void window.easyshot.cancelWebCapture().then(result => { if (!result.ok) setError(result.error); }); }}>{t('取消网页截图')}</button>}</div>
        {busy && <p role="status">{t('正在加载、滚动并捕获网页，最长等待 45 秒…')}</p>}
        <details className="scroll-options"><summary>{t('网页截图说明')}</summary><p>{t('使用独立临时会话加载网页。无限滚动、内嵌滚动区和未加载的动态内容可能无法完整捕获；截图最长 30000 像素、最多 8000 万像素。')}</p></details>
      </> : <>
        {(fallback || first || started) && <div className="scroll-stage-heading"><h3>{started ? collecting ? t('正在采集长截图') : t('检查长截图') : first ? t('框选需要滚动的内容') : mode === 'window' ? t('选择窗口') : t('选择屏幕')}</h3><p>{started ? collecting ? t('可在浮窗查看实时预览，完成后直接进入编辑。') : t('已保留采集内容，完成后进入编辑；也可以展开下方选项继续追加。') : first ? t('拖动框选内容，避开固定标题栏、侧边栏和悬浮按钮。') : mode === 'window' ? t('浏览器也在窗口列表中，直接截取当前已登录的页面。') : t('屏幕来源使用逐帧拼接，也可以选择全部显示器。')}</p></div>}
        {fallback && !first && <><SourceList key={mode} kind={mode} selected={source?.id === compositeDesktopId ? undefined : source?.id} onSelect={setSource} disabled={busy} />{mode === 'screen' && <button className="button secondary" aria-pressed={source?.id === compositeDesktopId} disabled={busy} onClick={() => setSource({ id: compositeDesktopId, name: t('跨显示器桌面'), kind: 'screen', thumbnail: '' })}><Monitor size={17} aria-hidden="true" />{t('选择跨显示器桌面')}</button>}
          {mode === 'window' && <details className="scroll-options source-help"><summary>{t('找不到浏览器窗口？')}</summary><p>{t('浏览器窗口可能显示网页标题，而不是浏览器名称。可搜索网页标题；打开或切换窗口后点击“刷新来源”。将窗口切换到当前桌面并取消最小化，同时确认已允许 EasyShot 的屏幕录制权限。')}</p></details>}
          <div className="feature-actions"><button className="button primary" disabled={busy || !source} onClick={() => void initialFrame()}>{t('选择截图区域')}</button></div></>}
        {fallback && first && !started && <>
          <p className="scroll-source-name">{t(mode === 'window' ? '当前窗口：{name}' : '当前屏幕：{name}', { name: source?.name ?? '' })}</p>
          <div className="scroll-region-preview" style={{ maxWidth: Math.min(640, first.width / first.height * 320) }}><img src={first.dataUrl} alt={t('拖动选择滚动内容区域')} draggable={false} onPointerDown={event => { if (busy) return; drag.current = pointer(event); event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={event => {
            if (!drag.current) return;
            const rect = normalizeRect(drag.current, pointer(event), first.width, first.height);
            changeRegion({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) });
          }} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} /><div className="scroll-region-outline" style={{ left: `${region.x / first.width * 100}%`, top: `${region.y / first.height * 100}%`, width: `${region.width / first.width * 100}%`, height: `${region.height / first.height * 100}%` }} />
            {fixedCandidate && <div className="scroll-fixed-candidate" data-testid="fixed-edge-candidate" role="img" aria-label={t('候选保留区域：{width} × {height} 像素；确认前不改变选区', { width: fixedCandidate.width, height: fixedCandidate.height })} style={{ left: `${fixedCandidate.x / first.width * 100}%`, top: `${fixedCandidate.y / first.height * 100}%`, width: `${fixedCandidate.width / first.width * 100}%`, height: `${fixedCandidate.height / first.height * 100}%` }} />}
          </div>
          <div className="scroll-region-tools"><p aria-live="polite" aria-atomic="true">{t('已选区域：{width} × {height} px', { width: region.width, height: region.height })}</p><button className="button secondary" disabled={busy} onClick={() => changeRegion({ x: 0, y: 0, width: first.width, height: first.height })}>{t(mode === 'window' ? '使用整个窗口' : '使用整个屏幕')}</button></div>
          <div className="scroll-fixed-tools">
            <p>{t('可选：检测固定页头、页脚与侧栏候选。采样前请自行滚动一小段；只排除你确认的外缘，不自动删除内容。')}</p>
            <button className="button secondary" aria-label={t('检测固定边缘')} disabled={busy} onClick={() => void detectFixedEdges()}>{busy && countdown ? t('等待滚动（{seconds} 秒）', { seconds: countdown }) : t('检测固定边缘')}</button>
            {fixedCandidate && <div className="feature-actions">
              <button className="button primary" disabled={busy} onClick={() => { const candidate = fixedCandidate; changeRegion(candidate); setMessage(t('已应用固定边缘排除：保留 {width} × {height} 像素。开始前仍可手动调整。', { width: candidate.width, height: candidate.height })); }}>{t('确认排除固定边缘')}</button>
              <button className="button secondary" disabled={busy} onClick={() => { setFixedCandidate(undefined); setMessage(t('已保留原区域，未应用固定边缘候选。')); }}>{t('保留原区域')}</button>
            </div>}
          </div>
          <label className="feature-field">{t('拼接方向')}<select aria-label={t('拼接方向')} value={axis} disabled={busy} onChange={event => {
            const value = event.target.value;
            if (value === 'vertical' || value === 'horizontal') { setAxis(value); setFixedCandidate(undefined); setMessage(''); }
          }}><option value="vertical">{t('纵向（向下／向上）')}</option><option value="horizontal" disabled={method === 'automatic'}>{t('横向（向右／向左）')}</option></select></label>
          <p className="scroll-flow-hint">{method === 'automatic' ? t('开始后由 EasyShot 自动向下滚动，请勿移动鼠标或目标窗口。') : t('开始后，在原窗口{verb}；可暂停或反向，回到已捕获范围不会重复拼接。{ending}', { verb: t(axis === 'vertical' ? '缓慢向下或向上滚动#scroll' : '缓慢左右滚动#scroll'), ending: t(method === 'continuous' ? '完成后点击浮窗中的预览图。' : '每次滚动一小段，再捕获下一帧。') })}</p>
          <details className="scroll-options"><summary>{t('高级选项')}</summary>
            <label className="feature-field">{t('采集方式')}<select aria-label={t('采集方式')} value={method} disabled={busy} onChange={event => {
              const value = event.target.value;
              if (value === 'continuous' || value === 'automatic' || value === 'frames') setMethod(value);
            }}><option value="continuous" disabled={mode !== 'window'}>{t('手动滚动，连续拼接（推荐）')}</option><option value="frames">{t('逐帧采集')}</option><option value="automatic" disabled={axis !== 'vertical' || mode !== 'window' || !/Mac|Win/.test(navigator.platform)}>{t('自动滚动（仅向下）')}</option></select></label>
            <div className="scroll-region-fields">{(['x', 'y', 'width', 'height'] as const).map((key, index) => <label key={key}>{t(['X', 'Y', '宽度', '高度'][index])}<input aria-label={t('拼接区域{axis}', { axis: key })} disabled={busy} type="number" min={index < 2 ? 0 : 1} value={region[key]} onChange={event => changeRegion({ ...region, [key]: Number(event.target.value) })} /></label>)}</div>
            <p>{t(method === 'automatic' ? '自动滚动会移动鼠标并发送向下滚轮。移动鼠标、遮挡或移动目标会停止；连续 3 次无变化也会停止，不保证一定到底。' : method === 'continuous' ? '你自行滚动，软件连续采集。暂停不会结束，不需要辅助功能权限。' : '沿所选轴滚动后捕获下一帧，重复画面不会追加。')}</p>
            <p>{t('每次会话仅沿一个轴拼接；横向与纵向不能混合。自动滚动仍仅向下，横向和反向自动滚动尚不支持。')}</p>
            <p>{t('每次保留至少 20% 重叠；匹配失败保留已拼内容。连续采集最多 100 次新增，自动滚动最多 200 次请求 / 2 分钟（macOS 为 3 分钟）。长图最长 30000 像素、最多 8000 万像素；完成并编辑后才写入历史。')}</p>
            {mode === 'screen' && <p>{t('跨显示器按排列合成，1 个逻辑像素对应 1 个图片像素，高 DPI 屏幕会降采样。空隙填黑；重叠区域按显示器 ID 覆盖。显示器排列或缩放变化会拒绝下一帧。')}</p>}
          </details>
          <div className="feature-actions"><button className="button secondary" disabled={busy} onClick={() => { setFirst(undefined); setFixedCandidate(undefined); }}>{t('重选来源')}</button>{method === 'frames' ? <button className="button primary" disabled={busy || Boolean(fixedCandidate)} onClick={() => void begin()}>{t('开始拼接')}</button> : <button className="button primary" disabled={busy || Boolean(fixedCandidate) || source?.kind !== 'window'} onClick={() => void startContinuous(method === 'automatic' ? 'automatic' : 'manual')}>{t(method === 'automatic' ? '开始自动滚动' : '开始滚动截图')}</button>}</div>
        </>}
        {preview && <div className="scroll-live-preview"><img src={preview} alt={t('长截图实时预览')} /></div>}
        {band && <p className="scroll-flow-hint" role="status">{t('已自动定位实际滚动的内容（{size} 像素），固定不动的页头、页脚与工具栏不会重复拼接。', { size: band.end - band.start })}</p>}
        {collecting && <div className="feature-actions"><button className="button primary" onClick={() => stopContinuous('finish')}>{t('完成并编辑')}</button><button className="button secondary" onClick={() => stopContinuous('stop')}>{t('停止并保留')}</button><button className="button secondary" onClick={() => stopContinuous('cancel')}>{t('取消并丢弃')}</button></div>}
        {started && <><div className="stitch-summary"><strong>{summary.width} × {summary.height} px</strong><span>{t('已拼接 {count} 帧', { count: summary.frames })}</span></div>{!collecting && <><details className="scroll-options" open={method === 'frames'}><summary>{t('继续逐帧追加')}</summary><label className="feature-field">{t('下一帧倒计时')}<select aria-label={t('捕获倒计时')} value={delay} disabled={busy} onChange={event => setDelay(Number(event.target.value))}><option value="0">{t('立即捕获')}</option><option value="3">{t('3 秒')}</option><option value="5">{t('5 秒')}</option></select></label><p>{t('本次按{axis}拼接。点击捕获后切换到目标窗口滚动；倒计时结束时 EasyShot 会隐藏并捕获。匹配失败不会改动已拼好的内容。', { axis: t(axis === 'vertical' ? '纵向（上下）' : '横向（左右）') })}</p><button className="button secondary" disabled={busy} onClick={() => void nextFrame()}>{t('捕获下一帧{suffix}', { suffix: countdown ? t('（{seconds}）', { seconds: countdown }) : '' })}</button></details><div className="feature-actions"><button className="button primary" disabled={busy} onClick={() => void finish()}>{t('完成并编辑')}</button></div></>}</>}
      </>}
      </div>
    </div>
  </FeatureDialog>;
}
