import { useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { AppWindow, ArrowClockwise, ArrowCounterClockwise, ArrowUpRight, Camera, CaretDown, CaretUp, Check, Circle, Clock, Copy, Crosshair, Cursor, Eraser, FloppyDisk, FrameCorners, Highlighter, LineSegment, LockSimple, LockSimpleOpen, MagnifyingGlass, Microphone, MicrophoneSlash, Monitor, Pause, PencilSimple, Play, PushPin, Record, Selection, SlidersHorizontal, SpeakerHigh, SpeakerSlash, Square, Trash, VideoCamera, VideoCameraSlash, WarningCircle, X } from '@phosphor-icons/react';
import type { AudioCapabilities, CaptureAspect, CaptureWindowTarget, PinAction, PinActionResult, Point, QuickAccessAction, QuickAccessEntry, QuickAccessPreferences, QuickAccessRecordingEntry, RecordingControlAction, RecordingPreferences, RecordingProgress, RecordingQuality, RecordingTargetMode, RecordWindow, Rect, Result, ScrollControlAction, ScrollProgress, ToolWindowData } from '../shared/model';
import { normalizeRect } from '../shared/editor';
import { t } from '../shared/messages';
import { useLocale } from '../locale';
import { captureAspects, captureRegionPixels, snapRegionPoint } from '../shared/desktop';
import { regionPointerPoint } from '../shared/region-precision';
import { RegionPrecision } from './RegionPrecision';
import { InfoTip } from './InfoTip';
import { PermissionHelp, PermissionSummary, permissionFor } from './PermissionHelp';
import { HistoryPanelWindow } from './HistoryPanelWindow';
import { parseQuickAccessPreferences, QuickAccessWheelSwipe, quickSwipeDismisses } from '../shared/quick-access';
import type { RecordingAnnotationInput, RecordingDrawingSettings } from '../shared/model';
import { defaultRecordingDrawingSettings, drawRecordingAnnotations, RecordingAnnotationState } from '../shared/recording-annotation';
import { RecordingClickControls } from './RecordingClickControls';
import { RecordingShortcutControls, defaultShortcutAppearance } from './RecordingCustomizationControls';
import { defaultRecordingClickAppearance } from '../shared/recording-click';
import { ColorPaletteProvider } from './ColorControl';

function unwrap<T>(result: Result<T>): T { if (!result.ok) throw new Error(result.error); return result.value; }
function clipRect(rect: Rect, bounds: Rect): Rect {
  const x = Math.max(rect.x, bounds.x), y = Math.max(rect.y, bounds.y);
  const right = Math.min(rect.x + rect.width, bounds.x + bounds.width), bottom = Math.min(rect.y + rect.height, bounds.y + bounds.height);
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

// Read by the main process when EASYSHOT_PERF=1; silent otherwise.
const perf = (label: string) => console.info(`[EasyShot:perf] ${Date.now()} ${label}`);

export function DesktopWindow() {
  // Subscribing here re-renders this window's whole tree when the language changes.
  useLocale();
  const [data, setData] = useState<ToolWindowData>();
  const [error, setError] = useState('');
  useEffect(() => {
    window.easyshot.toolWindowData().then(result => { perf('tool-data'); setData(unwrap(result)); }).catch(error => setError(String(error)));
  }, []);
  useEffect(() => {
    if (!data) return;
    document.documentElement.dataset.tool = data.kind;
    return () => { delete document.documentElement.dataset.tool; };
  }, [data?.kind]);
  if (error) return <div className="tool-window-error" role="alert">{error}</div>;
  if (!data) return <div className="tool-window-error" role="status">{t('正在加载工具窗口…')}</div>;
  return data.kind === 'record-camera' ? <RecordingCamera data={data} /> : data.kind === 'record-controls' ? <RecordingControls data={data} />
    : data.kind === 'record-annotation' ? <RecordingAnnotationLayer data={data} />
      : data.kind === 'record-drawing' ? <RecordingDrawingToolbar data={data} />
      : data.kind === 'record-dim' ? <RecordingDim data={data} />
        : data.kind === 'record-bar' ? <ColorPaletteProvider><RecordBar /></ColorPaletteProvider> : data.kind === 'countdown' ? <CountdownWindow data={data} /> : data.kind === 'color' ? <ColorPickerWindow data={data} /> : data.kind === 'region' ? <RegionWindow data={data} /> : data.kind === 'scroll' ? <ScrollWindow data={data} /> : data.kind === 'quick' ? <QuickAccessWindow data={data} /> : data.kind === 'flight' ? <FlightWindow data={data} /> : data.kind === 'history' ? <HistoryPanelWindow /> : <PinWindow data={data} />;
}

function RecordingCamera({ data }: { data: ToolWindowData }) {
  const [url, setUrl] = useState(data.dataUrl);
  useEffect(() => window.easyshot.onRecordingCameraFrame(setUrl), []);
  return <main className="recording-camera-monitor" title={t('人像监看 · 会合成到视频')}><img src={url || undefined} alt={t('实时人像监看')} /></main>;
}

const recordingDrawingTools = [
  { tool: 'cursor', label: '鼠标', key: 'V', icon: Cursor },
  { tool: 'rectangle', label: '矩形', key: 'R', icon: Square },
  { tool: 'ellipse', label: '圆形', key: 'O', icon: Circle },
  { tool: 'arrow', label: '箭头', key: 'A', icon: ArrowUpRight },
  { tool: 'line', label: '直线', key: 'L', icon: LineSegment },
  { tool: 'pen', label: '画笔', key: 'P', icon: PencilSimple },
  { tool: 'highlighter', label: '高亮', key: 'H', icon: Highlighter },
] as const;
const recordingDrawingColors = [
  { color: '#ff453a', label: '红色' }, { color: '#0a84ff', label: '蓝色' }, { color: '#30d158', label: '绿色' },
  { color: '#ffd60a', label: '黄色' }, { color: '#ffffff', label: '白色' },
];

function useRecordingDrawingSettings(data: ToolWindowData) {
  const [settings, setSettings] = useState(data.recordingDrawingSettings ?? defaultRecordingDrawingSettings);
  const [error, setError] = useState('');
  useEffect(() => window.easyshot.onRecordingDrawingSettings(setSettings), []);
  async function patch(change: Partial<RecordingDrawingSettings>) {
    setError('');
    try { setSettings(unwrap(await window.easyshot.setRecordingDrawingSettings({ ...settings, ...change }))); }
    catch (error) { setError(String(error)); }
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || (event.target instanceof Element && event.target.closest('input, select, textarea'))) return;
      const tool = event.key === 'Escape' ? 'cursor' : recordingDrawingTools.find(candidate => candidate.key.toLowerCase() === event.key.toLowerCase())?.tool;
      if (!tool) return;
      event.preventDefault(); void patch({ tool });
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [settings]);
  return { settings, patch, error, setError };
}

function RecordingDrawingToolbar({ data }: { data: ToolWindowData }) {
  const { settings, patch, error, setError } = useRecordingDrawingSettings(data);
  const [working, setWorking] = useState(false);
  async function command(phase: 'undo' | 'clear' | 'close') {
    setWorking(true); setError('');
    try { unwrap(await (phase === 'close' ? window.easyshot.recordingControl('annotate') : window.easyshot.recordAnnotationInput({ phase }))); }
    catch (error) { setError(String(error)); }
    finally { setWorking(false); }
  }
  return <main className="record-bar recording-drawing-bar" aria-label={t('录制绘图工具栏')}>
    <div className="record-bar-row recording-drawing-row" role="toolbar" aria-label={t('实时标注')}>
      <div className="recording-drawing-group">
        {recordingDrawingTools.map(({ tool, label, key, icon: Icon }) => <button key={tool} type="button" className="record-bar-icon-button" aria-label={t(label)}
          title={`${t(label)} (${key})`} aria-pressed={settings.tool === tool} disabled={working} onClick={() => void patch({ tool })}><Icon size={21} aria-hidden="true" /></button>)}
      </div>
      <span className="record-bar-separator" aria-hidden="true" />
      <div className="recording-drawing-group">
        {recordingDrawingColors.map(({ color, label }) => <button key={color} type="button" className="recording-drawing-swatch" aria-label={t(label)} title={t(label)}
          aria-pressed={settings.color === color} disabled={working} onClick={() => void patch({ color })}><span style={{ backgroundColor: color }} /></button>)}
      </div>
      <span className="record-bar-separator" aria-hidden="true" />
      <div className="recording-drawing-group">
        {[{ size: 2, label: '细线', thickness: 1 }, { size: 4, label: '中线', thickness: 3 }, { size: 8, label: '粗线', thickness: 5 }].map(({ size, label, thickness }) =>
          <button key={size} type="button" className="record-bar-icon-button recording-drawing-width" aria-label={t(label)} title={t(label)} aria-pressed={settings.size === size}
            disabled={working} onClick={() => void patch({ size })}><span style={{ height: thickness }} /></button>)}
      </div>
      <span className="record-bar-separator" aria-hidden="true" />
      <div className="recording-drawing-group">
        <button type="button" className="record-bar-icon-button" aria-label={t('撤销标注')} title={t('撤销标注')} disabled={working} onClick={() => void command('undo')}><ArrowCounterClockwise size={20} aria-hidden="true" /></button>
        <button type="button" className="record-bar-icon-button" aria-label={t('清除实时标注')} title={t('清除实时标注')} disabled={working} onClick={() => void command('clear')}><Trash size={20} aria-hidden="true" /></button>
        <label className="recording-drawing-duration" title={t('标注保留时间')}><Clock size={20} aria-hidden="true" />
          <select aria-label={t('标注保留时间')} value={settings.lifetimeMs} disabled={working} onChange={event => void patch({ lifetimeMs: Number(event.target.value) as RecordingDrawingSettings['lifetimeMs'] })}>
            <option value={0}>{t('一直保留')}</option><option value={1500}>{t('1.5 秒')}</option><option value={3000}>{t('3 秒')}</option><option value={5000}>{t('5 秒')}</option>
          </select>
        </label>
        <button type="button" className="record-bar-icon-button recording-drawing-exit" aria-label={t('关闭绘图工具栏')} title={t('退出实时标注')} disabled={working} onClick={() => void command('close')}><X size={18} aria-hidden="true" /><span aria-hidden="true">{t('退出标注')}</span></button>
      </div>
    </div>
    {error && <p className="record-bar-error" role="alert">{error}</p>}
  </main>;
}

function RecordingAnnotationLayer({ data }: { data: ToolWindowData }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const state = useRef(new RecordingAnnotationState());
  const { settings, error, setError } = useRecordingDrawingSettings(data);
  const stroke = useRef<{ id: string; x: number; y: number; settings: RecordingDrawingSettings } | null>(null);
  const send = (value: RecordingAnnotationInput) => {
    state.current.apply(value);
    void window.easyshot.recordAnnotationInput(value).then(result => {
      if (!result.ok) setError(result.error);
    }).catch(error => setError(String(error)));
  };
  const point = (event: PointerEvent, element: HTMLCanvasElement) => {
    const bounds = element.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
      y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
    };
  };
  const configure = () => {
    const element = canvas.current;
    if (!element) return undefined;
    const ratio = window.devicePixelRatio || 1;
    element.width = Math.max(1, Math.round(element.clientWidth * ratio));
    element.height = Math.max(1, Math.round(element.clientHeight * ratio));
    const context = element.getContext('2d');
    context?.setTransform(ratio, 0, 0, ratio, 0, 0);
    return context;
  };
  useEffect(() => {
    configure();
    let hadStrokes = false;
    const render = () => {
      const element = canvas.current, context = element?.getContext('2d');
      if (!element || !context || (!state.current.strokes.size && !hadStrokes)) return;
      context.clearRect(0, 0, element.clientWidth, element.clientHeight);
      drawRecordingAnnotations(context, state.current, element.clientWidth, element.clientHeight);
      hadStrokes = state.current.strokes.size > 0;
    };
    const timer = window.setInterval(render, 1000 / 30);
    const resize = () => configure();
    window.addEventListener('resize', resize);
    const input = window.easyshot.onRecordingAnnotation(value => state.current.apply(value));
    const clear = window.easyshot.onRecordingAnnotationClear(() => state.current.apply({ phase: 'clear' }));
    return () => { window.clearInterval(timer); window.removeEventListener('resize', resize); input(); clear(); };
  }, []);
  const finish = (event: PointerEvent<HTMLCanvasElement>) => {
    const active = stroke.current;
    if (!active || active.settings.tool === 'cursor') return;
    const value = event.type === 'pointercancel' ? { x: active.x, y: active.y } : point(event, event.currentTarget);
    send({ phase: 'end', strokeId: active.id, ...value, ...active.settings, tool: active.settings.tool });
    stroke.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  return <main className="recording-annotation-layer">
    <canvas ref={canvas} aria-label={t('实时标注画布')} onPointerDown={event => {
      if (event.button !== 0 || settings.tool === 'cursor') return;
      const element = event.currentTarget, value = point(event, element), id = crypto.randomUUID();
      element.setPointerCapture(event.pointerId);
      stroke.current = { id, ...value, settings };
      send({ phase: 'start', strokeId: id, ...value, ...settings, tool: settings.tool });
    }} onPointerMove={event => {
      const active = stroke.current;
      if (!active || active.settings.tool === 'cursor' || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const value = point(event, event.currentTarget);
      active.x = value.x; active.y = value.y;
      send({ phase: 'move', strokeId: active.id, ...value, ...active.settings, tool: active.settings.tool });
    }} onPointerUp={finish} onPointerCancel={finish} />
    {error && <p className="recording-annotation-error" role="alert">{error}</p>}
  </main>;
}

function RecordingDim({ data }: { data: ToolWindowData }) {
  return <main className="recording-dim-layer" aria-hidden="true">{data.dimBands?.map((band, index) =>
    <span key={index} style={{ left: band.x, top: band.y, width: band.width, height: band.height }} />)}</main>;
}

function RecordingControls({ data }: { data: ToolWindowData }) {
  const [progress, setProgress] = useState<RecordingProgress>(data.recordingProgress ?? { state: 'preparing', elapsedMs: 0 });
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  useEffect(() => {
    const off = window.easyshot.onRecordingProgress(value => { setProgress(value); setWorking(false); });
    window.easyshot.toolWindowData().then(result => {
      const value = unwrap(result);
      if (value.recordingProgress) setProgress(value.recordingProgress);
    }).catch(error => setError(String(error)));
    return off;
  }, []);
  async function control(action: RecordingControlAction) {
    setWorking(true); setError('');
    try { unwrap(await window.easyshot.recordingControl(action)); }
    catch (error) { setError(String(error)); }
    finally { setWorking(false); }
  }
  const live = progress.state === 'recording' || progress.state === 'paused';
  const time = `${Math.floor(progress.elapsedMs / 60000).toString().padStart(2, '0')}:${Math.floor(progress.elapsedMs / 1000 % 60).toString().padStart(2, '0')}`;
  const stopLabel = progress.state === 'preparing' ? t('取消启动') : t('停止并预览');
  const status = { preparing: t('准备中'), recording: t('正在录制'), paused: t('已暂停'), finishing: t('保存中') }[progress.state];
  const fullStatus = { preparing: t('正在准备，尚未录制'), recording: t('正在录制'), paused: t('已暂停'), finishing: t('正在保存，请稍候') }[progress.state];
  const hint = t('也可用菜单栏控制 · {keys} ⇧ 8 停止', { keys: navigator.platform.includes('Mac') ? '⌘' : 'Ctrl' });
  return <main className="record-bar recording-bar" aria-label={t('录制控制')} title={`${data.recordingLabel ? `${data.recordingLabel} · ` : ''}${hint}`}>
    <div className="record-bar-row recording-bar-row" title={`${fullStatus}${data.recordingLabel ? ` · ${data.recordingLabel}` : ''}`}>
      <button type="button" className="record-bar-icon-button" aria-label={t('取消并丢弃录制')} title={t('取消并丢弃录制')} disabled={working || progress.state === 'finishing'} onClick={() => void control('cancel')}><X size={22} aria-hidden="true" /></button>
      <span className="record-bar-separator" aria-hidden="true" />
      <div className="recording-bar-state">
        <span className={`recording-bar-dot ${progress.state}`} aria-hidden="true" />
        <span className="recording-bar-status" role="status">{status}</span>
        <time className="recording-bar-time">{time}</time>
        {progress.inputUnavailable && <span className="recording-bar-input-warning" role="img" aria-label={t('输入增强不可用，录制仍在继续。')} title={t('输入增强不可用，录制仍在继续。')}><Cursor size={18} aria-hidden="true" /></span>}
      </div>
      <span className="record-bar-separator" aria-hidden="true" />
      {live && <button type="button" className="record-bar-icon-button" aria-label={progress.state === 'paused' ? t('继续录制') : t('暂停录制')} title={progress.state === 'paused' ? t('继续录制') : t('暂停录制')} disabled={working} onClick={() => void control(progress.state === 'paused' ? 'resume' : 'pause')}>
        {progress.state === 'paused' ? <Play size={20} weight="fill" aria-hidden="true" /> : <Pause size={20} weight="fill" aria-hidden="true" />}
      </button>}
      {live && <button type="button" className="record-bar-icon-button" aria-label={t('重新录制')} title={t('重新录制（丢弃当前片段）')} disabled={working} onClick={() => void control('restart')}><ArrowCounterClockwise size={20} aria-hidden="true" /></button>}
      {live && progress.annotations && <button type="button" className="record-bar-icon-button" aria-label={progress.annotating ? t('停止实时标注') : t('开始实时标注')}
        aria-pressed={progress.annotating} title={progress.annotating ? t('停止实时标注') : t('开始实时标注')} disabled={working} onClick={() => void control('annotate')}>
        <PencilSimple size={20} weight={progress.annotating ? 'fill' : 'regular'} aria-hidden="true" />
      </button>}
      {live && progress.annotating && <button type="button" className="record-bar-icon-button" aria-label={t('清除实时标注')} title={t('清除实时标注')} disabled={working} onClick={() => void control('clear-annotations')}><Eraser size={19} aria-hidden="true" /></button>}
      <button type="button" className="record-bar-icon-button" aria-label={t('主窗口')} title={t('显示主窗口')} disabled={working} onClick={() => void control('show')}><Monitor size={20} aria-hidden="true" /></button>
      <div className="record-bar-record-wrap recording-bar-stop-wrap">
        <button type="button" className="record-bar-record recording-bar-stop" aria-label={stopLabel} title={stopLabel} disabled={working || progress.state === 'finishing'} onClick={() => void control('stop')}>
          <span className="recording-bar-stop-icon" aria-hidden="true" /><span>{t('停止')}</span><small>{t('视频')}</small>
        </button>
      </div>
    </div>
    {error && <p className="record-bar-error" role="alert">{error}</p>}
  </main>;
}

function CountdownWindow({ data }: { data: ToolWindowData }) {
  const [now, setNow] = useState(Date.now);
  const remaining = Math.max(0, Math.ceil(((data.deadline ?? 0) - now) / 1000));
  const [error, setError] = useState('');
  async function cancel() {
    try { unwrap(await window.easyshot.cancelRegion()); }
    catch (error) { setError(String(error)); }
  }
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 100);
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); void cancel(); } };
    window.addEventListener('keydown', key);
    return () => { clearInterval(timer); window.removeEventListener('keydown', key); };
  }, [data.deadline]);
  const total = Math.max(1, data.countdownSeconds ?? 3);
  const progress = Math.max(0, Math.min(1, 1 - ((data.deadline ?? now) - now) / (total * 1000)));
  const status = data.recording ? t('{seconds} 秒后开始录制', { seconds: remaining }) : t('{seconds} 秒后截取最新画面', { seconds: remaining });
  return <main className="capture-countdown" data-recording={data.recording ? 'true' : undefined}>
    <strong className="countdown-value" aria-hidden="true"><span key={remaining} className="countdown-digit">{remaining}</span></strong>
    <div className="countdown-copy">
      <h1>{data.recording ? t('即将开始录制') : t('延迟截图')}</h1>
      {data.recording && <small title={data.recordingLabel}>{data.recordingLabel}</small>}
      <p role="status" aria-live="polite" aria-atomic="true">{status}</p>
      {error && <p role="alert">{error}</p>}
    </div>
    <button type="button" className="countdown-cancel" aria-label={data.recording ? t('取消录制（Esc）') : t('取消截图（Esc）')} title={t('取消（Esc）')} onClick={() => void cancel()}><X size={16} weight="bold" aria-hidden="true" /></button>
    <div className="countdown-progress" role="progressbar" aria-label={data.recording ? t('开始倒计时') : t('延迟截图')} aria-valuemin={0} aria-valuemax={total} aria-valuenow={Math.min(total, total - remaining)} aria-valuetext={status}><span style={{ transform: `scaleX(${progress})` }} /></div>
  </main>;
}

type RecordBarPanel = 'options' | 'output' | 'windows';
type RecordBarTarget = RecordingTargetMode | 'camera';

function RecordBar() {
  const { locale } = useLocale();
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [target, setTarget] = useState<RecordBarTarget>('screen');
  const [panel, setPanel] = useState<RecordBarPanel>();
  const [targetReady, setTargetReady] = useState(true);
  const [selecting, setSelecting] = useState(false);
  const [targetHint, setTargetHint] = useState('');
  const [windows, setWindows] = useState<RecordWindow[]>([]);
  const [windowsState, setWindowsState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [windowsError, setWindowsError] = useState('');
  const [pickedWindow, setPickedWindow] = useState('');
  const [preferences, setPreferences] = useState<RecordingPreferences>();
  const [audioCapabilities, setAudioCapabilities] = useState<AudioCapabilities>();
  const [preview, setPreview] = useState<{ name: string; thumbnail: string }>();
  const [previewError, setPreviewError] = useState('');
  const [cameraError, setCameraError] = useState('');
  const [cameraBlocked, setCameraBlocked] = useState(false);
  const cameraPreview = useRef<HTMLVideoElement>(null);
  const windowsTicket = useRef(0);
  const [cameraDevice, setCameraDevice] = useState('');
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [retainRaw, setRetainRaw] = useState(false);
  const [independentCursor, setIndependentCursor] = useState(false);
  const [indicatorStyle, setIndicatorStyle] = useState<'clicks' | 'shortcuts'>();
  useEffect(() => {
    let current = true;
    void window.easyshot.toolWindowData().then(result => {
      if (!current || !result.ok) return;
      const data = result.value;
      if (data.promptHint) setError(data.promptHint);
      if (data.recordingMode) setTarget(data.recordingMode);
      if (data.recordingLabel) setTargetHint(data.recordingLabel);
      if (data.recordingLaunchOptions) {
        if (data.recordingLaunchOptions.cameraOnly) setTarget('camera');
        setCameraDevice(data.recordingLaunchOptions.cameraDevice);
        setRetainRaw(data.recordingLaunchOptions.retainRaw);
        setIndependentCursor(data.recordingLaunchOptions.independentCursor);
      }
    });
    window.easyshot.recordBarPreferences().then(recording => {
      if (!current) return;
      if (recording.ok) setPreferences(recording.value);
      else setError(recording.error);
    }).catch(cause => { if (current) setError(String(cause)); });
    window.easyshot.recordBarAudioCapabilities().then(audio => {
      if (!current) return;
      if (audio.ok) setAudioCapabilities(audio.value);
      else setError(value => value || audio.error);
    }).catch(cause => { if (current) setError(value => value || String(cause)); });
    return () => { current = false; };
  }, []);
  useEffect(() => {
    void window.easyshot.resizeRecordBar(Math.max(panel === 'options' ? 620 : panel === 'windows' ? 500 : panel === 'output' ? 280 : 96, error ? 320 : 0));
  }, [panel, error]);
  useEffect(() => {
    if (panel !== 'options' || target === 'camera') { setPreview(undefined); setPreviewError(''); return; }
    let current = true, pending = false;
    setPreview(undefined); setPreviewError('');
    async function refresh() {
      if (pending) return;
      pending = true;
      try {
        const result = await window.easyshot.recordBarPreview();
        if (current) {
          if (result.ok) { setPreview(result.value); setPreviewError(''); }
          else { setPreview(undefined); setPreviewError(result.error); }
        }
      } catch (cause) { if (current) setPreviewError(String(cause)); }
      finally { pending = false; }
    }
    void refresh();
    const timer = setInterval(() => void refresh(), 2500);
    return () => { current = false; clearInterval(timer); };
  }, [panel, target]);
  useEffect(() => {
    if (panel !== 'options' || (!preferences?.camera && target !== 'camera')) return;
    let current = true, stream: MediaStream | undefined;
    setCameraError('');
    void window.easyshot.setRecordBarCameraPreview(true).then(async result => {
      unwrap(result);
      if (!current) return;
      return navigator.mediaDevices.getUserMedia({ video: cameraDevice ? { deviceId: { exact: cameraDevice } } : true, audio: false });
    }).then(value => {
      if (!value) return;
      if (!current) { value.getTracks().forEach(track => track.stop()); return; }
      stream = value;
      if (cameraPreview.current) cameraPreview.current.srcObject = value;
      void navigator.mediaDevices.enumerateDevices().then(devices => { if (current) setCameras(devices.filter(device => device.kind === 'videoinput')); }).catch(() => undefined);
    }).catch(() => { if (current) setCameraError(t('无法访问摄像头，请检查设备和权限。')); });
    return () => {
      current = false; stream?.getTracks().forEach(track => track.stop());
      void window.easyshot.setRecordBarCameraPreview(false);
    };
  }, [panel, preferences?.camera, cameraDevice, target]);
  // Windows delivers a black frame with the driver's small white shutter icon while the camera is
  // disabled by privacy settings or a physical shutter. Sampling the live preview explains the frame.
  useEffect(() => {
    setCameraBlocked(false);
    if (panel !== 'options' || (!preferences?.camera && target !== 'camera')) return;
    const canvas = document.createElement('canvas'); canvas.width = 32; canvas.height = 24;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return;
    let darkFrames = 0, closed = false;
    const timer = setInterval(() => {
      const video = cameraPreview.current;
      if (!video || video.readyState < 2 || !video.videoWidth) return;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let dark = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        if ((pixels[index] * 299 + pixels[index + 1] * 587 + pixels[index + 2] * 114) / 1000 < 16) dark++;
      }
      darkFrames = dark / (pixels.length / 4) >= 0.95 ? darkFrames + 1 : 0;
      if (!closed) setCameraBlocked(darkFrames >= 4);
    }, 500);
    return () => { closed = true; clearInterval(timer); };
  }, [panel, preferences?.camera, cameraDevice, target]);
  async function act(action: 'screen' | 'window' | 'region' | 'camera' | 'screenshot' | 'more' | 'close') {
    if (working && !(selecting && action === 'close')) return;
    setWorking(true); setError('');
    try { unwrap(await window.easyshot.recordBarAction(action, action === 'screen' || action === 'window' || action === 'region' || action === 'camera' ? { cameraDevice, retainRaw, independentCursor } : undefined)); }
    catch (error) { setError(String(error)); }
    finally { setWorking(false); }
  }
  async function chooseTarget(mode: RecordBarTarget) {
    if (working) return;
    if (mode === 'camera') { setTarget(mode); setTargetReady(true); setIndependentCursor(false); setError(''); setTargetHint(''); return; }
    setTarget(mode); setTargetReady(false); setPanel(undefined); setWorking(true); setSelecting(true); setError(''); setTargetHint('');
    setPickedWindow('');
    if (mode === 'window') setIndependentCursor(false);
    try {
      const selected = unwrap(await window.easyshot.selectRecordBarTarget(mode));
      setTargetReady(Boolean(selected));
      if (selected) setTargetHint(`${selected.source.name}${selected.region ? ` · ${Math.round(selected.region.rect.width)} × ${Math.round(selected.region.rect.height)}` : ''}`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setWorking(false); setSelecting(false); }
  }
  /** Clicking Window opens the list rather than blanking the screen: a card is the whole gesture, and the
   *  old on-screen pick stays reachable from the panel's footer for anyone who liked it. */
  function openWindowList() {
    if (working) return;
    if (panel === 'windows') { setPanel(undefined); return; }
    setError(''); setPanel('windows'); void loadWindows();
  }
  async function loadWindows() {
    const ticket = ++windowsTicket.current;
    setWindowsState('loading'); setWindowsError('');
    try {
      const result = await window.easyshot.recordBarWindows();
      if (ticket !== windowsTicket.current) return;
      const listed = unwrap(result);
      setWindows(listed); setWindowsState('ready');
    } catch (cause) {
      if (ticket !== windowsTicket.current) return;
      setWindows([]); setWindowsError(cause instanceof Error ? cause.message : String(cause)); setWindowsState('error');
    }
  }
  async function pickWindow(id: string) {
    if (working) return;
    setWorking(true); setWindowsError('');
    try {
      const selected = unwrap(await window.easyshot.recordBarPickWindow(id));
      setPickedWindow(id); setTarget('window'); setTargetReady(true); setTargetHint(selected.source.name); setError(''); setPanel(undefined);
    } catch (cause) {
      setWindowsError(cause instanceof Error ? cause.message : String(cause));
    } finally { setWorking(false); }
  }
  async function save(next: RecordingPreferences | undefined) {
    if (!next || working) return;
    const previous = preferences;
    setPreferences(next); setWorking(true); setError('');
    try {
      const result = await window.easyshot.saveRecordBarPreferences(next);
      if (result.ok) setPreferences(result.value);
      else throw new Error(result.error);
    } catch (cause) {
      setPreferences(previous);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setWorking(false); }
  }
  function patch(value: Partial<RecordingPreferences>) {
    if (preferences) void save({ ...preferences, ...value });
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (panel) setPanel(undefined);
      else void act('close');
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [working, panel]);
  const ready = Boolean(preferences);
  const systemAudioAvailable = audioCapabilities?.systemAudio === true;
  const cameraOnly = target === 'camera';
  const cameraOn = cameraOnly || preferences?.camera === true;
  const microphoneOn = preferences?.microphone === true;
  const systemAudioOn = !cameraOnly && systemAudioAvailable && preferences?.systemAudio === true;
  const output = preferences?.output ?? 'video';
  const targetLabel = { screen: t('整个屏幕'), window: t('窗口'), region: t('区域'), camera: t('仅摄像头') }[target];
  const panelError = error || (permissionFor(previewError) ? previewError : '');
  const clickAppearance = preferences?.clickAppearance ?? defaultRecordingClickAppearance();
  const shortcutAppearance = preferences?.shortcutAppearance ?? defaultShortcutAppearance;
  return <main className="record-bar" aria-label={t('录制工具栏')}>
    {panel === 'windows' && <section id="record-bar-windows" className="record-bar-popover record-bar-windows" role="dialog" aria-label={t('选择录制窗口')}>
      <header className="record-bar-panel-head">
        <strong>{t('选择录制窗口')}</strong>
        <div className="record-bar-windows-head">
          {windowsState === 'ready' && windows.length > 0 && <span aria-live="polite">{t('{count} 个窗口', { count: windows.length })}</span>}
          <button type="button" aria-label={t('刷新窗口列表')} title={t('刷新窗口列表')} disabled={windowsState === 'loading'} onClick={() => void loadWindows()}><ArrowClockwise size={16} aria-hidden="true" /></button>
          <button type="button" aria-label={t('关闭窗口列表')} title={t('关闭')} onClick={() => setPanel(undefined)}><X size={17} aria-hidden="true" /></button>
        </div>
      </header>
      {windowsState === 'loading' && <div className="record-bar-windows-grid" aria-busy="true" aria-label={t('正在读取窗口…')}>
        {[0, 1, 2, 3, 4, 5, 6, 7].map(index => <div key={index} className="record-bar-window-skeleton" aria-hidden="true"><span /><i /></div>)}
      </div>}
      {windowsState === 'ready' && windows.length > 0 && <div className="record-bar-windows-grid">
        {windows.map(entry => <button key={entry.id} type="button" className="record-bar-window" data-window-id={entry.id} aria-pressed={pickedWindow === entry.id} disabled={working}
          title={`${entry.name} · ${entry.width} × ${entry.height}`} onClick={() => void pickWindow(entry.id)}>
          <span className="record-bar-window-shot"><img src={entry.thumbnail} alt="" />{pickedWindow === entry.id && <span className="record-bar-window-check" aria-hidden="true"><Check size={12} weight="bold" /></span>}</span>
          <span className="record-bar-window-name">{entry.appIcon ? <img src={entry.appIcon} alt="" /> : <AppWindow size={13} aria-hidden="true" />}<strong>{entry.name}</strong></span>
        </button>)}
      </div>}
      {windowsState === 'ready' && windows.length === 0 && <div className="record-bar-windows-note" role="status">
        <AppWindow size={26} aria-hidden="true" />
        <strong>{t('没有找到可录制的窗口')}</strong>
        <p>{t('窗口被最小化或位于其他桌面时，先切回当前屏幕再刷新。')}</p>
        <button type="button" className="record-bar-windows-action" onClick={() => void loadWindows()}><ArrowClockwise size={14} aria-hidden="true" />{t('刷新窗口列表')}</button>
      </div>}
      {windowsState === 'error' && <div className="record-bar-windows-note" role="alert">
        <WarningCircle size={26} aria-hidden="true" />
        <strong><PermissionSummary error={windowsError} /></strong>
        <PermissionHelp error={windowsError} compact disabled={working} />
        <button type="button" className="record-bar-windows-action" onClick={() => void loadWindows()}>{t('重试')}</button>
      </div>}
      {windowsState === 'ready' && windowsError && <p className="record-bar-windows-error" role="alert">{t(windowsError)}</p>}
      <footer className="record-bar-windows-foot">
        <button type="button" disabled={working} onClick={() => { setPanel(undefined); void chooseTarget('window'); }}><Crosshair size={14} aria-hidden="true" />{t('在屏幕上点选窗口')}</button>
        <span>{t('按 Esc 关闭')}</span>
      </footer>
    </section>}
    {panel && panel !== 'windows' && <section className={`record-bar-popover${panel === 'options' ? ' record-bar-workspace' : ''}`} role="dialog" aria-label={panel === 'options' ? t('录制选项') : t('输出格式')}>
      {panel === 'options' ? <>
        <header className="record-bar-panel-head">
          <strong>{t('录制选项')}</strong>
          <button type="button" aria-label={t('完成')} title={t('完成')} onClick={() => setPanel(undefined)}><X size={18} /></button>
        </header>
        {panelError && <div className="record-bar-permission-notice" role="status">
          {permissionFor(panelError) ? <PermissionHelp error={panelError} compact disabled={working} /> : <strong><PermissionSummary error={panelError} /></strong>}
        </div>}
        <div className="record-bar-workspace-grid">
        <section className="record-bar-preview-column">
          <div className="record-bar-preview" role="img" aria-label={t('录制画面预览')}>
            {!cameraOnly && (preview ? <img className="record-bar-screen-preview" src={preview.thumbnail} alt={preview.name} /> : <div className="record-bar-preview-empty"><Monitor size={30} aria-hidden="true" /><span role="status">{permissionFor(previewError) ? t('等待授权') : previewError ? t(previewError) : t('正在加载预览…')}</span></div>)}
            {cameraOn && <div className={cameraOnly ? 'record-bar-camera-only' : `record-bar-person ${preferences?.cameraShape ?? 'rounded'} ${preferences?.cameraCorner ?? 'right'}`}>
              <video ref={cameraPreview} autoPlay muted playsInline aria-label={t('摄像头预览')} />
              {cameraError && <span role="status"><VideoCameraSlash size={20} />{cameraError}</span>}
            </div>}
          </div>
          <div className="record-bar-preview-caption"><span title={targetHint || preview?.name}>{targetHint || preview?.name || targetLabel}</span><small>{t('预览')}</small></div>
          {cameraOn && cameraBlocked && !cameraError && <p className="record-bar-camera-blocked" role="status"><VideoCameraSlash size={16} aria-hidden="true" />{t('摄像头画面全黑：请检查 Windows 隐私开关、镜头盖或设备遮挡')}</p>}
          <section className="record-bar-person-settings" aria-label={t('人物画面')}>
            <header><strong>{t('人物画面')}</strong><span>{t(cameraOn ? '开' : '关')}</span></header>
            {cameraOn ? <>
              <div className="record-bar-device-row">
              <select className="record-bar-camera-device" aria-label={t('录制摄像头')} value={cameraDevice} disabled={working} onChange={event => setCameraDevice(event.target.value)}>
                <option value="">{t('系统默认摄像头')}</option>
                {cameras.filter(device => device.deviceId).map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || t('摄像头 {number}', { number: index + 1 })}</option>)}
              </select>
              <button type="button" className="record-bar-refresh-camera" aria-label={t('刷新摄像头列表')} title={t('刷新摄像头列表')} disabled={working} onClick={() => { void navigator.mediaDevices.enumerateDevices().then(devices => setCameras(devices.filter(device => device.kind === 'videoinput'))).catch(cause => setError(String(cause))); }}><ArrowCounterClockwise size={16} /></button>
              </div>
              {!cameraOnly && <div className="record-bar-person-layout">
              <div className="record-bar-segments record-bar-shapes" role="group" aria-label={t('摄像头形状')}>
                {(['circle', 'rounded', 'rectangle'] as const).map(shape => <button key={shape} type="button" disabled={working} aria-label={t({ circle: '圆形', rounded: '圆角矩形', rectangle: '矩形' }[shape])} title={t({ circle: '圆形', rounded: '圆角矩形', rectangle: '矩形' }[shape])} aria-pressed={preferences?.cameraShape === shape} onClick={() => patch({ cameraShape: shape })}><span className={`record-bar-shape-icon ${shape}`} aria-hidden="true" /></button>)}
              </div>
              <div className="record-bar-segments" role="group" aria-label={t('摄像头位置')}>
                {(['left', 'right'] as const).map(cameraCorner => <button key={cameraCorner} type="button" disabled={working} aria-pressed={preferences?.cameraCorner === cameraCorner} onClick={() => patch({ cameraCorner })}>{t(cameraCorner === 'left' ? '左下角' : '右下角')}</button>)}
              </div>
              </div>}
              {!cameraOnly && <label className="record-bar-person-monitor"><input type="checkbox" checked={preferences?.showCameraMonitor === true} disabled={working} onChange={event => patch({ showCameraMonitor: event.target.checked })} />{t('录制中显示人像悬浮窗')}</label>}
              {cameraOnly && <label className="record-bar-person-monitor"><input type="checkbox" aria-label={t('定格相机')} checked={preferences?.stopMotion === true} disabled={working} onChange={event => patch({ stopMotion: event.target.checked })} />{t('定格动画')}</label>}
              {cameraOnly && preferences?.stopMotion && <label className="record-bar-interval">{t('定格间隔（毫秒）')}<input type="number" aria-label={t('定格间隔（毫秒）')} min="100" max="10000" step="100" defaultValue={preferences.stopMotionInterval} disabled={working} onBlur={event => { const interval = Number(event.target.value); if (Number.isInteger(interval) && interval >= 100 && interval <= 10000) patch({ stopMotionInterval: interval }); else event.target.value = String(preferences.stopMotionInterval); }} /></label>}
            </> : <button type="button" className="record-bar-enable-camera" disabled={working} onClick={() => patch({ camera: true })}><VideoCamera size={18} />{t('开启摄像头')}</button>}
          </section>
        </section>
        <section className="record-bar-settings-column" aria-label={t('录制参数')}>
        <div className="record-bar-panel-section">
          <span>{t('开始倒计时')}</span>
          <div className="record-bar-segments record-bar-countdown-options" role="group" aria-label={t('开始倒计时')}>
            {([0, 3, 5, 10] as const).map(seconds => <button key={seconds} type="button" aria-label={seconds ? t('{seconds} 秒', { seconds }) : t('不延时')} aria-pressed={preferences?.countdownSeconds === seconds} disabled={!preferences || working} onClick={() => patch({ countdownSeconds: seconds })}>{seconds ? new Intl.NumberFormat(locale, { style: 'unit', unit: 'second', unitDisplay: 'narrow' }).format(seconds) : t('不延时')}</button>)}
          </div>
        </div>
        <div className="record-bar-panel-section">
          <span>{t('质量')}</span>
          <div className="record-bar-segments" role="group" aria-label={t('质量')}>
            {(['low', 'standard', 'high'] as const).map((quality: RecordingQuality) => <button key={quality} type="button"
              aria-pressed={(preferences?.quality ?? 'standard') === quality}
              disabled={!preferences || working}
              onClick={() => patch({ quality })}>{t({ low: '低', standard: '标准', high: '高' }[quality])}</button>)}
          </div>
        </div>
        <div className="record-bar-panel-section">
          <span>{t('最大分辨率')}</span>
          <div className="record-bar-segments" role="group" aria-label={t('最大分辨率')}>
            <button type="button" aria-pressed={preferences?.sizeMode === 'native'} disabled={!preferences || working}
              onClick={() => patch({ sizeMode: 'native' })}>{t('原始')}</button>
            <button type="button" aria-pressed={preferences?.sizeMode === 'width'} disabled={!preferences || working}
              onClick={() => patch({ sizeMode: 'width', outputWidth: 1920 })}>{t('自动')}</button>
          </div>
        </div>
        {preferences?.sizeMode === 'width' && <label className="record-bar-panel-section">{t('录屏输出宽度')}<input type="number" aria-label={t('录屏输出宽度')} min="16" max="7680" step="2" defaultValue={preferences.outputWidth} disabled={working} onBlur={event => { const width = Number(event.target.value); if (Number.isInteger(width) && width >= 16 && width <= 7680 && width % 2 === 0) patch({ outputWidth: width }); else event.target.value = String(preferences.outputWidth); }} /></label>}
        <div className="record-bar-panel-section">
          <span>{t('帧率')}</span>
          <div className="record-bar-segments" role="group" aria-label={t('帧率')}>
            {([15, 30, 60] as const).map(fps => <button key={fps} type="button" aria-pressed={preferences?.fps === fps}
              disabled={!preferences || working} onClick={() => patch({ fps })}>{fps} FPS</button>)}
          </div>
        </div>
        <section className="record-bar-effect-appearance" role="group" aria-label={t('点击与快捷键')}>
          <div className="record-bar-indicator-row">
            <label><input type="checkbox" aria-label={t('显示鼠标点击')} checked={!cameraOnly && preferences?.clicks === true} disabled={!ready || working || cameraOnly} onChange={event => patch({ clicks: event.target.checked })} />{t('鼠标点击')}</label>
            <span className="record-bar-click-sample" aria-hidden="true"><span style={{ width: Math.max(14, Math.min(26, clickAppearance.diameter * .625)), height: Math.max(14, Math.min(26, clickAppearance.diameter * .625)), borderColor: clickAppearance.color, background: clickAppearance.shape === 'filled' ? clickAppearance.color : 'transparent' }} /><Cursor size={16} weight="fill" /></span>
            <button type="button" className="record-bar-style-button" aria-label={t('鼠标点击样式')} title={t('鼠标点击样式')} aria-expanded={!cameraOnly && preferences?.clicks === true && indicatorStyle === 'clicks'} aria-controls="record-bar-click-style" disabled={!preferences?.clicks || working || cameraOnly} onClick={() => setIndicatorStyle(value => value === 'clicks' ? undefined : 'clicks')}><SlidersHorizontal size={16} aria-hidden="true" /></button>
          </div>
          {!cameraOnly && preferences?.clicks && indicatorStyle === 'clicks' && <div id="record-bar-click-style"><RecordingClickControls value={preferences.clickAppearance} disabled={working} compact change={clickAppearance => patch({ clickAppearance })} /></div>}
          <div className="record-bar-indicator-row">
            <label><input type="checkbox" aria-label={t('显示快捷键')} checked={!cameraOnly && preferences?.shortcuts === true} disabled={!ready || working || cameraOnly} onChange={event => patch({ shortcuts: event.target.checked })} />{t('快捷键')}</label>
            <kbd className={`record-bar-shortcut-sample ${shortcutAppearance.theme}`} aria-hidden="true">{navigator.platform.includes('Mac') ? '⌘ K' : 'Ctrl K'}</kbd>
            <button type="button" className="record-bar-style-button" aria-label={t('快捷键样式')} title={t('快捷键样式')} aria-expanded={!cameraOnly && preferences?.shortcuts === true && indicatorStyle === 'shortcuts'} aria-controls="record-bar-shortcut-style" disabled={!preferences?.shortcuts || working || cameraOnly} onClick={() => setIndicatorStyle(value => value === 'shortcuts' ? undefined : 'shortcuts')}><SlidersHorizontal size={16} aria-hidden="true" /></button>
          </div>
          {!cameraOnly && preferences?.shortcuts && indicatorStyle === 'shortcuts' && <div id="record-bar-shortcut-style"><RecordingShortcutControls value={preferences.shortcutAppearance} disabled={working} compact change={shortcutAppearance => patch({ shortcutAppearance })} error={setError} /></div>}
        </section>
        <div className="record-bar-checks">
          <label><input type="checkbox" aria-label={t('缩放强调')} checked={!cameraOnly && preferences?.zoom === true}
            disabled={!preferences || working || cameraOnly} onChange={event => patch({ zoom: event.target.checked })} />{t('缩放强调')}</label>
          <label><input type="checkbox" aria-label={t('开始录制时打开绘图工具栏')} checked={!cameraOnly && preferences?.annotations === true}
            disabled={!preferences || working || cameraOnly} onChange={event => patch({ annotations: event.target.checked })} />{t('开始录制时打开绘图工具栏')}</label>
          <label><input type="checkbox" aria-label={t('压暗录制区域外画面')} checked={!cameraOnly && preferences?.dimOutsideSelection === true}
            disabled={!preferences || working || cameraOnly} onChange={event => patch({ dimOutsideSelection: event.target.checked })} />{t('压暗录制区域外画面')}</label>
          <label><input type="checkbox" aria-label={t('保留可编辑素材')} checked={!cameraOnly && retainRaw} disabled={working || independentCursor || cameraOnly} onChange={event => setRetainRaw(event.target.checked)} />{t('保留可编辑素材')}</label>
          <label title={t('独立光标采集（支持后期平滑）')}><input type="checkbox" aria-label={t('独立光标采集（支持后期平滑）')} checked={!cameraOnly && independentCursor} disabled={working || target === 'window' || !audioCapabilities?.independentCursor || cameraOnly} onChange={event => { setIndependentCursor(event.target.checked); if (event.target.checked) setRetainRaw(true); }} />{t('独立光标采集')}</label>
        </div>
        </section>
        </div>
      </> : <>
        <header className="record-bar-panel-head"><strong>{t('输出格式')}</strong><button type="button" onClick={() => setPanel(undefined)}>{t('完成')}</button></header>
        <button type="button" className={`record-bar-output-option${output === 'video' ? ' selected' : ''}`} aria-pressed={output === 'video'} disabled={working}
          onClick={() => { patch({ output: 'video' }); setPanel(undefined); }}>
          <span className="record-bar-output-icon"><VideoCamera size={18} aria-hidden="true" /></span>
          <span><strong>{t('视频')}</strong><small>{t('可编辑 WebM，完成后可预览与导出')}</small></span>{output === 'video' && <Check size={16} weight="bold" aria-hidden="true" />}
        </button>
        <button type="button" className={`record-bar-output-option${output === 'gif' ? ' selected' : ''}`} aria-pressed={output === 'gif'} disabled={working}
          onClick={() => { patch({ output: 'gif' }); setPanel(undefined); }}>
          <span className="record-bar-output-icon"><Record size={18} aria-hidden="true" /></span>
          <span><strong>{t('GIF')}</strong><small>{t('直接录制并自动保存，最长 60 秒')}</small></span>{output === 'gif' && <Check size={16} weight="bold" aria-hidden="true" />}
        </button>
      </>}
    </section>}
    <div className="record-bar-row">
      <button type="button" className="record-bar-icon-button" aria-label={t('关闭录制工具栏')} title={t('关闭（Esc）')} disabled={working && !selecting} onClick={() => void act('close')}><X size={22} aria-hidden="true" /></button>
      <span className="record-bar-separator" aria-hidden="true" />
      <button type="button" className="record-bar-icon-button" aria-label={t('截图操作')} title={t('截图操作')} disabled={working} onClick={() => void act('screenshot')}><Camera size={25} weight="regular" aria-hidden="true" /></button>
      <span className="record-bar-separator" aria-hidden="true" />
      <div className="record-bar-targets" role="group" aria-label={t('录制目标')}>
        <button type="button" className="record-bar-icon-button" aria-label={t('录制整个屏幕')} title={t('整个屏幕')} aria-pressed={target === 'screen'} disabled={working} onClick={() => void chooseTarget('screen')}><Monitor size={25} weight={target === 'screen' ? 'fill' : 'regular'} aria-hidden="true" /></button>
        <button type="button" className="record-bar-icon-button" aria-label={t('录制区域')} title={t('区域')} aria-pressed={target === 'region'} disabled={working} onClick={() => void chooseTarget('region')}><Selection size={25} weight={target === 'region' ? 'bold' : 'regular'} aria-hidden="true" /></button>
        <button type="button" className="record-bar-icon-button" aria-label={t('录制窗口')} title={t('窗口')} aria-pressed={target === 'window'} aria-expanded={panel === 'windows'} aria-controls="record-bar-windows" disabled={working} onClick={openWindowList}><AppWindow size={25} weight={target === 'window' ? 'fill' : 'regular'} aria-hidden="true" /></button>
        <button type="button" className="record-bar-icon-button" aria-label={t('仅摄像头')} title={t('仅摄像头')} aria-pressed={cameraOnly} disabled={working} onClick={() => void chooseTarget('camera')}><VideoCamera size={25} weight={cameraOnly ? 'fill' : 'regular'} aria-hidden="true" /></button>
      </div>
      <span className="record-bar-separator" aria-hidden="true" />
      <div className="record-bar-devices" role="group" aria-label={t('音频与摄像头')}>
        <button type="button" className="record-bar-icon-button" aria-label={t('摄像头画中画：{state}', { state: t(cameraOn ? '开' : '关') })} title={t('摄像头')} aria-pressed={cameraOn} disabled={!ready || working || cameraOnly} onClick={() => patch({ camera: !cameraOn })}>{cameraOn ? <VideoCamera size={24} weight="fill" aria-hidden="true" /> : <VideoCameraSlash size={24} aria-hidden="true" />}</button>
        <button type="button" className="record-bar-icon-button" aria-label={t('麦克风：{state}', { state: t(microphoneOn ? '开' : '关') })} title={t('麦克风')} aria-pressed={microphoneOn} disabled={!ready || working} onClick={() => patch({ microphone: !microphoneOn })}>{microphoneOn ? <Microphone size={23} weight="fill" aria-hidden="true" /> : <MicrophoneSlash size={23} aria-hidden="true" />}</button>
        <button type="button" className="record-bar-icon-button" aria-label={t('系统音频：{state}', { state: t(systemAudioOn ? '开' : '关') })} title={audioCapabilities?.reason || t('系统音频')} aria-pressed={systemAudioOn} disabled={!ready || working || !systemAudioAvailable || cameraOnly} onClick={() => patch({ systemAudio: !systemAudioOn })}>{systemAudioOn ? <SpeakerHigh size={23} weight="fill" aria-hidden="true" /> : <SpeakerSlash size={23} aria-hidden="true" />}</button>
      </div>
      <button type="button" className="record-bar-options" aria-label={t('录制选项')} title={t('录制选项')} aria-haspopup="dialog" aria-expanded={panel === 'options'} disabled={!ready || working} onClick={() => setPanel(value => value === 'options' ? undefined : 'options')}>
        <SlidersHorizontal className="record-bar-options-icon" size={20} aria-hidden="true" /><span>{t('录制选项')}</span><CaretDown size={14} weight="bold" aria-hidden="true" />
      </button>
      <div className="record-bar-record-wrap">
        <button type="button" className="record-bar-record" aria-label={output === 'gif' ? t('开始录制 GIF') : t('开始录制视频')} title={t('{target} · 开始录制', { target: targetHint || targetLabel })} disabled={!ready || !targetReady || working} onClick={() => void act(target)}>
          <Record size={15} weight="fill" aria-hidden="true" /><span>{t('录制')}</span><small>{t(output === 'gif' ? 'GIF' : '视频')}</small>
        </button>
        <button type="button" className="record-bar-output-toggle" aria-label={t('输出格式')} aria-haspopup="dialog" aria-expanded={panel === 'output'} disabled={working} onClick={() => setPanel(value => value === 'output' ? undefined : 'output')}><CaretDown size={15} weight="bold" aria-hidden="true" /></button>
      </div>
    </div>
    {error && panel !== 'options' && panel !== 'windows' && <div className="record-bar-error record-bar-start-error" role="alert"><PermissionSummary error={error} /><PermissionHelp error={error} compact disabled={working} /></div>}
  </main>;
}

function QuickAccessWindow({ data }: { data: ToolWindowData }) {
  const [entries, setEntries] = useState<QuickAccessEntry[]>(data.quick ?? []);
  const [preferences, setPreferences] = useState(() => parseQuickAccessPreferences(data.quickPreferences));
  const [collapsed, setCollapsed] = useState(false);
  const pillDrag = useRef<{ pointerId: number; x: number; y: number } | undefined>(undefined);
  const pillMoved = useRef(false);
  const [working, setWorking] = useState(false);
  const [copiedId, setCopiedId] = useState<string>();
  const [error, setError] = useState('');
  const canCopyRecording = /Mac|Win/.test(navigator.platform);
  const root = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const footer = useRef<HTMLDivElement>(null);
  const contentHeight = useRef(0);
  const interaction = useRef({ hover: false, focus: false, working: false });
  const swipe = useRef<{ id: string; pointerId: number; x: number; y: number } | undefined>(undefined);
  const wheelSwipe = useRef(new QuickAccessWheelSwipe());
  const clickGuard = useRef(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flights = useRef(new Map<string, { entryId: string; timer: ReturnType<typeof setTimeout> }>());
  const [flyingIds, setFlyingIds] = useState<string[]>([]);
  useEffect(() => () => {
    clearTimeout(copiedTimer.current);
    for (const flight of flights.current.values()) clearTimeout(flight.timer);
  }, []);
  function reportActivity(resumeDrag = false) {
    const state = interaction.current;
    const playing = [...(root.current?.querySelectorAll('video') ?? [])].some(video => !video.paused && !video.ended);
    void window.easyshot.quickAccessActivity(!document.hidden && (state.hover || state.focus || state.working || playing), resumeDrag)
      .then(unwrap).catch(error => setError(String(error)));
  }
  function refreshFocus() {
    interaction.current.focus = document.hasFocus() && document.activeElement !== document.body && Boolean(root.current?.contains(document.activeElement));
    reportActivity();
  }
  function revealFlight(token: string) {
    const flight = flights.current.get(token);
    if (!flight) return;
    clearTimeout(flight.timer);
    flights.current.delete(token);
    setFlyingIds(ids => ids.filter(id => id !== flight.entryId || [...flights.current.values()].some(other => other.entryId === id)));
  }
  function startFlight(request: { token: string; entryId: string }) {
    if (flights.current.has(request.token)) return;
    const timer = setTimeout(() => revealFlight(request.token), 1200);
    flights.current.set(request.token, { entryId: request.entryId, timer });
    setFlyingIds(ids => ids.includes(request.entryId) ? ids : [...ids, request.entryId]);
    // The card mounts on the frame that adopts the new entry; measure once layout is settled.
    const measure = (attempt: number) => requestAnimationFrame(() => {
      const media = root.current?.querySelector<HTMLElement>(`[data-quick-id="${request.entryId}"]`);
      if (!media) {
        if (attempt < 8) measure(attempt + 1);
        else revealFlight(request.token);
        return;
      }
      const rect = media.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) { revealFlight(request.token); return; }
      void window.easyshot.quickFlightMeasure(request.token, { x: rect.left, y: rect.top, width: rect.width, height: rect.height })
        .then(unwrap).catch(() => revealFlight(request.token));
    });
    measure(0);
  }
  useEffect(() => {
    const offStart = window.easyshot.onQuickFlightStart(startFlight);
    const offEnd = window.easyshot.onQuickFlightEnd(revealFlight);
    return () => { offStart(); offEnd(); };
  }, []);
  useEffect(() => {
    let active = true, entriesChanged = false, preferencesChanged = false;
    const unsubscribe = window.easyshot.onQuickAccessChanged(value => { entriesChanged = true; setEntries(value); });
    const offPreferences = window.easyshot.onQuickAccessPreferencesChanged(value => { preferencesChanged = true; setPreferences(value); });
    const offExpand = window.easyshot.onQuickExpandRequest(() => setCollapsed(false));
    window.easyshot.toolWindowData().then(result => {
      const value = unwrap(result);
      if (active && !entriesChanged) setEntries(value.quick ?? []);
      if (active && !preferencesChanged) setPreferences(parseQuickAccessPreferences(value.quickPreferences));
    }).catch(error => { if (active) setError(String(error)); });
    const visibility = () => {
      if (document.hidden) {
        interaction.current.hover = false; interaction.current.focus = false; swipe.current = undefined;
        root.current?.querySelectorAll('video').forEach(video => video.pause());
      } else refreshFocus();
      reportActivity();
    };
    const blur = () => { interaction.current.focus = false; reportActivity(); };
    const wheel = (event: WheelEvent) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-quick-swipe]') : null;
      if (!target || !root.current?.contains(target) || interaction.current.working) return;
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY) * 1.5 && event.cancelable) event.preventDefault();
      if (wheelSwipe.current.advance(event.deltaX, event.deltaY, event.deltaMode, target.clientWidth, target.clientHeight, performance.now())) void action('dismiss', target.dataset.quickSwipe);
    };
    const element = root.current;
    element?.addEventListener('wheel', wheel, { passive: false });
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('blur', blur); window.addEventListener('focus', refreshFocus);
    refreshFocus();
    return () => {
      active = false; unsubscribe(); offPreferences(); offExpand();
      element?.removeEventListener('wheel', wheel);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('blur', blur); window.removeEventListener('focus', refreshFocus);
    };
  }, []);
  useEffect(() => { reportActivity(); }, [entries]);
  useEffect(() => {
    if (collapsed) { contentHeight.current = 0; return; }
    const listEl = list.current, footerEl = footer.current, mainEl = root.current;
    if (!listEl || !footerEl || !mainEl) return;
    let frame = 0;
    const measure = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        const cards = Array.from(listEl.children) as HTMLElement[];
        const styles = getComputedStyle(mainEl), listStyles = getComputedStyle(listEl);
        const padding = (parseFloat(styles.paddingTop) || 0) + (parseFloat(styles.paddingBottom) || 0);
        const gap = parseFloat(styles.rowGap) || 0, cardGap = parseFloat(listStyles.rowGap) || 0;
        const listHeight = cards.reduce((sum, card) => sum + card.offsetHeight, 0) + cardGap * Math.max(0, cards.length - 1);
        const height = Math.ceil(padding + listHeight + gap + footerEl.offsetHeight);
        if (!height || Math.abs(height - contentHeight.current) < 1) return;
        contentHeight.current = height;
        void window.easyshot.quickAccessResize(height).catch(() => undefined);
      });
    };
    const observer = new ResizeObserver(measure);
    for (const card of Array.from(listEl.children)) observer.observe(card);
    observer.observe(footerEl);
    measure();
    return () => { if (frame) cancelAnimationFrame(frame); observer.disconnect(); };
  }, [entries, collapsed]);
  async function action(act: QuickAccessAction, id?: string) {
    if (interaction.current.working) return;
    if (act === 'hide') { setCollapsed(true); void window.easyshot.quickAccessAction('hide').catch(error => setError(String(error))); return; }
    if (act === 'expand') { setCollapsed(false); void window.easyshot.quickAccessAction('expand').catch(error => setError(String(error))); return; }
    interaction.current.working = true; reportActivity();
    setWorking(true); setError('');
    try {
      unwrap(await window.easyshot.quickAccessAction(act, id));
      if (act === 'copy') {
        setCopiedId(id);
        clearTimeout(copiedTimer.current);
        copiedTimer.current = setTimeout(() => setCopiedId(undefined), 1400);
      }
    } catch (error) { setError(String(error)); }
    finally { interaction.current.working = false; setWorking(false); reportActivity(); }
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => { refreshFocus(); reportActivity(true); if (event.key === 'Escape' && !working) void action('clear'); };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [working]);
  if (collapsed) {
    return <main className="quick-tab"
      onPointerOver={() => { interaction.current.hover = true; reportActivity(); }}
      onPointerOut={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) { interaction.current.hover = false; reportActivity(); } }}
      onFocusCapture={refreshFocus} onBlurCapture={() => queueMicrotask(refreshFocus)}>
      <button className="quick-tab-btn" aria-label={t('展开快捷浮窗（{count} 项）', { count: entries.length })} title={t('拖动可移动位置，点击展开')}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          pillMoved.current = false;
          pillDrag.current = { pointerId: event.pointerId, x: event.screenX, y: event.screenY };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          const start = pillDrag.current;
          if (!start || start.pointerId !== event.pointerId) return;
          const dx = event.screenX - start.x, dy = event.screenY - start.y;
          // A three-pixel dead zone keeps a plain click an expand instead of a one-pixel nudge.
          if (!pillMoved.current && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
          pillMoved.current = true;
          start.x = event.screenX; start.y = event.screenY;
          void window.easyshot.quickAccessMove(dx, dy).catch(error => setError(String(error)));
        }}
        onPointerUp={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
          pillDrag.current = undefined;
        }}
        onPointerCancel={() => { pillDrag.current = undefined; }}
        onLostPointerCapture={() => { pillDrag.current = undefined; }}
        onClick={() => { if (pillMoved.current) { pillMoved.current = false; return; } void action('expand'); }}>
        <span className="quick-tab-thumbs" aria-hidden="true">
          {entries.slice(0, 3).map(e => <img key={e.id} src={e.thumbnail} alt="" />)}
        </span>
        <CaretUp size={13} aria-hidden="true" />
      </button>
    </main>;
  }
  return <main className="quick-window" ref={root}
    onPointerOver={event => { interaction.current.hover = true; reportActivity(event.buttons === 0); }}
    onPointerOut={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) { interaction.current.hover = false; reportActivity(); } }}
    onPointerMove={event => { if (event.buttons === 0) reportActivity(true); }}
    onFocusCapture={refreshFocus} onBlurCapture={() => queueMicrotask(refreshFocus)}
    onPlayCapture={() => reportActivity()} onPauseCapture={() => reportActivity()} onEndedCapture={() => reportActivity()}>
    <div className="quick-list" ref={list}>{entries.map(entry => <article className="quick-card" key={entry.id} aria-label={entry.name} tabIndex={entry.kind === 'image' ? 0 : undefined}
      onKeyDown={event => {
        if (event.target !== event.currentTarget || entry.kind !== 'image') return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        void action('copy', entry.id);
      }}>
      <div className="quick-card-media" data-kind={entry.kind} data-quick-id={entry.id} data-flying={flyingIds.includes(entry.id) ? 'true' : undefined} data-quick-swipe={preferences.swipeToDismiss ? entry.id : undefined}
        onPointerDown={event => {
          clickGuard.current = false;
          if (!preferences.swipeToDismiss || working || !event.isPrimary || event.button !== 0) return;
          swipe.current = { id: entry.id, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerUp={event => {
          const start = swipe.current; swipe.current = undefined;
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
          if (start?.id !== entry.id || start.pointerId !== event.pointerId) return;
          if (Math.abs(event.clientX - start.x) >= 8 || Math.abs(event.clientY - start.y) >= 8) clickGuard.current = true;
          if (quickSwipeDismisses(event.clientX - start.x, event.clientY - start.y, event.currentTarget.clientWidth)) void action('dismiss', entry.id);
        }}
        onClick={event => {
          if (working || entry.kind !== 'image') return;
          if (clickGuard.current) { clickGuard.current = false; return; }
          if (!(event.target instanceof Element) || event.target.closest('button')) return;
          void action('copy', entry.id);
        }}
        onPointerCancel={() => { swipe.current = undefined; }} onLostPointerCapture={() => { swipe.current = undefined; }}>
        {entry.kind === 'recording'
          ? <QuickRecordingPreview entry={entry} working={working} drag={() => void action('drag', entry.id)} onError={setError} />
          : <img src={entry.thumbnail} alt={entry.name} draggable={!working} onDragStart={event => { event.preventDefault(); clickGuard.current = true; if (!working) void action('drag', entry.id); }} />}
        <div className="quick-card-overlay" onClick={event => event.stopPropagation()}>
          {(() => {
            const available = entry.kind === 'recording' ? preferences.actions.filter(value => value !== 'pin') : preferences.actions;
            const button = (panelAction: QuickAccessPreferences['actions'][number], corner: string) => {
              if (!available.includes(panelAction)) return null;
              const meta = panelAction === 'edit'
                ? { icon: PencilSimple, label: entry.kind === 'recording' ? t('打开录屏编辑') : t('编辑图片'), title: t('编辑') }
                : panelAction === 'copy'
                  ? { icon: Copy, label: entry.kind === 'recording' ? t('复制录屏文件') : t('复制图片'), title: t('复制') }
                  : panelAction === 'save'
                    ? { icon: FloppyDisk, label: entry.kind === 'recording' ? t('保存原始 WebM') : t('保存 PNG'), title: t('保存') }
                    : { icon: PushPin, label: t('置顶贴图'), title: t('贴图') };
              const Icon = meta.icon;
              return <button key={panelAction} className={`quick-action quick-action-${corner}`} aria-label={meta.label} title={meta.title} disabled={working || (panelAction === 'copy' && entry.kind === 'recording' && !canCopyRecording)} onClick={() => void action(panelAction, entry.id)}><Icon size={panelAction === 'copy' ? 13 : 14} aria-hidden="true" />{panelAction === 'copy' && <span>{meta.title}</span>}</button>;
            };
            // card: dismiss top-left, pin top-right, edit bottom-left, save bottom-right, copy across the middle.
            return <>
              <button className="quick-action quick-action-tl" aria-label={t('移出')} title={t('移出')} disabled={working} onClick={() => void action('dismiss', entry.id)}><X size={14} aria-hidden="true" /></button>
              {button('pin', 'tr')}{button('edit', 'bl')}{button('save', 'br')}{button('copy', 'center')}
            </>;
          })()}
        </div>
        {copiedId === entry.id && <span className="quick-card-copied" aria-hidden="true">{t('已复制')}</span>}
      </div>
    </article>)}</div>
    <div className="quick-footer-bar" ref={footer}>
      <div className="quick-window-drag" />
      {error && <span className="quick-inline-notice error" role="alert" title={error}>{error}</span>}
      <div className="quick-footer-actions">
        <button aria-label={t('临时折叠浮窗')} title={t('折叠（下次截图时自动展开）')} disabled={working} onClick={() => void action('hide')}><CaretUp size={13} style={{ transform: 'rotate(180deg)' }} aria-hidden="true" /></button>
        <button aria-label={t('清空快捷浮窗')} title={t('移出全部（Esc）')} disabled={working} onClick={() => void action('clear')}><X size={13} aria-hidden="true" /></button>
      </div>
    </div>
  </main>;
}

function FlightWindow({ data }: { data: ToolWindowData }) {
  const shot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const flight = data.flight, element = shot.current;
    if (!flight) return;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      void window.easyshot.quickFlightFinished(flight.token).catch(() => undefined);
    };
    const animate = () => {
      if (done) return;
      if (!element || matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return; }
      element.style.left = `${flight.from.x}px`; element.style.top = `${flight.from.y}px`;
      element.style.width = `${flight.from.width}px`; element.style.height = `${flight.from.height}px`;
      const geometry = element.animate([
        { left: `${flight.from.x}px`, top: `${flight.from.y}px`, width: `${flight.from.width}px`, height: `${flight.from.height}px`, borderRadius: '3px' },
        { left: `${flight.to.x}px`, top: `${flight.to.y}px`, width: `${flight.to.width}px`, height: `${flight.to.height}px`, borderRadius: '10px' },
      ], { duration: flight.durationMs, easing: 'cubic-bezier(.2,.7,.25,1)', fill: 'forwards' });
      void element.animate([
        { transform: 'translateY(0) rotate(0deg) scale(1)' },
        { transform: 'translateY(-30px) rotate(1.4deg) scale(1.02)', offset: .38 },
        { transform: 'translateY(-7px) rotate(.3deg) scale(1)', offset: .78 },
        { transform: 'translateY(0) rotate(0deg) scale(1)' },
      ], { duration: flight.durationMs, easing: 'ease-in-out', fill: 'forwards' });
      void element.animate([
        { opacity: 1, boxShadow: '0 14px 34px rgba(4, 20, 17, .3)' },
        { opacity: 1, boxShadow: '0 26px 60px rgba(4, 20, 17, .38)', offset: .55 },
        { opacity: 0, boxShadow: '0 8px 20px rgba(4, 20, 17, .22)' },
      ], { duration: flight.durationMs, easing: 'ease-out', fill: 'forwards' });
      geometry.finished.then(finish, finish);
      timer = setTimeout(finish, flight.durationMs + 250);
    };
    // The main process shows the window only after this resolves, so the first visible frame is the animation.
    let timer: ReturnType<typeof setTimeout> | undefined;
    void window.easyshot.quickFlightReady(flight.token).then(unwrap).then(animate).catch(finish);
    return () => { if (timer) clearTimeout(timer); };
  }, []);
  if (!data.flight) return null;
  return <main className="flight-stage" aria-hidden="true">
    <div className="flight-shot" ref={shot}><img src={data.flight.image} alt="" draggable={false} /></div>
  </main>;
}

function QuickRecordingPreview({ entry, working, drag, onError }: { entry: QuickAccessRecordingEntry; working: boolean; drag: () => void; onError: (message: string) => void }) {
  const playback = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = playback.current;
    const pause = () => { if (document.hidden) video?.pause(); };
    document.addEventListener('visibilitychange', pause);
    return () => {
      document.removeEventListener('visibilitychange', pause);
      if (video) { video.pause(); video.removeAttribute('src'); video.load(); }
    };
  }, [entry.recordingId]);
  return <video ref={playback} className="quick-recording-preview" src={`easyshot-media://quick/${entry.recordingId}`} controls preload="metadata"
    aria-label={t('浮窗录屏预览 {id}', { id: entry.recordingId })} draggable={!working}
    onDragStart={event => { event.preventDefault(); if (!working) drag(); }}
    onError={() => onError(t('无法播放录屏副本，请检查临时文件是否仍在，或另存 WebM 后使用支持该格式的播放器。'))} />;
}

function ScrollWindow({ data }: { data: ToolWindowData }) {
  const [progress, setProgress] = useState<ScrollProgress | undefined>(data.scroll);
  // The live viewport, straight from the capture stream. It moves with the page even while the
  // matcher is still looking for an overlap, so the panel never looks frozen mid-scroll.
  const [live, setLive] = useState('');
  const liveUrl = useRef('');
  const liveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  useEffect(() => {
    let active = true, updated = false;
    const dropLive = () => {
      if (liveTimer.current) clearTimeout(liveTimer.current);
      liveTimer.current = undefined;
      const previous = liveUrl.current;
      liveUrl.current = '';
      setLive('');
      if (previous) setTimeout(() => URL.revokeObjectURL(previous), 1000);
    };
    const unsubscribes = [
      window.easyshot.onAutoScrollProgress(value => { updated = true; setProgress(value); }),
      window.easyshot.onScrollLive(frame => {
        const next = URL.createObjectURL(new Blob([frame.pixels], { type: 'image/jpeg' }));
        const previous = liveUrl.current;
        liveUrl.current = next;
        setLive(next);
        // The <img> needs the URL for at least one frame; revoking it synchronously can leave a blank.
        if (previous) setTimeout(() => URL.revokeObjectURL(previous), 1000);
        // A page that stopped moving falls back to the stitched image instead of a frozen viewport.
        if (liveTimer.current) clearTimeout(liveTimer.current);
        liveTimer.current = setTimeout(dropLive, 1200);
      }),
    ];
    window.easyshot.toolWindowData().then(result => {
      const value = unwrap(result);
      if (active && !updated && value.scroll) setProgress(value.scroll);
    }).catch(error => { if (active) setError(String(error)); });
    return () => {
      active = false;
      if (liveTimer.current) clearTimeout(liveTimer.current);
      for (const unsubscribe of unsubscribes) unsubscribe();
      if (liveUrl.current) URL.revokeObjectURL(liveUrl.current);
    };
  }, []);
  async function stop(action: ScrollControlAction) {
    if (working) return;
    setWorking(true);
    try { unwrap(await window.easyshot.scrollMonitorAction(action)); }
    catch (error) { setError(String(error)); setWorking(false); }
  }
  return <main className="scroll-monitor">
    <button type="button" className="scroll-monitor-finish" aria-label={t('完成并编辑')} disabled={working || !progress} onClick={() => void stop('finish')}>
      {(live || progress) && <span className="scroll-monitor-preview">
        {/* The stitched image stays mounted underneath: the live viewport is a moving overlay, and
            dropping the stitched image for a second would reset its scroll position. */}
        {progress && <img src={progress.dataUrl} alt={t('长截图实时预览')} draggable={false}
          onLoad={event => { const preview = event.currentTarget.parentElement; if (preview) preview.scrollTop = preview.scrollHeight; }} />}
        {live && <img className={progress ? 'scroll-monitor-live' : undefined} src={live} alt={t('滚动画面实时预览')} draggable={false} />}
      </span>}
    </button>
    {error && <p role="alert">{error}</p>}
  </main>;
}

// The overlay freezes the screen and reads pixels from a natural-size copy, so the swatch, the hex
// and the clipboard all agree no matter how the window is scaled.
function ColorPickerWindow({ data }: { data: ToolWindowData }) {
  const [cursor, setCursor] = useState<Point>();
  const [hex, setHex] = useState('#000000');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const palette = useRef<HTMLCanvasElement | undefined>(undefined);
  const lens = useRef<HTMLCanvasElement>(null);

  function prepare(image: HTMLImageElement) {
    const canvas = palette.current ?? document.createElement('canvas');
    canvas.width = data.imageWidth; canvas.height = data.imageHeight;
    const context = canvas.getContext('2d');
    if (!context) { setError(t('无法读取屏幕像素，请取消后重试')); return; }
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    palette.current = canvas;
  }

  const origin = useRef<Point | undefined>(undefined);

  function paintLens() {
    const canvas = palette.current, target = lens.current, context = target?.getContext('2d'), from = origin.current;
    if (!canvas || !target || !context || !from) return;
    context.fillStyle = '#10271f'; context.fillRect(0, 0, target.width, target.height);
    context.imageSmoothingEnabled = false;
    context.drawImage(canvas, from.x, from.y, 11, 11, 0, 0, target.width, target.height);
  }

  function sample(x: number, y: number) {
    const canvas = palette.current, context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    const px = Math.min(data.imageWidth - 1, Math.max(0, Math.floor(x / data.width * data.imageWidth)));
    const py = Math.min(data.imageHeight - 1, Math.max(0, Math.floor(y / data.height * data.imageHeight)));
    const pixel = context.getImageData(px, py, 1, 1).data;
    setHex(`#${[pixel[0], pixel[1], pixel[2]].map(value => value.toString(16).padStart(2, '0')).join('')}`);
    origin.current = { x: px - 5, y: py - 5 };
    paintLens();
  }

  async function pick(event: PointerEvent<HTMLElement>) {
    if (working) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    setWorking(true); setError('');
    try {
      unwrap(await window.easyshot.pickColorAt((event.clientX - bounds.left) / data.width, (event.clientY - bounds.top) / data.height));
      setCopied(true);
    } catch (caught) { setError(String(caught)); setWorking(false); }
  }

  async function cancel() {
    try { unwrap(await window.easyshot.cancelColorPick()); }
    catch (caught) { setError(String(caught)); }
  }

  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !working) { event.preventDefault(); void cancel(); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  // The lens canvas only exists once the pointer has moved, so repaint after every render.
  useEffect(() => { paintLens(); });

  const lensLeft = cursor && Math.max(8, Math.min(data.width - 118, cursor.x + 28));
  // Near the top edge the lens flips below the pointer, and the chip follows it instead of overlapping.
  const below = Boolean(cursor && cursor.y < 150);
  const lensTop = cursor && (below ? cursor.y + 28 : cursor.y - 130);
  const chipTop = cursor && Math.max(8, Math.min(data.height - 56, below ? cursor.y + 150 : cursor.y + 28));
  return <main className="color-window" onPointerMove={event => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(data.width, event.clientX - bounds.left));
    const y = Math.max(0, Math.min(data.height, event.clientY - bounds.top));
    setCursor({ x, y }); sample(x, y);
  }} onPointerLeave={() => setCursor(undefined)} onPointerDown={event => void pick(event)}>
    <img className="color-snapshot" src={data.dataUrl} alt="" draggable={false} onLoad={event => prepare(event.currentTarget)} onError={() => setError(t('无法加载屏幕快照，请取消后重试'))} />
    {cursor && <>
      <span className="color-crosshair-h" style={{ top: cursor.y }} />
      <span className="color-crosshair-v" style={{ left: cursor.x }} />
      <span className="color-lens" style={{ left: lensLeft, top: lensTop }}><canvas ref={lens} width={108} height={108} /></span>
      <span className="color-chip" style={{ left: Math.max(8, Math.min(data.width - 236, cursor.x + 28)), top: chipTop }}>
        <span className="color-swatch" style={{ background: hex }} /><strong>{hex}</strong><span>{copied ? t('已复制到剪贴板') : t('点击复制 · Esc 取消')}</span>
      </span>
    </>}
    {!cursor && !error && <p className="color-hint">{t('移动鼠标选取颜色，点击复制，Esc 取消')}</p>}
    {error && <p className="color-error" role="alert">{error}</p>}
  </main>;
}

function RegionWindow({ data }: { data: ToolWindowData }) {
  const [rect, setRect] = useState<Rect | undefined>(data.recordingMode === 'screen' ? { x: 0, y: 0, width: data.width, height: data.height } : undefined);
  const [windowId, setWindowId] = useState<string>();
  const [aspect, setAspect] = useState<CaptureAspect>(data.aspect ?? 'free');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [cursor, setCursor] = useState<Point>();
  const [lens, setLens] = useState(false), [guides, setGuides] = useState(true);
  const [precision, setPrecision] = useState(false);
  const [snapshotReady, setSnapshotReady] = useState(false);
  // The overlay opens on the lossless frame, so the magnifier and the pixel readouts are live at once.
  const [source] = useState(data.dataUrl);
  const snapshot = useRef<HTMLImageElement>(null);
  const start = useRef<Point | null>(null);
  const picked = useRef<CaptureWindowTarget | undefined>(undefined);
  const freeSelection = !data.recordingMode || data.recordingMode === 'region';
  const screenshot = !data.recording && !data.recordingMode;
  const immediateWindowPick = data.recordingMode === 'window' && data.windowPickImmediate === true;
  const fallback: Rect = { x: 0, y: 0, width: Math.min(400, data.width), height: Math.min(300, data.height) };
  async function finish(target?: Rect, targetWindowId?: string) {
    const value = target ?? rect;
    if (!value || working) return;
    setWorking(true); setError('');
    try { unwrap(await window.easyshot.selectRegion(value, aspect, targetWindowId ?? windowId)); }
    catch (error) { setError(String(error)); setWorking(false); }
  }
  async function cancel() {
    try { unwrap(await window.easyshot.cancelRegion()); }
    catch (error) { setError(String(error)); }
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); void cancel(); }
      if (event.key === 'Enter') { event.preventDefault(); void finish(); }
      if (rect && (!data.recordingMode || data.recordingMode === 'region') && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) && !(event.target instanceof HTMLInputElement)) {
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        setRect(value => value && ({ ...value, x: Math.max(0, Math.min(data.width - value.width, value.x + (event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0))), y: Math.max(0, Math.min(data.height - value.height, value.y + (event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0))) }));
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  function point(event: PointerEvent): Point {
    const bounds = event.currentTarget.getBoundingClientRect();
    return snapRegionPoint(regionPointerPoint({ x: event.clientX, y: event.clientY }, bounds, data), data.snapTargets ?? []);
  }
  function targetAt(local: Point) {
    return data.snapTargets?.find(target => local.x >= target.rect.x && local.x <= target.rect.x + target.rect.width && local.y >= target.rect.y && local.y <= target.rect.y + target.rect.height);
  }
  let dimensions = '';
  let outline = rect;
  if (rect) {
    try {
      const pixels = captureRegionPixels(rect, data, { width: data.imageWidth, height: data.imageHeight }, aspect);
      dimensions = `${pixels.width} × ${pixels.height} px`;
      outline = { x: pixels.x / data.imageWidth * data.width, y: pixels.y / data.imageHeight * data.height, width: pixels.width / data.imageWidth * data.width, height: pixels.height / data.imageHeight * data.height };
    }
    catch { dimensions = t('请调整选区范围'); }
  }
  return <main className="region-window" aria-label={screenshot ? t('截图区域选择') : undefined} onPointerDown={event => {
    if (event.button !== 0 || working) return;
    if (data.recordingMode === 'screen') { if (data.recordingToolbar) void finish(); return; }
    if (data.recordingMode === 'window') {
      const local = regionPointerPoint({ x: event.clientX, y: event.clientY }, event.currentTarget.getBoundingClientRect(), data);
      const target = targetAt(local);
      if (immediateWindowPick) {
        // A press only marks the origin: a click still picks the whole window, while a drag frames the
        // content inside it, so the scrolling area is chosen in one gesture instead of two overlays.
        start.current = local; picked.current = target; setCursor(local);
        if (target) { setRect(target.rect); setWindowId(target.id); }
        event.currentTarget.setPointerCapture(event.pointerId);
        return;
      }
      if (target) { setRect(target.rect); setWindowId(target.id); }
      return;
    }
    start.current = point(event); setCursor(start.current); event.currentTarget.setPointerCapture(event.pointerId); setRect(undefined);
  }} onPointerMove={event => {
    if (working) return;
    if (data.recordingMode === 'window' && data.recordingToolbar) {
      const local = regionPointerPoint({ x: event.clientX, y: event.clientY }, event.currentTarget.getBoundingClientRect(), data);
      const hovered = targetAt(local);
      setRect(hovered?.rect); setWindowId(hovered?.id);
      return;
    }
    if (immediateWindowPick) {
      const local = point(event), origin = start.current, target = targetAt(local) ?? picked.current;
      setCursor(local);
      if (origin && target) {
        const box = clipRect(normalizeRect(origin, local, data.width, data.height), target.rect);
        setRect(box.width >= 4 || box.height >= 4 ? box : target.rect);
      } else setRect(target?.rect);
      return;
    }
    if (!freeSelection) return;
    const current = point(event); setCursor(current);
    if (start.current) setRect(normalizeRect(start.current, current, data.width, data.height));
  }}
    onPointerUp={event => {
      if (immediateWindowPick) {
        const origin = start.current, target = picked.current;
        start.current = null; picked.current = undefined;
        if (!origin || !target) return;
        const box = clipRect(normalizeRect(origin, point(event), data.width, data.height), target.rect);
        setWindowId(target.id);
        if (box.width < 4 || box.height < 4) { setRect(target.rect); void finish({ ...target.rect }, target.id); return; }
        setRect(box); void finish(box, target.id);
        return;
      }
      if (!start.current) return;
      const current = point(event), next = normalizeRect(start.current, current, data.width, data.height);
      setRect(next); setCursor(current); start.current = null;
      if ((!data.recordingMode || data.recordingToolbar) && next.width >= 1 && next.height >= 1) void finish(next);
    }}
    onPointerCancel={() => { start.current = null; picked.current = undefined; setCursor(undefined); }}
    onLostPointerCapture={() => { start.current = null; picked.current = undefined; }}
    onPointerLeave={() => setCursor(undefined)}>
    <img ref={snapshot} className="region-snapshot" src={source} alt="" draggable={false}
      onLoad={event => {
        if (event.currentTarget.naturalWidth !== data.imageWidth || event.currentTarget.naturalHeight !== data.imageHeight) {
          setSnapshotReady(false); setError(t('屏幕快照尺寸不匹配，无法精确采样，请取消后重新框选'));
        } else { perf('snapshot-loaded'); setSnapshotReady(true); }
      }}
      onError={() => { setSnapshotReady(false); setError(t('无法加载屏幕快照，请取消后重新框选')); }} />
    {outline ? <div className="region-selection" style={{ left: outline.x, top: outline.y, width: outline.width, height: outline.height }}><span>{dimensions}</span></div> : <div className="region-shade" />}
    {data.promptTitle && <div className="region-prompt" aria-live="polite"><strong>{data.promptTitle}</strong>{data.promptHint && <span>{data.promptHint}</span>}</div>}
    {freeSelection && data.recordingMode === 'region' && cursor && !working && (lens || guides) && <RegionPrecision point={cursor} data={data} snapshot={snapshotReady ? snapshot.current : null} lens={lens} guides={guides} />}
    {error && (screenshot || immediateWindowPick || data.recordingToolbar) && <p className="region-screenshot-error" role="alert">{error}</p>}
    {!screenshot && !immediateWindowPick && !data.recordingToolbar && <section className="region-bar" data-controls onPointerDown={event => event.stopPropagation()}
      onPointerMove={event => { event.stopPropagation(); setCursor(undefined); }} onPointerEnter={() => setCursor(undefined)}>
      <p className="region-bar-status" role="status">{[data.recordingLabel, dimensions === t('请调整选区范围') ? dimensions : !rect ? (data.recordingMode === 'window' ? t('尚未选择窗口') : freeSelection ? t('拖动选择范围') : t('在画面中确认目标')) : ''].filter(Boolean).join(' · ')}</p>
      <div className="region-hud">
        <h1>{data.recordingMode === 'screen' ? t('录制屏幕') : data.recordingMode === 'window' ? t('录制窗口') : data.recording ? t('录屏区域') : t('截图选区')}</h1>
        {freeSelection && <div className="region-hud-dims"><input aria-label={t('区域宽度')} type="number" min={1} value={Math.round((rect ?? fallback).width)} disabled={working} onChange={event => setRect(value => ({ ...(value ?? fallback), width: Number(event.target.value) }))} /><span>×</span><input aria-label={t('区域高度')} type="number" min={1} value={Math.round((rect ?? fallback).height)} disabled={working} onChange={event => setRect(value => ({ ...(value ?? fallback), height: Number(event.target.value) }))} /></div>}
        {(freeSelection || data.snapTargets?.length) && <span className="region-hud-divider" aria-hidden="true" />}
        {freeSelection && <label className="region-hud-cell"><input type="checkbox" aria-label={t('显示像素放大镜')} checked={lens} disabled={working} onChange={event => setLens(event.currentTarget.checked)} /><MagnifyingGlass size={17} aria-hidden="true" /><span>{t('放大镜')}</span></label>}
        {freeSelection && <label className="region-hud-cell"><input type="checkbox" aria-label={t('显示辅助十字线')} checked={guides} disabled={working} onChange={event => setGuides(event.currentTarget.checked)} /><Crosshair size={17} aria-hidden="true" /><span>{t('十字线')}</span></label>}
        {freeSelection && <button type="button" className="region-hud-cell" aria-expanded={precision} disabled={working} onClick={() => setPrecision(value => !value)}><SlidersHorizontal size={17} aria-hidden="true" /><span>{t('精确')}</span></button>}
        {freeSelection && <button type="button" className="region-hud-cell" aria-label={t('选择中央区域')} disabled={working} onClick={() => setRect({ x: Math.round(data.width * 0.2), y: Math.round(data.height * 0.2), width: Math.floor(data.width * 0.6), height: Math.floor(data.height * 0.6) })}><FrameCorners size={17} aria-hidden="true" /><span>{t('居中')}</span></button>}
        {Boolean(data.snapTargets?.length) && <button type="button" className="region-hud-cell" aria-expanded={precision && !freeSelection} disabled={working} onClick={() => setPrecision(value => !value)}><AppWindow size={17} aria-hidden="true" /><span>{t('窗口#列表')}</span></button>}
        <InfoTip label={t('框选说明')}>
          <span>{data.recordingMode === 'screen' ? t('在要录制的屏幕上点击“使用此屏幕”。此时尚未开始录制。') : data.recordingMode === 'window' ? t('点击画面中的目标窗口，或从“窗口”列表选择，然后确认。此时尚未开始录制。') : data.recording ? t('拖动选择录制范围后确认，仅选择范围，不保存截图。') : t('松开鼠标即完成截图，也可以先输入精确数值再用 Enter 或下方按钮截取。')}</span>
          <span>{t('方向键移动选区（Shift 加速）· Enter 确认 · Esc 取消。')}</span>
          {aspect !== 'free' && <span>{t('比例按实际截图像素精确约束；从选框左上角向内取整，不扩大到框外。')}</span>}
          {Boolean(data.snapTargets?.length) && <span>{t('拖动端点在窗口边缘 8 个逻辑像素内吸附；跨屏窗口只选择当前屏幕部分。')}</span>}
        </InfoTip>
      </div>
      {precision && (freeSelection || data.snapTargets?.length) && <div className="region-precision-panel">
        {/* A free drag ends on fractional logical pixels; the fields read whole pixels like the badge, while the capture still floors/ceils the true rect. */}
        {freeSelection && <div className="region-inputs">{(['x', 'y'] as const).map((key, index) => <label key={key}>{['X', 'Y'][index]}<input aria-label={[t('区域 X'), t('区域 Y')][index]} type="number" min={0} value={Math.round((rect ?? fallback)[key])} disabled={working} onChange={event => setRect(value => ({ ...(value ?? fallback), [key]: Number(event.target.value) }))} /></label>)}</div>}
        {freeSelection && <label className="region-bar-select">{t('选区比例')}<select aria-label={t('选区比例')} value={aspect} disabled={working} onChange={event => setAspect(event.target.value as CaptureAspect)}>{captureAspects.map(preset => <option key={preset.value} value={preset.value}>{t(preset.label)}</option>)}</select></label>}
        {Boolean(data.snapTargets?.length) && <label className="region-bar-select">{t('窗口边界')}<select aria-label={data.recordingMode === 'window' ? t('选择录制窗口') : t('选择窗口边界')} defaultValue="" disabled={working} onChange={event => { const target = data.snapTargets?.find(candidate => candidate.id === event.target.value); if (target) { setRect({ ...target.rect }); if (data.recordingMode === 'window') { setWindowId(target.id); if (immediateWindowPick) void finish({ ...target.rect }, target.id); } } }}><option value="">{t('选择窗口…')}</option>{data.snapTargets?.map(target => <option key={target.id} value={target.id}>{target.name}</option>)}</select></label>}
      </div>}
      <div className="region-actions">
        <button className="region-action ghost" disabled={working} onClick={() => void cancel()}>{data.recording ? t('取消选择') : t('取消截图')}</button>
        {!immediateWindowPick && <button className="region-action primary" disabled={!rect || working || rect.width < 1 || rect.height < 1 || (data.recordingMode === 'window' && !windowId)} onClick={() => void finish()}><span>{data.recordingMode === 'screen' ? t('使用此屏幕') : data.recordingMode === 'window' ? t('使用此窗口') : data.recording ? t('使用此区域') : t('截取选区')}</span><kbd aria-hidden="true">↵</kbd></button>}
      </div>
      {error && <p role="alert">{error}</p>}
    </section>}
  </main>;
}

function PinWindow({ data }: { data: ToolWindowData }) {
  const [state, setState] = useState<PinActionResult>(data.pinState ?? { topmost: true, opacity: 1, locked: false, revealed: false });
  const toolbar = useRef<HTMLElement>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  async function action(action: PinAction, value?: number | boolean) {
    setWorking(true); setError(''); setMessage('');
    try {
      const result = unwrap(await window.easyshot.pinAction(action, value)); setState(result);
      if (action === 'copy') setMessage(t('已复制贴图到系统剪贴板'));
      if (result.saved) setMessage(t('已保存：{path}', { path: result.saved }));
    } catch (error) { setError(String(error)); }
    finally { setWorking(false); }
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !working) void action('close'); };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [working]);
  useEffect(() => window.easyshot.onPinStateChanged(value => setState(value)), []);
  const through = state.locked && state.opacity <= 0.25;
  useEffect(() => {
    if (!through) return;
    let inside = false;
    const reveal = (value: boolean) => { void window.easyshot.pinAction('reveal', value).catch(() => undefined); };
    const move = (event: MouseEvent) => {
      const bar = toolbar.current?.getBoundingClientRect();
      const hovering = !!bar && event.clientY >= bar.top && event.clientY <= bar.bottom;
      if (hovering === inside) return;
      inside = hovering;
      reveal(hovering);
    };
    const leave = () => { if (!inside) return; inside = false; reveal(false); };
    document.addEventListener('mousemove', move);
    document.documentElement.addEventListener('mouseleave', leave);
    return () => { document.removeEventListener('mousemove', move); document.documentElement.removeEventListener('mouseleave', leave); };
  }, [through]);
  return <main className={`pin-window${state.locked ? ' locked' : ''}`}>
    <header className="pin-toolbar" ref={toolbar}><span className="pin-drag" title={state.locked ? t('位置与尺寸已锁定') : t('拖动移动贴图')}>{state.locked ? t('已锁定') : 'EasyShot'}</span>
      <button aria-label={state.locked ? t('解锁贴图') : t('锁定贴图')} title={state.locked ? t('解锁位置和尺寸') : t('锁定位置和尺寸（最低透明度时穿透，悬停工具栏可操作）')} aria-pressed={state.locked} disabled={working} onClick={() => void action('set-lock', !state.locked)}>{state.locked ? <LockSimple size={17} aria-hidden="true" /> : <LockSimpleOpen size={17} aria-hidden="true" />}</button>
      <button aria-label={state.topmost ? t('取消置顶') : t('启用置顶')} aria-pressed={state.topmost} disabled={working} onClick={() => void action('toggle-top')}><PushPin size={17} /></button>
      <button aria-label={t('复制贴图')} title={t('复制贴图')} disabled={working} onClick={() => void action('copy')}><Copy size={17} /></button>
      <button aria-label={t('保存贴图')} title={t('保存 PNG')} disabled={working} onClick={() => void action('save')}><FloppyDisk size={17} /></button>
      <button aria-label={t('编辑贴图')} title={t('在主窗口编辑')} disabled={working} onClick={() => void action('edit')}><PencilSimple size={17} /></button>
      <button aria-label={t('关闭贴图')} title={t('关闭贴图 (Esc)')} disabled={working} onClick={() => void action('close')}><X size={17} /></button>
    </header>
    <div className="pin-image"><img src={data.dataUrl} alt={t('置顶截图')} draggable={false} /></div>
    <footer className="pin-settings"><label>{t('透明度')}<input aria-label={t('贴图透明度')} type="range" min="0.25" max="1" step="0.05" value={state.opacity} disabled={working} onChange={event => void action('opacity', Number(event.target.value))} /></label><select aria-label={t('贴图缩放')} title={state.locked ? t('贴图已锁定，解锁后可调整缩放') : t('调整贴图大小')} defaultValue="1" disabled={working || state.locked} onChange={event => void action('zoom', Number(event.target.value))}><option value="0.5">50%</option><option value="1">{t('适应屏幕')}</option><option value="1.5">150%</option></select></footer>
    {error && <p className="pin-notice" role="alert">{error}</p>}{message && <p className="pin-notice" role="status">{message}</p>}
    {!error && !message && through && <p className="pin-notice" role="status">{state.revealed ? t('贴图已临时显示，移开鼠标后恢复穿透。') : t('鼠标已可穿透贴图。将鼠标移到顶部工具栏可临时显示并操作；也可从托盘「{menu} → {unlock}」恢复操作。', { menu: t('贴图与浮窗'), unlock: t('解锁全部贴图') })}</p>}
  </main>;
}
