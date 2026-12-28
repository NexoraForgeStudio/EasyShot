import { app, BrowserWindow, clipboard, desktopCapturer, ipcMain, nativeImage, screen, systemPreferences } from 'electron';
import { appearanceState, registerAppearanceWindow, windowBackground } from './appearance.js';
import { registerLocaleWindow } from './locale.js';
import type { IpcMainInvokeEvent, NativeImage, Display, WebContents } from 'electron';
import type { AudioCapabilities, CaptureAspect, CaptureWindow, HistoryPanelCard, HistoryPanelSnapshot, PinActionResult, QuickAccessEntry, QuickAccessImageEntry, QuickAccessPreferences, RecordingAnnotationInput, RecordingClip, RecordingControlAction, RecordingPreferences, RecordingProgress, RecordingTarget, RecordingTargetMode, RecordWindow, Rect, Result, ScrollControlAction, ScrollProgress, ToolWindowData } from '../src/shared/model.js';
import { captureRegionPixels, fitPinSize, fitScrollMonitorSize, localWindowTargets, parseCaptureOptions, regionPixels } from '../src/shared/desktop.js';
import { t } from '../src/shared/messages/index.ts';
import { QuickAccessIdleTimers, quickAccessBounds, quickDragBounds, quickFlightLayout, quickFollowBounds, quickReflowBounds, resolveWorkArea } from '../src/shared/quick-access.js';
import { historyPanelBounds, historyPanelSizes } from '../src/shared/history-panel.js';
import { defaultRecordingDrawingSettings, parseRecordingAnnotationInput, parseRecordingDrawingSettings } from '../src/shared/recording-annotation.ts';
import { recordingDimBands } from '../src/shared/recording-desktop.ts';
import type { QuickAccessStore } from './quick-access.js';
import { tagSrgb } from './png-profile.js';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { execFile } from 'node:child_process';
import { perfMark, perfRelay } from './perf.js';
import { quickLog } from './quick-log.js';
import type { RecordingLaunchOptions } from '../src/shared/model.js';
import type { ScrollLiveFrame } from './scroll-frames.js';

interface RegionFrame { display: Display; image: NativeImage; bounds?: Electron.Rectangle }
// Rect identity for work areas: the panel only needs remapping when the usable rectangle moved or resized.
const changedArea = (a: Rect, b: Rect): boolean => a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height;
interface Tool { window: BrowserWindow; image: NativeImage; data: ToolWindowData; display?: Display; pinLocked?: boolean; pinOpacity?: number; pinRevealed?: boolean; regionBatch?: number; titleKey?: string; cameraPreview?: boolean }
type QuickEntry = QuickAccessEntry & { fileId: string; sourceId: string };
export interface RegionCapture { image: NativeImage; display: Display; rect: Rect; aspect: CaptureAspect; windowId?: string }
interface Options {
  preload: string;
  renderer: string;
  save: (image: NativeImage, owner: BrowserWindow) => Promise<string | null>;
  // The card's own file already holds the exact bytes the panel was given, so a save that re-encodes
  // through NativeImage would hand the user a different file than the one dragging the card out
  // produces. This writes those bytes straight out; callers that cannot offer it keep `save`.
  saveBytes?: (bytes: Buffer, owner: BrowserWindow) => Promise<string | null>;
  copy: (image: NativeImage) => Promise<void>;
  edit: (image: NativeImage) => void;
  editCapture: (id: string) => Promise<void>;
  scrollControl?: (action: ScrollControlAction) => Promise<void>;
  recordingControl?: (action: RecordingControlAction) => void | Promise<void>;
  capture: () => void;
  recordBarPreferences: () => Promise<RecordingPreferences>;
  saveRecordBarPreferences: (value: RecordingPreferences) => Promise<RecordingPreferences>;
  recordBarAudioCapabilities: () => AudioCapabilities;
  selectRecordBarTarget: (mode: RecordingTargetMode) => Promise<RecordingTarget | null>;
  recordBarWindows: () => Promise<RecordWindow[]>;
  selectRecordBarWindow: (id: string) => Promise<RecordingTarget>;
  recordingAnnotation: (input: RecordingAnnotationInput) => void;
  record: (mode?: RecordingTargetMode, target?: RecordingTarget) => void;
  quickAccess: QuickAccessStore;
  saveRecording: (path: string, owner: BrowserWindow, preferredName?: string) => Promise<string | null>;
  copyRecording: (path: string) => Promise<void>;
  editRecording: (id: string) => Promise<void>;
  historySnapshot: () => Promise<HistoryPanelSnapshot>;
  copyHistoryImages: (ids: string[]) => Promise<number>;
  deleteHistory: (cards: HistoryPanelCard[]) => Promise<number>;
  // The panel drags real files out, so it needs the path behind a history id — not its bytes.
  historyImageFile: (id: string) => string;
  checkRecordingQuickAccess: (automatic: boolean) => void;
  quickRestoreChanged: (count: number) => void;
  checkQuickRestore: () => void;
  // Windows helper used to cancel a drag whose drop target stopped answering (see DragGuard.cs).
  dragGuard?: () => string | undefined;
}

function parseHistoryCards(value: unknown): HistoryPanelCard[] {
  if (!Array.isArray(value) || !value.length || value.length > 500) throw new Error('无效的历史条目列表');
  return value.map(card => {
    const { kind, id } = (card ?? {}) as { kind?: unknown; id?: unknown };
    if ((kind !== 'image' && kind !== 'recording') || typeof id !== 'string' || !id) throw new Error('无效的历史条目');
    return { kind, id };
  });
}

// A panel drag carries the names the user reads, because the drop target prints them; the ids alone
// would land as content hashes in the other application. The batch ceiling matches the home library.
function parseDragItems(value: unknown): { id: string; name: string }[] {
  if (!Array.isArray(value) || !value.length || value.length > 40) throw new Error('无效的拖拽图片数量，一次最多拖出 40 张截图');
  return value.map(item => {
    const { id, name } = (item ?? {}) as { id?: unknown; name?: unknown };
    if (typeof id !== 'string' || !id) throw new Error('无效的拖拽图片标识');
    return { id, name: typeof name === 'string' ? name : '' };
  });
}

export class DesktopTools {
  private options: Options;
  private tools = new Map<number, Tool>();
  private region?: { resolve: (capture: RegionCapture | null) => void; reject: (error: Error) => void };
  private color?: { resolve: (hex: string | null) => void; tool: Tool };
  private regionBatch = 0;
  private countdown?: { resolve: (elapsed: boolean) => void; timer?: ReturnType<typeof setTimeout>; recording?: boolean };
  private quickEntries: QuickEntry[] = [];
  private quickPending: Promise<unknown> = Promise.resolve();
  private quickClosed: QuickEntry[] = [];
  private quickTool?: Tool;
  private quickAnchor?: QuickAccessPreferences['anchor'];
  private recordBarTool?: Tool;

  isRecordBarSender(event: IpcMainInvokeEvent): boolean {
    return this.recordBarTool?.window.webContents === event.sender && event.senderFrame === event.sender.mainFrame;
  }
  isRecordBarCameraPreview(contents: WebContents | null): boolean {
    const tool = this.recordBarTool;
    return !!tool && !tool.window.isDestroyed() && tool.window.isVisible() && tool.cameraPreview === true && tool.window.webContents === contents;
  }
  private recordBarTarget?: { mode: RecordingTargetMode; target: RecordingTarget };
  private recordBarSession?: RecordingLaunchOptions;
  private recordBarSelecting = false;
  private historyTool?: Tool;
  private historyPinned = false;
  // Set for the length of the native drag loop: the drop target takes focus, and an unpinned panel
  // must not tear itself down from the blur that arrives while its own drag is still running.
  private historyDragging = false;
  private recordingAnnotating = false;
  private recordingDrawingSettings = { ...defaultRecordingDrawingSettings };
  private quickBounds?: Rect;
  // The work area the current panel rectangle was measured against. Whenever the displays change,
  // comparing it with the new work area is what tells a resized screen from a merely moved panel.
  private quickArea?: Rect;
  // The exact size the collapsed pill was created with. A window whose client area is smaller than
  // Windows' minimum tracking size reports back one point taller than it was asked to be, so any
  // rectangle copied out of `getBounds()` and fed back into `setBounds()` grows by that point again —
  // dragging the pill would inflate it into the full panel. While this is set the pill size is the
  // authority and the window is never resized from a measured rectangle.
  private quickPillSize?: { width: number; height: number };
  private quickTimers = new QuickAccessIdleTimers();
  private quickTimer?: ReturnType<typeof setTimeout>;
  private quickInteracting = false;
  private quickActions = 0;
  private quickActionStarted = 0;
  private quickDragPaused = false;
  private quickHides = 0;
  private quickRecording = false;
  private quickExpandedBounds?: Electron.Rectangle;
  private quickAwaitingShow = false;
  private quickGone?: number;
  private quickFlightSequence = 0;
  private quickFlights = new Map<string, { entryId: string; from: Rect; image: string; timer: ReturnType<typeof setTimeout>; tool?: Tool }>();
  private disposed = false;
  private quickHealth?: ReturnType<typeof setInterval>;
  constructor(options: Options) {
    this.options = options;
    // A drag that hands the desktop to another app, or a display that comes and goes, can leave the
    // panel present-but-invisible long after the app believes it is on screen. This cheap sweep puts
    // it back instead of waiting for the next capture.
    this.quickHealth = setInterval(() => this.healQuickAccess(), 1500);
    this.quickHealth.unref?.();
  }
  private healQuickAccess(): void {
    if (this.disposed || this.quickBlocked || !this.quickEntries.length) return;
    const tool = this.quickTool;
    if (!tool) return;
    if (tool.window.isDestroyed() || tool.window.webContents.isCrashed()) {
      quickLog(`heal:recreate crashed=${tool.window.isDestroyed() ? 'no' : 'yes'}`);
      this.quickTool = undefined;
      this.quickExpandedBounds = undefined;
      this.quickPillSize = undefined;
      void this.openQuick(nativeImage.createEmpty()).catch(error => console.error('[EasyShot:quick-heal]', error));
      return;
    }
    if (!tool.window.isVisible()) {
      quickLog('heal:show hidden');
      tool.window.setAlwaysOnTop(true, 'floating');
      tool.window.showInactive();
      return;
    }
    // A window that is "visible" but parked outside every monitor cannot be reached by the user.
    const bounds = tool.window.getBounds();
    const onScreen = screen.getAllDisplays().some(display => {
      const area = display.bounds;
      return bounds.x < area.x + area.width && bounds.x + bounds.width > area.x
        && bounds.y < area.y + area.height && bounds.y + bounds.height > area.y;
    });
    if (!onScreen) {
      quickLog(`heal:reflow off-screen ${bounds.x},${bounds.y} ${bounds.width}x${bounds.height}`);
      this.quickBounds = this.quickContentBounds(bounds);
      tool.window.setBounds(this.quickBounds);
      tool.window.showInactive();
      return;
    }
    // A collapsed panel that is bigger than its pill renders a large empty card with the pill
    // floating in the middle. Whatever resized it, put it back — the pill has no resize affordance.
    if (this.quickPillSize && (bounds.width > this.quickPillSize.width + 2 || bounds.height > this.quickPillSize.height + 2)) {
      quickLog(`heal:pill-size ${bounds.width}x${bounds.height} -> ${this.quickPillSize.width}x${this.quickPillSize.height}`);
      tool.window.setBounds({ x: bounds.x, y: bounds.y, ...this.quickPillSize });
      return;
    }
    // A full-screen VM / remote-desktop window is itself topmost, so it can sit above the panel even
    // though the panel is "always on top" — z-order inside the topmost band follows the last window
    // that was raised. Re-raising on a slow cadence keeps the panel reachable; it never touches
    // ordinary windows, which are always below a topmost one.
    tool.window.moveTop();
  }

  private from(event: IpcMainInvokeEvent, kind?: ToolWindowData['kind']): Tool {
    const tool = this.tools.get(event.sender.id);
    if (!tool || event.senderFrame !== tool.window.webContents.mainFrame || (kind && tool.data.kind !== kind)) {
      throw new Error('拒绝来自未知工具窗口的请求');
    }
    return tool;
  }

  // A closing panel can still deliver blur or visibility IPC queued before teardown; that is not an intruder.
  private quickFrom(event: IpcMainInvokeEvent): Tool | undefined {
    const id = event.sender.id;
    if (!this.tools.has(id) && (event.sender.isDestroyed() || id === this.quickGone)) return undefined;
    return this.from(event, 'quick');
  }

  private pinOpacity(tool: Tool): number {
    return tool.pinOpacity ?? tool.window.getOpacity();
  }
  private pinState(tool: Tool): PinActionResult {
    return { topmost: tool.window.isAlwaysOnTop(), opacity: this.pinOpacity(tool), locked: tool.pinLocked ?? false, revealed: tool.pinRevealed === true };
  }
  private pinThrough(tool: Tool): boolean {
    return (tool.pinLocked ?? false) && this.pinOpacity(tool) <= 0.25;
  }
  private applyPinThrough(tool: Tool): void {
    const through = this.pinThrough(tool) && !tool.pinRevealed;
    tool.window.setIgnoreMouseEvents(through, through ? { forward: true } : undefined);
  }
  private endPinReveal(tool: Tool): void {
    if (!tool.pinRevealed) return;
    tool.pinRevealed = false;
    tool.window.setOpacity(this.pinOpacity(tool));
  }
  private notifyPinState(tool: Tool): void {
    if (!tool.window.webContents.isDestroyed()) tool.window.webContents.send('easyshot:pin-state-changed', this.pinState(tool));
  }
  unlockPins(): number {
    let unlocked = 0;
    for (const tool of this.tools.values()) if (tool.data.kind === 'pin' && tool.pinLocked) {
      try { tool.window.setResizable(true); tool.window.setMovable(true); }
      catch (error) { console.error('[EasyShot:pin-unlock]', error); continue; }
      tool.pinLocked = false;
      this.endPinReveal(tool);
      this.applyPinThrough(tool);
      this.notifyPinState(tool);
      unlocked++;
    }
    return unlocked;
  }

  register(): void {
    const handle = <T>(channel: string, action: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>) => {
      ipcMain.handle(channel, async (event, ...args): Promise<Result<T>> => {
        try { return { ok: true, value: await action(event, ...args) }; }
        catch (error) {
          // A panel click can land while the app is shutting down and its main window is already gone.
          // That is a cancellation, not a tool failure, so it does not earn a stack trace in the log.
          if (!(error instanceof Error && error.name === 'CancelledError')) console.error(`[EasyShot:${channel}]`, error);
          return { ok: false, error: error instanceof Error ? error.message : '工具操作失败' };
        }
      });
    };
    handle('easyshot:tool-data', event => {
      const tool = this.from(event);
      return tool.data.kind === 'pin' ? { ...tool.data, pinState: this.pinState(tool) } : tool.data;
    });
    handle('easyshot:record-bar-action', (event, action, session) => {
      this.from(event, 'record-bar');
      if (action !== 'screen' && action !== 'window' && action !== 'region' && action !== 'camera' && action !== 'screenshot' && action !== 'more' && action !== 'close') throw new Error('无效的录制工具条操作');
      let options: RecordingLaunchOptions | undefined;
      if (session !== undefined) {
        if (!session || typeof session !== 'object' || Array.isArray(session)) throw new Error('无效的本次录制选项');
        const { cameraDevice, retainRaw, independentCursor } = session as Record<string, unknown>;
        if (typeof cameraDevice !== 'string' || cameraDevice.length > 512 || typeof retainRaw !== 'boolean' || typeof independentCursor !== 'boolean') throw new Error('无效的本次录制选项');
        if (independentCursor && (action === 'window' || !this.options.recordBarAudioCapabilities().independentCursor)) throw new Error('当前来源不支持独立光标采集');
        options = { cameraDevice, retainRaw: action === 'camera' ? false : retainRaw || independentCursor, independentCursor: action !== 'camera' && independentCursor, cameraOnly: action === 'camera' };
      }
      return this.recordBarAction(action, options);
    });
    handle('easyshot:record-bar-target', async (event, mode) => {
      const tool = this.from(event, 'record-bar');
      if (mode !== 'screen' && mode !== 'window' && mode !== 'region') throw new Error('无效的录制目标类型');
      if (this.recordBarSelecting) throw new Error('已有框选任务正在进行');
      this.recordBarSelecting = true;
      this.recordBarTarget = undefined;
      tool.window.hide();
      try {
        const target = await this.options.selectRecordBarTarget(mode);
        if (target && this.recordBarTool === tool) this.recordBarTarget = { mode, target };
        return target;
      } finally {
        this.recordBarSelecting = false;
        if (this.recordBarTool === tool && !tool.window.isDestroyed()) { tool.window.show(); tool.window.focus(); }
      }
    });
    // The window picker reads and commits without hiding the bar: a card is a direct pick, so the overlay
    // never has to open and the bar keeps its place on screen.
    handle('easyshot:record-bar-windows', event => {
      this.from(event, 'record-bar');
      return this.options.recordBarWindows();
    });
    handle('easyshot:record-bar-window', async (event, id) => {
      const tool = this.from(event, 'record-bar');
      const target = await this.options.selectRecordBarWindow(id as string);
      if (this.recordBarTool === tool) this.recordBarTarget = { mode: 'window', target };
      return target;
    });
    handle('easyshot:record-bar-resize', (event, value) => {
      const tool = this.from(event, 'record-bar');
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 88 || value > 620) throw new Error('无效的录制工具条高度');
      const bounds = tool.window.getBounds();
      const area = screen.getDisplayMatching(bounds).workArea;
      const height = Math.min(Math.round(value), area.height - 16);
      tool.window.setBounds({ ...bounds, y: Math.max(area.y, bounds.y + bounds.height - height), height });
    });
    handle('easyshot:record-bar-preferences', event => {
      this.from(event, 'record-bar');
      return this.options.recordBarPreferences();
    });
    handle('easyshot:record-bar-preferences-save', (event, value) => {
      this.from(event, 'record-bar');
      return this.options.saveRecordBarPreferences(value as RecordingPreferences);
    });
    handle('easyshot:record-bar-audio-capabilities', event => {
      this.from(event, 'record-bar');
      return this.options.recordBarAudioCapabilities();
    });
    handle('easyshot:record-bar-camera-preview', (event, enabled) => {
      const tool = this.from(event, 'record-bar');
      if (typeof enabled !== 'boolean') throw new Error('无效的摄像头预览状态');
      tool.cameraPreview = enabled;
    });
    handle('easyshot:record-bar-preview', async event => {
      const tool = this.from(event, 'record-bar');
      if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') throw new Error(t('请允许屏幕录制权限'));
      const target = this.recordBarTarget?.target;
      const display = screen.getDisplayMatching(tool.window.getBounds());
      const sources = await desktopCapturer.getSources({ types: [target?.source.kind ?? 'screen'], thumbnailSize: { width: 960, height: 600 } });
      const source = target ? sources.find(source => source.id === target.source.id)
        : sources.find(source => source.display_id === String(display.id) || source.id === `screen:${display.id}:0`)
          ?? (sources.length === 1 ? sources[0] : undefined);
      if (!source || source.thumbnail.isEmpty()) throw new Error(t('录制来源不可用'));
      let image = source.thumbnail;
      if (target?.region) {
        image = image.crop(regionPixels(target.region.rect, target.region.bounds, image.getSize()));
      }
      return { name: source.name, thumbnail: image.toDataURL() };
    });
    handle('easyshot:record-annotation-input', (event, value) => {
      const sender = this.tools.get(event.sender.id);
      if (sender?.data.kind !== 'record-annotation' && sender?.data.kind !== 'record-drawing') throw new Error('无效的实时标注窗口');
      const input = parseRecordingAnnotationInput(value);
      if (sender.data.kind === 'record-drawing' && input.phase !== 'clear' && input.phase !== 'undo') throw new Error('无效的实时标注命令');
      if (sender.data.kind === 'record-annotation' && (!this.recordingAnnotating || this.recordingDrawingSettings.tool === 'cursor')) throw new Error('实时标注未开启');
      if (input.phase === 'clear' || input.phase === 'undo') for (const tool of this.tools.values()) if (tool.data.kind === 'record-annotation') tool.window.webContents.send('easyshot:record-annotation', input);
      this.options.recordingAnnotation(input);
    });
    handle('easyshot:record-drawing-settings', (event, value) => {
      const sender = this.tools.get(event.sender.id);
      if (sender?.data.kind !== 'record-annotation' && sender?.data.kind !== 'record-drawing') throw new Error('无效的实时标注窗口');
      const settings = parseRecordingDrawingSettings(value);
      this.recordingDrawingSettings = settings;
      for (const tool of this.tools.values()) if (tool.data.kind === 'record-annotation' || tool.data.kind === 'record-drawing') {
        tool.data.recordingDrawingSettings = settings;
        if (tool.data.kind === 'record-annotation') {
          const through = !this.recordingAnnotating || settings.tool === 'cursor';
          tool.window.setIgnoreMouseEvents(through, { forward: true });
          if (through) tool.window.blur();
        }
        tool.window.webContents.send('easyshot:record-drawing-settings', settings);
      }
      if (this.recordingAnnotating) this.raiseAnnotationWindows();
      return settings;
    });
    handle('easyshot:quick-activity', (event, paused, resumeDrag) => {
      if (!this.quickFrom(event)) return;
      if (typeof paused !== 'boolean' || (resumeDrag !== undefined && typeof resumeDrag !== 'boolean')) throw new Error('无效的浮窗交互状态');
      this.quickInteracting = paused;
      if (resumeDrag) this.quickDragPaused = false;
      this.scheduleQuickExpiry();
    });
    handle('easyshot:quick-flight-measure', (event, token, value) => {
      const tool = this.quickFrom(event);
      if (!tool) return undefined;
      if (typeof token !== 'string' || !value || typeof value !== 'object') throw new Error('无效的浮窗飞入位置');
      const rect = value as Rect;
      if (![rect.x, rect.y, rect.width, rect.height].every(number => typeof number === 'number' && Number.isFinite(number))
        || rect.width < 1 || rect.height < 1) throw new Error('无效的浮窗飞入目标');
      return this.launchQuickFlight(tool, token, { x: rect.x, y: rect.y, width: rect.width, height: rect.height });
    });
    handle('easyshot:quick-flight-ready', (event, token) => {
      const tool = this.from(event, 'flight');
      if (typeof token !== 'string' || tool.data.flight?.token !== token) throw new Error('无效的飞入动画标识');
      // Shown only once the frame has painted, so the transparent window never flashes a loading page.
      if (!tool.window.isDestroyed()) tool.window.showInactive();
    });
    handle('easyshot:quick-flight-finished', (event, token) => {
      const tool = this.from(event, 'flight');
      if (typeof token !== 'string' || tool.data.flight?.token !== token) throw new Error('无效的飞入动画标识');
      this.endQuickFlight(token);
    });
    handle('easyshot:quick-resize', (event, value) => {
      const tool = this.quickFrom(event);
      if (!tool) return;
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('无效的浮窗高度');
      if (this.quickExpandedBounds) return;
      const bounds = tool.window.getBounds(), area = this.quickWorkArea(screen.getDisplayMatching(bounds));
      const height = Math.min(quickAccessBounds(this.options.quickAccess.preferences.size, area).height, Math.max(48, Math.ceil(value)));
      if (height === bounds.height) return;
      const bottom = Math.min(bounds.y + bounds.height, area.y + area.height - 8);
      const next = { ...bounds, y: Math.max(area.y + 8, bottom - height), height };
      tool.window.setBounds(next);
      this.quickBounds = next;
      this.quickArea = area;
    });
    // The collapsed pill has no native drag region — a window smaller than a title bar cannot host
    // one without stealing its only click — so the renderer reports the pointer delta. The clamp is
    // per drag step and spans every monitor the pill touches, so it can be carried from the screen a
    // screenshot was taken on back to the primary display instead of sticking to that screen's edge.
    handle('easyshot:quick-move', (event, dx, dy) => {
      const tool = this.quickFrom(event);
      if (!tool) return;
      if (typeof dx !== 'number' || typeof dy !== 'number' || !Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error('无效的浮窗位移');
      const bounds = tool.window.getBounds();
      // Never steer by the measured rectangle alone: while the panel is collapsed its reported size
      // drifts (see `quickPillSize`), and feeding that back in makes the pill swell on every step.
      const width = this.quickPillSize?.width ?? bounds.width;
      const height = this.quickPillSize?.height ?? bounds.height;
      const moved = quickDragBounds(bounds, dx, dy, width, height, screen.getAllDisplays().map(display => this.quickWorkArea(display)));
      const x = moved.x, y = moved.y;
      const grown = bounds.width > width + 2 || bounds.height > height + 2;
      if (x === bounds.x && y === bounds.y && !grown) return;
      const area = this.quickWorkArea(screen.getDisplayMatching(moved));
      // The pill is the collapsed panel's handle, so the rectangle it expands back into travels with
      // it — expanding then resumes where the pill was dropped instead of snapping to the old place.
      if (this.quickExpandedBounds) this.quickExpandedBounds = {
        ...this.quickExpandedBounds,
        x: this.quickExpandedBounds.x + x - bounds.x,
        y: this.quickExpandedBounds.y + y - bounds.y,
      };
      const next = { x, y, width, height };
      tool.window.setBounds(next);
      // While collapsed the remembered rectangle is the expanded one (see the hide action), so a
      // reopened panel is not born pill-sized.
      this.quickBounds = this.quickExpandedBounds ? { ...this.quickExpandedBounds } : next;
      this.quickArea = area;
      if (grown) quickLog(`drag:restore-size ${bounds.width}x${bounds.height} -> ${width}x${height}`);
    });
    handle('easyshot:quick-action', async (event, action, id) => {
      const tool = this.from(event, 'quick');
      if (this.quickBusy) throw new Error('请先完成当前浮窗文件操作');
      if (action === 'clear') { this.closeQuickAccess(); return; }
      if (action === 'hide') {
        this.quickExpandedBounds = tool.window.getBounds();
        const { x, y, width, height } = this.quickExpandedBounds;
        // The pill size is remembered as data, not read back from the window: a 40pt-tall frameless
        // window is thinner than Windows' minimum tracking size, so `getBounds()` always reports a
        // point more and every later move would add another one.
        this.quickPillSize = { width: Math.min(width, 120), height: 40 };
        const next = { x, y: y + height - this.quickPillSize.height, ...this.quickPillSize };
        tool.window.setBounds(next);
        // `quickBounds` keeps the panel rectangle, not the pill's: it is what the next panel opens
        // with, and a 120x40 window would then render the full panel squeezed into a pill.
        this.quickBounds = this.quickExpandedBounds;
        this.quickArea = this.quickWorkArea(screen.getDisplayMatching(next));
        return;
      }
      if (action === 'expand') {
        if (this.quickExpandedBounds) {
          // The pill may have been dragged after it collapsed — possibly onto another monitor, since a
          // drag is allowed to cross a seam — so the remembered panel is clamped back onto the work
          // area the pill actually sits on. Expanding must never push cards off the screen.
          const area = this.quickWorkArea(screen.getDisplayMatching(tool.window.getBounds()));
          const bounds = {
            ...this.quickExpandedBounds,
            x: Math.max(area.x + 8, Math.min(this.quickExpandedBounds.x, area.x + area.width - this.quickExpandedBounds.width - 8)),
            y: Math.max(area.y + 8, Math.min(this.quickExpandedBounds.y, area.y + area.height - this.quickExpandedBounds.height - 8)),
          };
          this.quickExpandedBounds = undefined;
          this.quickPillSize = undefined;
          tool.window.setBounds(bounds);
          this.quickBounds = bounds;
          this.quickArea = area;
        }
        return;
      }
      const entry = this.quickEntries.find(entry => entry.id === id);
      if (!entry) throw new Error('浮窗条目已移除或标识无效');
      if (action === 'dismiss') {
        this.quickEntries = this.quickEntries.filter(value => value !== entry);
        this.rememberQuick([entry]);
        if (!this.quickEntries.length) this.closeQuickAccess();
        else this.updateQuickAccess(tool);
        return;
      }
      if (!['copy', 'save', 'edit', 'pin', 'drag'].includes(String(action))) throw new Error('无效的浮窗操作');
      this.quickActions++; this.quickActionStarted = performance.now(); this.quickDragPaused = false; this.scheduleQuickExpiry();
      try {
        if (action === 'drag') {
          const file = entry.kind === 'recording' ? this.options.quickAccess.recordingForDrag(entry.fileId) : this.options.quickAccess.forDrag(entry.fileId);
          // A drop onto a remote-desktop / virtual-machine window goes through a virtual channel and can
          // answer very late — or never — so Windows runs the drag after answering the renderer. macOS
          // completes the drag inside the call, and the panel only learns that a drag failed if the
          // failure is still allowed to travel back as the IPC result.
          this.quickDragPaused = true; this.scheduleQuickExpiry();
          if (process.platform === 'win32') { setImmediate(() => this.startQuickDrag(tool, entry, file)); return; }
          this.startQuickDrag(tool, entry, file, true);
          return;
        }
        if (entry.kind === 'recording') {
          if (action === 'pin') throw new Error('录屏不支持图片置顶贴图，请播放预览或打开录屏编辑');
          if (action === 'edit') { await this.options.editRecording(entry.recordingId); return; }
          const path = this.options.quickAccess.recordingForDrag(entry.fileId);
          if (action === 'save') return await this.options.saveRecording(path, tool.window, entry.name);
          await this.options.copyRecording(path); return;
        }
        const bytes = await this.options.quickAccess.read(entry.fileId);
        const image = nativeImage.createFromBuffer(bytes);
        if (image.isEmpty()) throw new Error('无法读取浮窗图片');
        switch (action) {
          case 'copy': await this.options.copy(image); break;
          case 'save': return this.options.saveBytes ? await this.options.saveBytes(bytes, tool.window) : await this.options.save(image, tool.window);
          case 'edit':
            if (entry.origin === 'original') await this.options.editCapture(entry.sourceId);
            else this.options.edit(image);
            break;
          case 'pin': await this.pin(image); break;
        }
      } finally { this.quickActions--; this.scheduleQuickExpiry(); }
    });
    handle('easyshot:history-panel', async (event, action, value) => {
      const tool = this.from(event, 'history');
      if (action === 'list') return this.options.historySnapshot();
      if (action === 'copy' || action === 'delete') {
        const cards = parseHistoryCards(value);
        if (action === 'delete') return this.options.deleteHistory(cards);
        return this.options.copyHistoryImages(cards.filter(card => card.kind === 'image').map(card => card.id));
      }
      if (action === 'close') { this.closeHistoryPanel(); return; }
      if (action === 'pin') {
        if (typeof value !== 'boolean') throw new Error('无效的历史浮窗固定状态');
        this.historyPinned = value;
        return;
      }
      if (action === 'resize') {
        const size = value as { width?: unknown; height?: unknown } | undefined;
        if (!size || typeof size.width !== 'number' || typeof size.height !== 'number' || !Number.isFinite(size.width) || !Number.isFinite(size.height)) throw new Error('无效的历史浮窗尺寸');
        tool.window.setBounds(historyPanelBounds({ width: size.width, height: size.height }, screen.getDisplayMatching(tool.window.getBounds()).workArea));
        return;
      }
      if (action === 'open') {
        const card = value as { kind?: unknown; id?: unknown } | undefined;
        if (!card || (card.kind !== 'image' && card.kind !== 'recording') || typeof card.id !== 'string') throw new Error('无效的历史条目');
        this.closeHistoryPanel();
        if (card.kind === 'image') await this.options.editCapture(card.id);
        else await this.options.editRecording(card.id);
        return;
      }
      throw new Error('无效的历史浮窗操作');
    });
    // Ticked cards drag out as real files, exactly like the home library. Synchronous on purpose:
    // `startDrag` has to run while the renderer's dragstart is still on the stack, so nothing awaits.
    // On Windows the OLE loop returns only after the drop; on macOS `startDrag` returns as soon as
    // the AppKit session is created, so the window and the blur guard must outlive the handler.
    ipcMain.on('easyshot:history-panel-drag', (event, value) => {
      try {
        const tool = this.tools.get(event.sender.id);
        if (!tool || tool.data.kind !== 'history' || event.senderFrame !== tool.window.webContents.mainFrame) {
          throw new Error('拒绝来自未知页面的拖拽请求');
        }
        const items = parseDragItems(value);
        const files = this.options.quickAccess.prepareDragBatch(items.map(item => ({ source: this.options.historyImageFile(item.id), name: item.name })));
        const icon = nativeImage.createFromPath(files[0]!);
        if (icon.isEmpty()) throw new Error('无法读取拖拽图片');
        if (event.sender.isDestroyed()) throw new Error('历史浮窗已关闭');
        quickLog(`history-drag:start count=${files.length}`);
        this.historyDragging = true;
        // The guard is armed before the drag: a target that never answers — a remote desktop or VM
        // window — would otherwise leave the OLE loop holding the mouse with nothing able to cancel it.
        const guard = this.spawnDragGuard();
        try {
          event.sender.startDrag({
            file: files[0]!,
            files,
            icon: icon.resize({ width: 72, height: 72, quality: 'best' }),
          });
          event.returnValue = { ok: true };
        } finally {
          guard?.stdin?.end();
          quickLog('history-drag:end');
          if (process.platform === 'darwin') {
            // macOS has no drag-end callback for `startDrag`. Restoring now would close the panel
            // while AppKit still owns the pointer — and while the synchronous IPC reply is pending —
            // which leaves the renderer waiting forever. Give the session time to hand over focus.
            const handover = setTimeout(() => {
              this.historyDragging = false;
              this.restoreHistoryAfterDrag(tool);
            }, 1200);
            handover.unref();
          } else {
            this.historyDragging = false;
            this.restoreHistoryAfterDrag(tool);
          }
        }
      } catch (error) {
        console.error('[EasyShot:easyshot:history-panel-drag]', error);
        event.returnValue = { ok: false, error: error instanceof Error ? error.message : '无法开始拖拽' };
      }
    });
    handle('easyshot:scroll-control', async (event, action) => {
      this.from(event, 'scroll');
      if (action !== 'stop' && action !== 'cancel' && action !== 'finish') throw new Error('无效的滚动控制');
      if (!this.options.scrollControl) throw new Error('自动滚动控制未初始化');
      await this.options.scrollControl(action);
    });
    handle('easyshot:record-control', async (event, action) => {
      if (this.tools.get(event.sender.id)?.data.kind === 'record-drawing') {
        if (action !== 'annotate') throw new Error('无效的绘图控制');
      } else this.from(event, 'record-controls');
      if (action !== 'pause' && action !== 'resume' && action !== 'stop' && action !== 'cancel' && action !== 'restart'
        && action !== 'annotate' && action !== 'clear-annotations' && action !== 'show') throw new Error('无效的录制控制');
      if (!this.options.recordingControl) throw new Error('录制控制未初始化');
      await this.options.recordingControl(action);
    });
    handle('easyshot:region-select', (event, value, aspectValue, windowId) => {
      const tool = this.from(event, 'region');
      if (!this.region || !tool.display) throw new Error('截图任务已结束');
      if (windowId !== undefined && (typeof windowId !== 'string' || !tool.data.snapTargets?.some(target => target.id === windowId))) throw new Error('无效的录制窗口');
      if (tool.data.recordingMode === 'window' && !windowId) throw new Error('请选择要录制的窗口');
      const aspect = parseCaptureOptions({ aspect: aspectValue ?? tool.data.aspect }).aspect;
      const rect = captureRegionPixels(value, tool.data, tool.image.getSize(), aspect);
      const current = screen.getAllDisplays().find(d => d.id === tool.display!.id);
      if (!current || current.scaleFactor !== tool.display.scaleFactor
        || (['x', 'y', 'width', 'height'] as const).some(key => current.bounds[key] !== tool.display!.bounds[key])) {
        const error = new Error('显示器配置已变化，请重新框选');
        this.failRegion(error); throw error;
      }
      this.endRegion({ image: tool.image.crop(rect), display: tool.display, rect: { ...(value as Rect) }, aspect, ...(typeof windowId === 'string' ? { windowId } : {}) });
    });
    handle('easyshot:region-cancel', event => {
      const tool = this.from(event);
      if (tool.data.kind === 'countdown') this.endCountdown(false);
      else if (tool.data.kind === 'region') this.endRegion(null);
      else throw new Error('当前工具窗口不能取消截图');
    });
    handle('easyshot:color-pick', (event, x, y) => {
      const tool = this.from(event, 'color');
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
        throw new Error('无效的取色位置');
      }
      const { width, height } = tool.image.getSize();
      const px = Math.min(width - 1, Math.floor(x * width)), py = Math.min(height - 1, Math.floor(y * height));
      const bitmap = tool.image.toBitmap(), offset = (py * width + px) * 4;
      const hex = `#${[bitmap[offset + 2], bitmap[offset + 1], bitmap[offset]].map(value => value.toString(16).padStart(2, '0')).join('')}`;
      clipboard.writeText(hex);
      // The overlay shows the copied swatch for a beat before the window goes away.
      this.finishColorPick(hex, 450);
      return hex;
    });
    handle('easyshot:color-cancel', event => {
      this.from(event, 'color');
      this.finishColorPick(null, 0);
    });
    handle('easyshot:pin-action', async (event, action, value): Promise<PinActionResult> => {
      const tool = this.from(event, 'pin'), window = tool.window;
      let saved: string | null | undefined;
      switch (action) {
        case 'copy': await this.options.copy(tool.image); break;
        case 'save': saved = await this.options.save(tool.image, window); break;
        case 'edit': this.options.edit(tool.image); break;
        case 'close': setImmediate(() => { if (!window.isDestroyed()) window.close(); }); break;
        case 'toggle-top': window.setAlwaysOnTop(!window.isAlwaysOnTop(), 'floating'); break;
        case 'set-lock': {
          if (typeof value !== 'boolean') throw new Error('贴图锁定状态必须为布尔值');
          const movable = window.isMovable(), resizable = window.isResizable();
          try {
            window.setResizable(!value);
            window.setMovable(!value);
          } catch (error) {
            const failures: unknown[] = [error];
            try { window.setResizable(resizable); } catch (rollbackError) { failures.push(rollbackError); }
            try { window.setMovable(movable); } catch (rollbackError) { failures.push(rollbackError); }
            if (failures.length > 1) throw new AggregateError(failures, '贴图锁定操作失败，且窗口状态恢复失败；请关闭贴图后重新创建');
            throw error;
          }
          tool.pinLocked = value;
          this.endPinReveal(tool);
          this.applyPinThrough(tool);
          this.notifyPinState(tool);
          break;
        }
        case 'opacity':
          if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.25 || value > 1) throw new Error('透明度必须在 25% 至 100% 之间');
          tool.pinOpacity = value;
          tool.pinRevealed = false;
          window.setOpacity(value);
          this.applyPinThrough(tool);
          this.notifyPinState(tool); break;
        case 'reveal': {
          if (typeof value !== 'boolean') throw new Error('贴图悬停状态必须为布尔值');
          if (value) {
            if (tool.pinRevealed || !this.pinThrough(tool)) break;
            tool.pinRevealed = true;
            window.setIgnoreMouseEvents(false);
            window.setOpacity(1);
          } else {
            if (!tool.pinRevealed) break;
            this.endPinReveal(tool);
            this.applyPinThrough(tool);
          }
          this.notifyPinState(tool);
          break;
        }
        case 'zoom': {
          if (typeof value !== 'number' || ![0.5, 1, 1.5].includes(value)) throw new Error('无效的贴图缩放比例');
          if (tool.pinLocked) throw new Error('贴图已锁定，请先解锁再调整缩放比例');
          const area = screen.getDisplayMatching(window.getBounds()).workAreaSize;
          const size = fitPinSize({ width: tool.data.imageWidth * value, height: tool.data.imageHeight * value }, area);
          window.setSize(size.width, size.height); break;
        }
        default: throw new Error('无效的贴图操作');
      }
      return { ...this.pinState(tool), ...(saved !== undefined ? { saved } : {}) };
    });
  }

  // `deferEncode` leaves the preview empty so the caller can start loading the page before the slow PNG encode.
  private create(image: NativeImage, kind: ToolWindowData['kind'], bounds: Electron.Rectangle, deferEncode = false, owner?: BrowserWindow): Tool {
    const glass = kind === 'countdown' || kind === 'record-bar' || kind === 'quick' || kind === 'flight' || kind === 'history' || kind === 'record-controls' || kind === 'record-camera' || kind === 'record-annotation' || kind === 'record-drawing' || kind === 'record-dim';
    // The key, not the text, is remembered so a language change can retitle a window that is already open.
    const titleKey = kind === 'quick' ? 'EasyShot 快捷浮窗' : kind === 'flight' ? 'EasyShot 飞入动画' : kind === 'record-bar' ? 'EasyShot 录制'
      : kind === 'record-annotation' ? 'EasyShot 实时标注' : kind === 'record-dim' ? 'EasyShot 录制遮罩' : kind === 'history' ? 'EasyShot 本地历史'
        : kind === 'pin' ? 'EasyShot 贴图' : kind === 'color' ? 'EasyShot 屏幕取色' : 'EasyShot 框选截图';
    const window = new BrowserWindow({
      ...bounds, title: t(titleKey),
      frame: false, show: false, resizable: kind === 'pin', movable: kind === 'pin' || kind === 'quick' || kind === 'record-drawing',
      minWidth: kind === 'pin' ? 220 : 1, minHeight: kind === 'pin' ? 130 : 1, transparent: glass,
      hasShadow: kind !== 'quick' && kind !== 'flight' && kind !== 'record-controls' && kind !== 'record-camera' && kind !== 'record-annotation' && kind !== 'record-dim',
      skipTaskbar: true, fullscreenable: false, roundedCorners: kind === 'pin' || kind === 'quick' || kind === 'record-camera' || glass,
      backgroundColor: glass ? '#00000000' : windowBackground(appearanceState().theme), alwaysOnTop: true, enableLargerThanScreen: true,
      ...(kind === 'pin' || kind === 'history' || kind === 'record-drawing' ? { acceptFirstMouse: true } : {}),
      ...(kind === 'flight' ? { focusable: false } : {}),
      // Windows keeps owned windows above their owner, so the drawing/transport windows stay clickable
      // even when the fullscreen annotation overlay is activated and raised by a click or focus.
      ...(owner ? { parent: owner } : {}),
      webPreferences: { preload: this.options.preload, sandbox: true, contextIsolation: true, nodeIntegration: false, ...(kind === 'record-controls' ? { acceptFirstMouse: true } : {}) },
    });
    registerAppearanceWindow(window);
    registerLocaleWindow(window);
    const size = image.getSize();
    let dataUrl = '';
    if (!deferEncode) {
      perfMark(`${kind}:toDataURL:start`);
      dataUrl = image.toDataURL();
      perfMark(`${kind}:toDataURL:end`);
    }
    perfRelay(window.webContents, kind);
    const tool: Tool = { window, image, titleKey, data: { kind, dataUrl, width: bounds.width, height: bounds.height, imageWidth: size.width, imageHeight: size.height }, ...(kind === 'pin' ? { pinOpacity: 1 } : {}) };
    this.tools.set(window.webContents.id, tool);
    if (kind === 'pin') window.on('hide', () => {
      if (!tool.pinRevealed) return;
      this.endPinReveal(tool);
      this.applyPinThrough(tool);
      this.notifyPinState(tool);
    });
    window.on('page-title-updated', event => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    const id = window.webContents.id;
    window.on('closed', () => {
      this.tools.delete(id);
      if (this.historyTool === tool) { this.historyTool = undefined; this.historyPinned = false; }
      if (kind === 'region' && this.region && tool.regionBatch === this.regionBatch) this.endRegion(null);
      if (kind === 'color' && this.color?.tool === tool) { const current = this.color; this.color = undefined; current.resolve(null); }
      if (kind === 'countdown') this.endCountdown(false);
      if (this.quickTool === tool) {
        quickLog('panel:destroy');
        this.quickTool = undefined; this.quickAwaitingShow = false; this.quickExpandedBounds = undefined; this.quickPillSize = undefined;
        this.quickGone = id;
        this.endQuickFlights();
        const entries = this.quickEntries; this.quickEntries = [];
        this.quickInteracting = false; this.quickDragPaused = false;
        this.rememberQuick(entries); this.scheduleQuickExpiry();
      }
    });
    if (kind === 'region' || kind === 'color' || kind === 'flight' || kind === 'record-controls' || kind === 'record-camera' || kind === 'record-annotation' || kind === 'record-drawing' || kind === 'record-dim' || kind === 'countdown' || kind === 'record-bar') {
      window.setAlwaysOnTop(true, 'screen-saver');
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, ...(kind === 'flight' ? { skipTransformProcessType: true } : {}) });
      window.setBounds(bounds);
    }
    return tool;
  }

  async wait(seconds: number, targetDisplay?: Display, recording = false, label?: string): Promise<boolean> {
    if (!seconds) return true;
    if (this.countdown) throw new Error('已有延迟截图正在进行');
    const display = targetDisplay ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const area = display.workArea, width = recording ? 400 : 348, height = 112;
    const tool = this.create(nativeImage.createEmpty(), 'countdown', {
      x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + area.height - height - 96), width, height,
    });
    tool.data.recording = recording; tool.data.recordingLabel = label; tool.data.countdownSeconds = seconds;
    tool.data.deadline = Date.now() + seconds * 1000;
    let settle: (elapsed: boolean) => void;
    const result = new Promise<boolean>(resolve => { settle = resolve; });
    this.countdown = { resolve: elapsed => settle(elapsed), recording };
    try {
      await tool.window.loadFile(this.options.renderer, { query: { tool: 'countdown' } });
      if (this.countdown) {
        tool.window.show();
        this.countdown.timer = setTimeout(() => this.endCountdown(true), Math.max(0, tool.data.deadline - Date.now()));
      }
    } catch (error) { this.endCountdown(false); throw error; }
    return result;
  }

  private endCountdown(elapsed: boolean): void {
    const countdown = this.countdown; this.countdown = undefined;
    if (countdown?.timer) clearTimeout(countdown.timer);
    for (const tool of [...this.tools.values()]) if (tool.data.kind === 'countdown') tool.window.destroy();
    countdown?.resolve(elapsed);
  }

  // The overlay freezes the exact pixels: the swatch and the clipboard both come from the same
  // lossless bitmap, so a JPEG preview would have made the copied colour differ from the one shown.
  pickColor(frame: RegionFrame): Promise<string | null> {
    if (this.color) return Promise.reject(new Error('已有取色任务正在进行'));
    const tool = this.create(frame.image, 'color', frame.display.bounds);
    tool.display = frame.display;
    return new Promise((resolve, reject) => {
      this.color = { resolve, tool };
      tool.window.loadFile(this.options.renderer, { query: { tool: 'color' } }).then(() => {
        if (this.color?.tool !== tool) return;
        tool.window.show();
        tool.window.focus();
      }).catch(error => {
        this.finishColorPick(null, 0);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }

  private finishColorPick(hex: string | null, delay: number): void {
    const current = this.color;
    this.color = undefined;
    if (!current) return;
    setTimeout(() => {
      if (!current.tool.window.isDestroyed()) current.tool.window.destroy();
      current.resolve(hex);
    }, delay);
  }

  select(frames: RegionFrame[], aspect: CaptureAspect = 'free', windows: CaptureWindow[] = [], recording = false, recordingMode?: RecordingTargetMode, overlay?: { immediateWindowPick?: boolean; recordingToolbar?: boolean; promptTitle?: string; promptHint?: string }): Promise<RegionCapture | null> {
    if (this.region) return Promise.reject(new Error('已有框选任务正在进行'));
    const batch = ++this.regionBatch;
    return new Promise((resolve, reject) => {
      this.region = { resolve, reject };
      try {
        const tools = frames.map((frame, index) => {
          const tool = this.create(frame.image, 'region', frame.bounds ?? frame.display.bounds, true);
          tool.regionBatch = batch;
          tool.display = frame.display; tool.data.aspect = aspect; tool.data.recording = recording;
          tool.data.displayBounds = { ...frame.display.bounds };
          tool.data.recordingMode = recordingMode;
          tool.data.recordingLabel = `${t('屏幕 {index}', { index: index + 1 })} · ${frame.display.bounds.width} × ${frame.display.bounds.height}`;
          tool.data.snapTargets = localWindowTargets(windows, frame.display.bounds);
          tool.data.windowPickImmediate = overlay?.immediateWindowPick;
          tool.data.recordingToolbar = overlay?.recordingToolbar;
          tool.data.promptTitle = overlay?.promptTitle;
          tool.data.promptHint = overlay?.promptHint;
          return tool;
        });
        perfMark('region:loadFile:start');
        const loads = tools.map(tool => tool.window.loadFile(this.options.renderer, { query: { tool: 'region' } }));
        // Each renderer boots in its own process while this one encodes. The overlay opens on the final
        // pixels: a JPEG preview here bled chroma into small icons and text, and the lossless frame that
        // replaced it a few frames later changed the colour of the area already under the user's cursor —
        // which is exactly what "the mask never gave the original colours back" looks like from outside.
        for (const tool of tools) {
          perfMark('region:frame:start');
          tool.data.dataUrl = tool.image.toDataURL();
          perfMark('region:frame:end');
        }
        void Promise.all(loads).then(() => {
          if (!this.region) return;
          perfMark('region:loadFile:end');
          const cursor = screen.getCursorScreenPoint();
          const display = screen.getDisplayNearestPoint(cursor);
          tools.forEach(tool => tool.window.showInactive());
          perfMark('region:shown');
          const focused = tools[frames.findIndex(frame => frame.display.id === display.id)] ?? tools[0];
          focused.window.focus();
          if (overlay?.recordingToolbar && this.recordBarTool && !this.recordBarTool.window.isDestroyed()) {
            this.recordBarTool.window.setAlwaysOnTop(true, 'screen-saver', 1);
            this.recordBarTool.window.showInactive();
            this.recordBarTool.window.moveTop();
          }
        }).catch(error => this.failRegion(error));
      } catch (error) { this.failRegion(error); }
    });
  }

  private endRegion(image: RegionCapture | null, batch = this.regionBatch): void {
    const region = this.region; this.region = undefined;
    for (const tool of [...this.tools.values()]) if (tool.data.kind === 'region' && tool.regionBatch === batch) tool.window.destroy();
    region?.resolve(image);
  }
  private failRegion(error: unknown): void {
    const region = this.region, batch = this.regionBatch; this.region = undefined;
    for (const tool of [...this.tools.values()]) if (tool.data.kind === 'region' && tool.regionBatch === batch) tool.window.destroy();
    region?.reject(error instanceof Error ? error : new Error(String(error)));
  }
  async pin(image: NativeImage): Promise<void> {
    if ([...this.tools.values()].filter(tool => tool.data.kind === 'pin').length >= 10) throw new Error('最多同时保留 10 张贴图，请先关闭部分贴图');
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const size = fitPinSize(image.getSize(), display.workAreaSize);
    const tool = this.create(image, 'pin', { ...size, x: display.workArea.x + 30, y: display.workArea.y + 30 });
    try { await tool.window.loadFile(this.options.renderer, { query: { tool: 'pin' } }); tool.window.show(); }
    catch (error) { tool.window.destroy(); throw error; }
  }
  private updateQuickAccess(tool: Tool): void {
    const entries = this.quickEntries.map(({ fileId: _fileId, sourceId: _sourceId, ...entry }) => entry);
    tool.data.quick = entries;
    tool.window.webContents.send('easyshot:quick-changed', entries);
    this.scheduleQuickExpiry();
  }
  get quickRestoreCount(): number {
    if (this.disposed || this.quickBlocked) return 0;
    // A panel that still holds entries but is not on screen counts as restorable: the shell can hide
    // it while another app owns the desktop, and without this the restore entry stays disabled.
    if (!this.quickClosed.length && this.quickEntries.length && this.quickTool && !this.quickTool.window.isDestroyed() && !this.quickTool.window.isVisible()) return 1;
    return this.quickClosed.length;
  }
  private get quickBlocked(): boolean { return this.quickHides > 0 || this.quickRecording; }
  private get quickLimit(): number { return this.options.quickAccess.preferences.maxEntries; }
  private rememberQuick(entries: QuickEntry[]): void {
    this.quickClosed = this.disposed ? [] : [...entries, ...this.quickClosed].filter((entry, index, all) =>
      all.findIndex(value => value.kind === entry.kind && value.sourceId === entry.sourceId) === index
      && !this.quickEntries.some(value => value.kind === entry.kind && value.sourceId === entry.sourceId)).slice(0, this.quickLimit);
    this.options.quickRestoreChanged(this.quickRestoreCount);
  }
  // A native file action can wedge when a drop target never answers (typically a remote-desktop or
  // VM window). Treat an action that has been running for far longer than any real copy as finished,
  // so the panel can always be restored instead of staying locked for the rest of the session.
  private get quickBusy(): boolean {
    if (this.quickActions <= 0) return false;
    if (performance.now() - this.quickActionStarted < 30_000) return true;
    this.quickActions = 0;
    return false;
  }
  private scheduleQuickExpiry(): void {
    clearTimeout(this.quickTimer); this.quickTimer = undefined;
    if (this.disposed) return;
    const now = performance.now();
    this.quickTimers.sync(this.quickEntries.map(entry => entry.id), this.options.quickAccess.preferences.autoCloseSeconds, now);
    this.quickTimers.setPaused(!this.quickTool?.window.isVisible() || this.quickBlocked || this.quickInteracting || this.quickBusy || this.quickDragPaused, now);
    const delay = this.quickTimers.nextDelay(now);
    if (delay === undefined) return;
    this.quickTimer = setTimeout(() => {
      const expired = new Set(this.quickTimers.expired(performance.now()));
      const closed = this.quickEntries.filter(entry => expired.has(entry.id));
      this.quickEntries = this.quickEntries.filter(entry => !expired.has(entry.id));
      this.rememberQuick(closed);
      if (!this.quickEntries.length) this.closeQuickAccess();
      else if (this.quickTool) this.updateQuickAccess(this.quickTool);
    }, Math.max(1, delay));
  }
  // Runs the native drag for a panel entry. Kept outside the IPC handler because the OLE drag loop
  // blocks until the drop is accepted: a remote-desktop / VM drop target can stall that loop, so the
  // caller must already have been answered. Always gives the panel its visibility and topmost level
  // back, even when the drag was cancelled or the target never replied.
  private startQuickDrag(tool: Tool, entry: QuickEntry, file: string, report = false): void {
    if (this.disposed || tool.window.isDestroyed() || tool !== this.quickTool) { this.quickDragPaused = false; return; }
    const icon = nativeImage.createFromDataURL(entry.thumbnail);
    // The guard is armed BEFORE the drag so it is already watching when a silent target strands the
    // OLE loop. It lives in its own process because nothing in this one can run once the loop stops
    // answering, and it exits by itself as soon as this call returns.
    const guard = this.spawnDragGuard();
    const started = performance.now();
    quickLog(`drag:start kind=${entry.kind} size=${file.length}`);
    try {
      tool.window.webContents.startDrag({ file, icon });
    } catch (error) {
      console.error('[EasyShot:quick-drag]', error);
      quickLog(`drag:error ${error instanceof Error ? error.message : String(error)}`);
      if (report) throw error;
    } finally {
      guard?.stdin?.end();
      quickLog(`drag:end ms=${Math.round(performance.now() - started)}`);
      // The entry stays paused after a drag-out until the pointer comes back to the panel (see the
      // resumeDrag branch of `quick-activity`): the drop target owns the desktop for a moment, and an
      // item that expired while it was being dragged away cannot be put back.
      this.restoreQuickAfterDrag(tool);
      this.scheduleQuickExpiry();
    }
  }
  private spawnDragGuard(): ChildProcess | undefined {
    const binary = this.options.dragGuard?.();
    if (process.platform !== 'win32' || !binary) return undefined;
    try {
      const child = spawn(binary, ['--drag-guard', String(process.pid)], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
      // A guard that cannot start must never take the drag down with it.
      child.on('error', error => console.error('[EasyShot:quick-drag-guard]', error));
      child.stdin?.on('error', () => undefined);
      child.unref();
      return child;
    } catch (error) {
      console.error('[EasyShot:quick-drag-guard]', error);
      return undefined;
    }
  }
  // A drop into another app — notably a full-screen VM or remote-desktop window — can leave the
  // panel behind that window, or with its topmost flag cleared by the shell while the drag owned the
  // mouse. Re-assert both so the panel is never lost after a drag.
  private restoreQuickAfterDrag(tool: Tool): void {
    if (this.disposed || tool.window.isDestroyed()) return;
    tool.window.setAlwaysOnTop(true, 'floating');
    this.applyQuickSpaces(tool);
    if (this.quickBlocked) { this.quickAwaitingShow = true; return; }
    if (!tool.window.isVisible()) tool.window.showInactive();
    tool.window.moveTop();
    const bounds = tool.window.getBounds();
    quickLog(`drag:restore visible=${tool.window.isVisible()} top=${tool.window.isAlwaysOnTop()} at=${bounds.x},${bounds.y} ${bounds.width}x${bounds.height}`);
    this.logForeground();
  }
  // Which window is in front right after a drag tells us whether another app (a VM client, say) took
  // the desktop — the one thing that can hide an always-on-top panel without touching it.
  private logForeground(): void {
    const binary = this.options.dragGuard?.();
    if (!binary) return;
    execFile(binary, ['--active-window'], { timeout: 3000, windowsHide: true, maxBuffer: 4096 }, (error, stdout) => {
      if (!error && stdout) quickLog(`drag:foreground ${stdout.trim().slice(0, 200)}`);
    });
  }
  // The Quick Access panel is docked to a screen edge and must never sit behind a Windows taskbar.
  // `resolveWorkArea` handles the auto-hide / secondary / virtual display cases where `workArea`
  // still equals `bounds`; it is pure so the multi-monitor rules stay unit-tested.
  private quickWorkArea(display: Electron.Display): Electron.Rectangle {
    return resolveWorkArea(display, screen.getAllDisplays());
  }
  reflowQuickAccess(): void {
    if (!this.quickTool) {
      // The panel is closed but its last rectangle still decides where the next one opens, so a
      // display change has to remap that memory too.
      if (this.quickBounds && this.quickArea) {
        const area = this.quickWorkArea(screen.getDisplayMatching(this.quickBounds));
        if (changedArea(this.quickArea, area)) this.quickBounds = quickReflowBounds(this.quickBounds, this.quickArea, area);
        this.quickArea = area;
      }
      return;
    }
    if (this.quickExpandedBounds) {
      this.quickExpandedBounds = this.quickContentBounds(this.quickExpandedBounds);
      return;
    }
    const previous = this.quickTool.window.getBounds();
    const area = this.quickWorkArea(screen.getDisplayMatching(previous));
    // A resized / rescaled / moved display invalidates absolute panel coordinates: keep the gap to
    // the edge the panel sat closest to so a docked panel returns to its corner instead of staying
    // where the old, smaller screen had room for it.
    this.quickBounds = this.quickArea && changedArea(this.quickArea, area)
      ? quickReflowBounds(previous, this.quickArea, area)
      : this.quickContentBounds(previous);
    this.quickArea = area;
    this.quickTool.window.setBounds(this.quickBounds);
  }
  private quickContentBounds(previous: Rect): Rect {
    const preferences = this.options.quickAccess.preferences;
    const area = this.quickWorkArea(screen.getDisplayMatching(previous));
    // A new corner wins over the current position; otherwise a dragged panel keeps its place.
    const next = quickAccessBounds(preferences.size, area, this.quickAnchor === preferences.anchor ? previous : undefined, preferences.anchor);
    this.quickAnchor = preferences.anchor;
    this.quickArea = area;
    next.height = Math.min(next.height, Math.max(96, previous.height));
    next.y = Math.max(area.y + 8, Math.min(previous.y + previous.height - next.height, area.y + area.height - next.height - 8));
    return next;
  }
  quickPreferencesChanged(): void {
    const preferences = this.options.quickAccess.preferences;
    if (!preferences.flightAnimation) this.endQuickFlights();
    if (this.quickEntries.length > this.quickLimit) {
      const dropped = this.quickEntries.slice(this.quickLimit);
      this.quickEntries = this.quickEntries.slice(0, this.quickLimit);
      this.rememberQuick(dropped);
    }
    if (this.quickTool) {
      this.quickTool.data.quickPreferences = preferences;
      this.quickTool.window.webContents.send('easyshot:quick-preferences-changed', preferences);
      this.applyQuickSpaces(this.quickTool);
      this.reflowQuickAccess();
    }
    this.scheduleQuickExpiry();
  }
  setQuickAccessRecording(active: boolean): void {
    this.quickRecording = active;
    if (active) this.endQuickFlights();
    if (active && this.quickTool?.window.isVisible()) { this.quickAwaitingShow = true; this.quickTool.window.hide(); }
    if (!this.quickBlocked && this.quickAwaitingShow && this.quickTool) { this.quickAwaitingShow = false; this.quickTool.window.showInactive(); }
    this.options.quickRestoreChanged(this.quickRestoreCount); this.scheduleQuickExpiry();
  }
  restoreQuickAccess(): Promise<number> {
    const operation = this.quickPending.then(async () => {
      this.options.checkQuickRestore();
      if (this.disposed || this.quickBlocked) throw new Error('屏幕捕捉期间不能恢复快捷浮窗');
      if (this.quickBusy) throw new Error('请先完成当前浮窗文件操作');
      // The panel can still hold live entries while being hidden — the shell does that when a drag
      // hands the desktop to another app. Re-show it rather than refusing with "nothing to restore".
      if (!this.quickClosed.length && this.quickEntries.length && this.quickTool && !this.quickTool.window.isDestroyed()) {
        const tool = this.quickTool;
        this.quickAwaitingShow = false;
        tool.window.setAlwaysOnTop(true, 'floating');
        this.applyQuickSpaces(tool);
        tool.window.showInactive(); tool.window.moveTop();
        this.scheduleQuickExpiry();
        return this.quickEntries.length;
      }
      if (!this.quickClosed.length) throw new Error('本次会话没有可恢复的浮窗条目');
      const invalid: QuickEntry[] = [];
      for (const entry of this.quickClosed) {
        try {
          if (entry.kind === 'recording') this.options.quickAccess.recordingForDrag(entry.fileId);
          else this.options.quickAccess.forDrag(entry.fileId);
        } catch (error) { console.error('[EasyShot:quick-restore-cache]', error); invalid.push(entry); }
      }
      if (invalid.length) {
        this.quickClosed = this.quickClosed.filter(entry => !invalid.includes(entry));
        this.options.quickRestoreChanged(this.quickRestoreCount);
        throw new Error(`${invalid.length} 项浮窗缓存已失效；已移除失效引用，请重试恢复其余条目`);
      }
      const restored = this.quickClosed.length, merged = [...this.quickClosed, ...this.quickEntries];
      this.quickEntries = merged.slice(0, this.quickLimit); this.rememberQuick(merged.slice(this.quickLimit));
      await this.openQuick(nativeImage.createFromDataURL(this.quickEntries[0].thumbnail));
      return restored;
    });
    this.quickPending = operation.then(() => undefined, () => undefined);
    return operation;
  }
  quickAccess(image: NativeImage, name: string, origin: QuickAccessImageEntry['origin'], captureId: string, automatic = false, targetDisplayId?: number, flightFrom?: Rect): Promise<void> {
    const operation = this.quickPending.then(async () => {
      if (this.disposed) throw new Error('快捷浮窗已停止');
      if (automatic && !this.options.quickAccess.enabled) return;
      if (this.disposed) throw new Error('快捷浮窗已停止');
      const fileId = await this.options.quickAccess.prepare(tagSrgb(image.toPNG()), new Set(this.quickEntries.filter(entry => entry.kind === 'image').map(entry => entry.fileId)));
      if (automatic && !this.options.quickAccess.enabled) return;
      // 2× the widest card (220pt) at the large overlay size, so cover-cropped cards stay sharp on Retina.
      const size = image.getSize(), scale = Math.min(1, 440 / size.width, 274 / size.height);
      const preview = image.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)), quality: 'good' });
      const flightScale = Math.min(1, 1200 / size.width);
      const flightImage = flightFrom && flightScale < 1
        ? image.resize({ width: Math.max(1, Math.round(size.width * flightScale)), height: Math.max(1, Math.round(size.height * flightScale)), quality: 'good' })
        : image;
      await this.showQuick({ kind: 'image', id: randomUUID(), name, thumbnail: preview.toDataURL(), ...size, origin, sourceId: captureId, fileId }, preview, targetDisplayId,
        flightFrom ? { from: flightFrom, image: flightImage.toDataURL() } : undefined);
    });
    this.quickPending = operation.then(() => undefined, () => undefined);
    return operation;
  }
  recordingQuickAccess(clip: RecordingClip, source: string, automatic = false): Promise<void> {
    const operation = this.quickPending.then(async () => {
      if (this.disposed) throw new Error('快捷浮窗已停止');
      if (automatic && !this.options.quickAccess.recordingEnabled) return;
      this.options.checkRecordingQuickAccess(automatic);
      await this.options.quickAccess.prepareRecording(clip.id, source, new Set(this.quickEntries.filter(entry => entry.kind === 'recording').map(entry => entry.fileId)));
      if (automatic && !this.options.quickAccess.recordingEnabled) return;
      this.options.checkRecordingQuickAccess(automatic);
      const path = this.options.quickAccess.recordingForDrag(clip.id), icon = await app.getFileIcon(path, { size: 'normal' });
      this.options.checkRecordingQuickAccess(automatic);
      await this.showQuick({
        kind: 'recording', id: randomUUID(), name: clip.name ?? `录屏 ${new Date(clip.createdAt).toLocaleString('zh-CN')}`, thumbnail: icon.toDataURL(),
        recordingId: clip.id, durationMs: clip.durationMs, bytes: clip.bytes, editable: clip.editable === true, sourceId: clip.id, fileId: clip.id,
      }, icon);
    });
    this.quickPending = operation.then(() => undefined, () => undefined);
    return operation;
  }
  private async showQuick(entry: QuickEntry, image: NativeImage, targetDisplayId?: number, flight?: { from: Rect; image: string }): Promise<void> {
    if (this.disposed) throw new Error('快捷浮窗已停止');
    const merged = [entry, ...this.quickEntries.filter(value => value.kind !== entry.kind || value.sourceId !== entry.sourceId)];
    this.quickEntries = merged.slice(0, this.quickLimit); this.rememberQuick(merged.slice(this.quickLimit));
    await this.openQuick(image, targetDisplayId);
    if (flight) this.beginQuickFlight(entry.id, flight.from, flight.image);
  }
  private beginQuickFlight(entryId: string, from: Rect, image: string): void {
    const tool = this.quickTool;
    if (!tool || this.disposed || this.quickBlocked || !tool.window.isVisible() || !this.options.quickAccess.preferences.flightAnimation) return;
    if (this.quickFlights.size >= 2) return;
    const token = `flight:${++this.quickFlightSequence}`;
    const timer = setTimeout(() => this.endQuickFlight(token), 1200);
    this.quickFlights.set(token, { entryId, from, image, timer });
    tool.window.webContents.send('easyshot:quick-flight-start', { token, entryId });
  }
  private async launchQuickFlight(tool: Tool, token: string, destination: Rect): Promise<void> {
    const flight = this.quickFlights.get(token);
    if (!flight || flight.tool || tool !== this.quickTool || this.disposed || !this.options.quickAccess.preferences.flightAnimation) return;
    const frame = tool.window.getContentBounds();
    const target = { x: Math.round(frame.x + destination.x), y: Math.round(frame.y + destination.y), width: Math.round(destination.width), height: Math.round(destination.height) };
    if (!this.quickEntries.some(entry => entry.id === flight.entryId)) { this.endQuickFlight(token); return; }
    if (screen.getDisplayMatching(flight.from).id !== screen.getDisplayMatching(target).id) { this.endQuickFlight(token); return; }
    const layout = quickFlightLayout(flight.from, target);
    if (!layout) { this.endQuickFlight(token); return; }
    const window = this.create(nativeImage.createEmpty(), 'flight', layout.bounds);
    window.data.flight = { token, image: flight.image, from: layout.from, to: layout.to, durationMs: 650 };
    window.window.setIgnoreMouseEvents(true);
    window.window.setFocusable(false);
    flight.tool = window;
    try { await window.window.loadFile(this.options.renderer, { query: { tool: 'flight' } }); }
    catch (error) { console.error('[EasyShot:quick-flight]', error); this.endQuickFlight(token); return; }
  }
  private endQuickFlight(token: string): void {
    const flight = this.quickFlights.get(token);
    if (!flight) return;
    this.quickFlights.delete(token);
    clearTimeout(flight.timer);
    const quick = this.quickTool;
    if (quick && !quick.window.isDestroyed()) quick.window.webContents.send('easyshot:quick-flight-end', token);
    const window = flight.tool?.window;
    if (window && !window.isDestroyed()) setImmediate(() => { if (!window.isDestroyed()) window.destroy(); });
  }
  private endQuickFlights(): void {
    for (const token of [...this.quickFlights.keys()]) this.endQuickFlight(token);
  }
  private quickTargetDisplay(targetDisplayId?: number): Display | undefined {
    if (targetDisplayId === undefined || this.options.quickAccess.preferences.panelDisplay !== 'follow-capture') return undefined;
    return screen.getAllDisplays().find(display => display.id === targetDisplayId);
  }
  private applyQuickSpaces(tool: Tool): void {
    tool.window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: this.options.quickAccess.preferences.showOverFullScreen,
      skipTransformProcessType: true,
    });
  }
  private followQuickDisplay(tool: Tool, target: Display): void {
    const bounds = this.quickExpandedBounds ?? tool.window.getBounds();
    const from = screen.getDisplayMatching(bounds);
    if (from.id === target.id) return;
    const next = quickFollowBounds(bounds, this.quickWorkArea(from), this.quickWorkArea(target));
    this.quickBounds = next;
    this.quickArea = this.quickWorkArea(target);
    if (this.quickExpandedBounds) this.quickExpandedBounds = next;
    else tool.window.setBounds(next);
  }
  private async openQuick(image: NativeImage, targetDisplayId?: number): Promise<void> {
    let tool = this.quickTool;
    // A panel whose renderer died keeps a window handle that reports "visible" while painting
    // nothing, so it would look gone forever. Drop it and build a fresh one instead.
    if (tool && (tool.window.isDestroyed() || tool.window.webContents.isCrashed())) { this.quickTool = undefined; tool = undefined; }
    const target = this.quickTargetDisplay(targetDisplayId);
    if (!tool) {
      // A new panel is born on the primary display, not on the monitor the capture came from: the
      // panel is the place the user works with a shot afterwards, and a screenshot of a second screen
      // must not open it there. A panel the user has dragged keeps the display it was left on.
      const area = target ? this.quickWorkArea(target)
        : this.quickBounds ? this.quickWorkArea(screen.getDisplayMatching(this.quickBounds))
        : this.quickWorkArea(screen.getPrimaryDisplay());
      // Reuse the previous position only when it lives on the display we are about to open on. A
      // remembered rect from another monitor would otherwise clamp the panel to the new screen's edge
      // instead of snapping to the configured corner.
      const remembered = this.quickBounds && screen.getDisplayMatching(this.quickBounds).id === screen.getDisplayMatching(area).id ? this.quickBounds : undefined;
      const initial = quickAccessBounds(this.options.quickAccess.preferences.size, area, remembered, this.options.quickAccess.preferences.anchor);
      if (remembered) {
        initial.height = Math.min(initial.height, Math.max(96, remembered.height));
        const bottom = Math.min(remembered.y + remembered.height, area.y + area.height - 8);
        initial.y = Math.max(area.y + 8, bottom - initial.height);
      }
      tool = this.create(image, 'quick', initial);
      this.quickTool = tool; this.quickAnchor = this.options.quickAccess.preferences.anchor;
      quickLog(`panel:create ${initial.x},${initial.y} ${initial.width}x${initial.height} display=${target ? target.id : 'home'}`);
      tool.data.quickPreferences = this.options.quickAccess.preferences;
      const window = tool.window;
      this.quickBounds = window.getBounds();
      this.quickArea = area;
      window.on('move', () => {
        // A collapsed panel moves as a 120x40 pill, which must not become the remembered rectangle.
        this.quickBounds = this.quickExpandedBounds ?? window.getBounds();
        this.quickArea = this.quickWorkArea(screen.getDisplayMatching(this.quickBounds));
      });
      window.on('hide', () => { quickLog('panel:hide'); this.quickInteracting = false; this.options.quickRestoreChanged(this.quickRestoreCount); this.scheduleQuickExpiry(); });
      window.on('show', () => { quickLog('panel:show'); this.options.quickRestoreChanged(this.quickRestoreCount); this.scheduleQuickExpiry(); });
      tool.window.setAlwaysOnTop(true, 'floating');
      this.applyQuickSpaces(tool);
      this.updateQuickAccess(tool);
      try { await tool.window.loadFile(this.options.renderer, { query: { tool: 'quick' } }); }
      catch (error) { tool.window.destroy(); throw error; }
    } else {
      if (target) this.followQuickDisplay(tool, target);
      this.applyQuickSpaces(tool);
      this.updateQuickAccess(tool);
      if (this.quickExpandedBounds) {
        const bounds = this.quickExpandedBounds;
        this.quickExpandedBounds = undefined;
        this.quickPillSize = undefined;
        tool.window.setBounds(bounds);
        this.quickBounds = bounds;
        tool.window.webContents.send('easyshot:quick-expand-request');
      }
    }
    if (!tool.window.isDestroyed() && !this.disposed) {
      if (this.quickBlocked) this.quickAwaitingShow = true;
      else tool.window.showInactive();
    }
    this.scheduleQuickExpiry();
  }
  closeQuickAccess(kind?: QuickAccessEntry['kind']): void {
    const closed = this.quickEntries.filter(entry => !kind || entry.kind === kind);
    this.quickEntries = this.quickEntries.filter(entry => kind && entry.kind !== kind);
    this.rememberQuick(closed);
    if (this.quickEntries.length) {
      if (this.quickTool) this.updateQuickAccess(this.quickTool);
      return;
    }
    if (this.quickTool) { this.quickBounds = this.quickExpandedBounds ?? this.quickTool.window.getBounds(); this.quickPillSize = undefined; this.quickTool.window.destroy(); }
    this.scheduleQuickExpiry();
  }
  // Local history opens in its own panel: a glance at recent work without raising the main window.
  async toggleHistoryPanel(): Promise<void> {
    const tool = this.historyTool;
    if (tool && !tool.window.isDestroyed() && tool.window.isVisible()) { this.closeHistoryPanel(); return; }
    await this.showHistoryPanel();
  }
  private async showHistoryPanel(): Promise<void> {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const bounds = historyPanelBounds(historyPanelSizes.compact, area);
    if (this.historyTool && !this.historyTool.window.isDestroyed()) {
      this.historyTool.window.setBounds(bounds);
      this.historyTool.window.show();
      this.historyTool.window.focus();
      return;
    }
    const tool = this.create(nativeImage.createEmpty(), 'history', bounds);
    this.historyTool = tool;
    tool.window.setAlwaysOnTop(true, 'floating');
    tool.window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    // An unpinned panel dismisses itself when the pointer goes elsewhere; a pinned one stays put.
    // A drag that is still running owns the pointer, so its blur is not a dismissal.
    tool.window.on('blur', () => { if (!this.historyPinned && !this.historyDragging && !this.disposed) this.closeHistoryPanel(); });
    try { await tool.window.loadFile(this.options.renderer, { query: { tool: 'history' } }); }
    catch (error) { this.closeHistoryPanel(); throw error; }
    if (!this.disposed) { tool.window.show(); tool.window.focus(); }
  }
  closeHistoryPanel(): void {
    const tool = this.historyTool;
    this.historyTool = undefined;
    this.historyPinned = false;
    if (tool && !tool.window.isDestroyed()) tool.window.destroy();
  }
  // A drop hands the desktop to the target, which may clear the panel's topmost flag or leave it
  // behind a full-screen window. Re-assert it; an unpinned panel then leaves with the drag, the way it
  // leaves on any other blur, instead of hovering over an app the user just dropped into.
  private restoreHistoryAfterDrag(tool: Tool): void {
    if (this.disposed || tool.window.isDestroyed() || tool !== this.historyTool) return;
    if (!this.historyPinned && !tool.window.isFocused()) { this.closeHistoryPanel(); return; }
    tool.window.setAlwaysOnTop(true, 'floating');
    tool.window.moveTop();
  }
  async scrollMonitor(image: NativeImage, mode: 'manual' | 'automatic' = 'automatic', region?: { width: number; height: number }): Promise<void> {
    this.closeScrollMonitor();
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()), area = display.workArea;
    const { width, height: fitted } = fitScrollMonitorSize(region), height = Math.min(fitted, area.height - 24);
    // One fixed corner: a panel that followed the cursor sat somewhere new for every capture and could
    // end up on top of the window being scrolled. The bottom-right corner keeps it clear of the title
    // bar and stays in the same place across captures.
    const tool = this.create(image, 'scroll', { x: area.x + area.width - width - 12, y: area.y + area.height - height - 12, width, height });
    tool.data.scrollMode = mode;
    tool.titleKey = mode === 'manual' ? 'EasyShot 连续拼接' : 'EasyShot 自动滚动';
    tool.window.setTitle(t(tool.titleKey));
    tool.window.on('close', () => {
      void this.options.scrollControl?.('stop').catch(error => console.error('[EasyShot:scroll-control]', error));
    });
    try { await tool.window.loadFile(this.options.renderer, { query: { tool: 'scroll' } }); tool.window.showInactive(); }
    catch (error) { tool.window.destroy(); throw error; }
  }
  updateScrollMonitor(progress: ScrollProgress): void {
    for (const tool of this.tools.values()) if (tool.data.kind === 'scroll') {
      tool.data.scroll = progress;
      tool.window.webContents.send('easyshot:auto-progress', progress);
    }
  }
  /** The live viewport, pushed by the capture stream; the monitor shows it while the stitcher catches up. */
  updateScrollMonitorLive(frame: ScrollLiveFrame): void {
    const pixels = frame.jpeg.buffer.slice(frame.jpeg.byteOffset, frame.jpeg.byteOffset + frame.jpeg.byteLength);
    const message = { pixels, width: frame.width, height: frame.height, ...(frame.sequence === undefined ? {} : { sequence: frame.sequence }) };
    // Live frames arrive several times a second, so a monitor that is mid-close must not turn a
    // cosmetic push into an exception on the capture path.
    for (const tool of this.tools.values()) if (tool.data.kind === 'scroll' && !tool.window.isDestroyed() && !tool.window.webContents.isDestroyed()) {
      tool.window.webContents.send('easyshot:scroll-live', message);
    }
  }
  closeScrollMonitor(): void {
    for (const tool of [...this.tools.values()]) if (tool.data.kind === 'scroll') tool.window.destroy();
  }
  async recordingMonitor(label: string, bounds: Rect): Promise<void> {
    this.closeRecordingMonitor();
    const tool = this.create(nativeImage.createEmpty(), 'record-controls', bounds);
    tool.data.recordingLabel = label;
    tool.data.recordingProgress = { state: 'preparing', elapsedMs: 0 };
    tool.titleKey = 'EasyShot 录制控制';
    tool.window.setTitle(t(tool.titleKey));
    tool.window.on('close', event => { event.preventDefault(); this.options.recordingControl?.('stop'); });
    try {
      await tool.window.loadFile(this.options.renderer, { query: { tool: 'record-controls' } });
      tool.window.setContentProtection(true);
      tool.window.showInactive();
    }
    catch (error) { tool.window.destroy(); throw error; }
  }
  updateRecordingMonitor(progress: RecordingProgress): void {
    for (const tool of this.tools.values()) if (tool.data.kind === 'record-controls') {
      tool.data.recordingProgress = progress;
      tool.window.webContents.send('easyshot:record-progress', progress);
    }
  }
  closeRecordingMonitor(): void {
    for (const tool of [...this.tools.values()]) if (tool.data.kind === 'record-controls') tool.window.destroy();
  }
  async recordingCamera(bounds: Rect): Promise<void> {
    this.closeRecordingCamera();
    const size = Math.min(bounds.width, bounds.height);
    const square = {
      x: Math.round(bounds.x + (bounds.width - size) / 2), y: Math.round(bounds.y + (bounds.height - size) / 2),
      width: size, height: size,
    };
    const tool = this.create(nativeImage.createEmpty(), 'record-camera', square);
    tool.titleKey = 'EasyShot 人像监看';
    tool.window.setTitle(t(tool.titleKey));
    tool.window.setIgnoreMouseEvents(true);
    try {
      await tool.window.loadFile(this.options.renderer, { query: { tool: 'record-camera' } });
      tool.window.setContentProtection(true);
      tool.window.showInactive();
    }
    catch (error) { tool.window.destroy(); throw error; }
  }
  updateRecordingCamera(bytes: Uint8Array): void {
    const url = `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`;
    for (const tool of this.tools.values()) if (tool.data.kind === 'record-camera') {
      tool.data.dataUrl = url; tool.window.webContents.send('easyshot:record-camera-frame', url);
    }
  }
  closeRecordingCamera(): void {
    for (const tool of [...this.tools.values()]) if (tool.data.kind === 'record-camera') tool.window.destroy();
  }
  private preparingRecordingAnnotation?: Promise<void>;
  hasRecordingAnnotation(): boolean {
    return [...this.tools.values()].some(tool => tool.data.kind === 'record-annotation' && !tool.window.isDestroyed());
  }
  async ensureRecordingAnnotation(bounds: Rect): Promise<void> {
    if (this.preparingRecordingAnnotation) return this.preparingRecordingAnnotation;
    if (this.hasRecordingAnnotation()) return;
    const preparing = this.recordingAnnotation(bounds);
    this.preparingRecordingAnnotation = preparing;
    try { await preparing; }
    finally { if (this.preparingRecordingAnnotation === preparing) this.preparingRecordingAnnotation = undefined; }
  }
  async recordingAnnotation(bounds: Rect): Promise<void> {
    this.closeRecordingAnnotation();
    const tool = this.create(nativeImage.createEmpty(), 'record-annotation', bounds);
    tool.titleKey = 'EasyShot 实时标注';
    tool.window.setTitle(t(tool.titleKey));
    tool.window.setIgnoreMouseEvents(true);
    try {
      await tool.window.loadFile(this.options.renderer, { query: { tool: 'record-annotation' } });
      tool.data.recordingDrawingSettings = this.recordingDrawingSettings;
      tool.window.setContentProtection(true);
      tool.window.on('focus', () => this.raiseAnnotationWindows());
      tool.window.showInactive();
    } catch (error) { tool.window.destroy(); throw error; }
  }
  // Windows orders always-on-top windows by activation, so a click that focuses the fullscreen
  // overlay can push the palette and transport behind it. Re-raising them keeps every tool clickable.
  private raiseAnnotationWindows(): void {
    for (const tool of this.tools.values()) {
      if (tool.window.isDestroyed() || !tool.window.isVisible()) continue;
      if (tool.data.kind === 'record-drawing' || tool.data.kind === 'record-controls') tool.window.moveTop();
    }
  }
  async toggleRecordingAnnotation(): Promise<boolean> {
    const tools = [...this.tools.values()].filter(tool => tool.data.kind === 'record-annotation');
    if (!tools.length) throw new Error('实时标注层尚未准备');
    const active = !this.recordingAnnotating;
    let drawing = [...this.tools.values()].find(tool => tool.data.kind === 'record-drawing');
    if (active && !drawing) {
      const area = screen.getDisplayMatching(tools[0].window.getBounds()).workArea;
      const width = Math.min(780, area.width - 24), height = width < 740 ? 120 : 80;
      drawing = this.create(nativeImage.createEmpty(), 'record-drawing', { x: Math.round(area.x + (area.width - width) / 2), y: area.y + 16, width, height }, false,
        process.platform === 'win32' ? tools[0].window : undefined);
      drawing.data.recordingDrawingSettings = this.recordingDrawingSettings;
      drawing.window.setTitle(t('EasyShot 实时标注'));
      try { await drawing.window.loadFile(this.options.renderer, { query: { tool: 'record-drawing' } }); }
      catch (error) { drawing.window.destroy(); throw error; }
      if (tools.some(tool => tool.window.isDestroyed())) { drawing.window.destroy(); return false; }
      drawing.window.setContentProtection(true);
      drawing.window.setAlwaysOnTop(true, 'screen-saver', 1);
    }
    this.recordingAnnotating = active;
    for (const tool of tools) {
      tool.window.setIgnoreMouseEvents(!active || this.recordingDrawingSettings.tool === 'cursor', { forward: true });
      if (active && this.recordingDrawingSettings.tool !== 'cursor') tool.window.focus();
      else tool.window.blur();
    }
    if (active) { drawing?.window.showInactive(); this.raiseAnnotationWindows(); }
    else drawing?.window.hide();
    for (const tool of this.tools.values()) if (tool.data.kind === 'record-controls') {
      tool.data.recordingProgress = { ...(tool.data.recordingProgress ?? { state: 'recording', elapsedMs: 0 }), annotations: true, annotating: active };
      if (!tool.window.webContents.isDestroyed()) tool.window.webContents.send('easyshot:record-progress', tool.data.recordingProgress);
    }
    return active;
  }
  clearRecordingAnnotation(): void {
    for (const tool of this.tools.values()) if (tool.data.kind === 'record-annotation' && !tool.window.webContents.isDestroyed()) tool.window.webContents.send('easyshot:record-annotation-clear');
    this.options.recordingAnnotation({ phase: 'clear' });
  }
  closeRecordingAnnotation(): void {
    this.recordingAnnotating = false;
    this.recordingDrawingSettings = { ...defaultRecordingDrawingSettings };
    for (const tool of [...this.tools.values()]) if (tool.data.kind === 'record-annotation' || tool.data.kind === 'record-drawing') tool.window.destroy();
  }
  async recordingDim(displays: Rect[], selection: Rect): Promise<void> {
    this.closeRecordingDim();
    try {
      await Promise.all(displays.map(async display => {
        const tool = this.create(nativeImage.createEmpty(), 'record-dim', display);
        tool.data.dimBands = recordingDimBands(display, selection).map(band => ({ ...band, x: band.x - display.x, y: band.y - display.y }));
        tool.titleKey = 'EasyShot 录制遮罩';
        tool.window.setTitle(t(tool.titleKey));
        tool.window.setIgnoreMouseEvents(true);
        try {
          await tool.window.loadFile(this.options.renderer, { query: { tool: 'record-dim' } });
          tool.window.setContentProtection(true);
          tool.window.showInactive();
        } catch (error) { tool.window.destroy(); throw error; }
      }));
    } catch (error) { this.closeRecordingDim(); throw error; }
  }
  closeRecordingDim(): void {
    for (const tool of [...this.tools.values()]) if (tool.data.kind === 'record-dim') tool.window.destroy();
  }
  async recordBar(error?: string): Promise<void> {
    const existing = this.recordBarTool;
    if (existing && !existing.window.isDestroyed()) { existing.window.show(); existing.window.focus(); return; }
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const width = Math.min(900, Math.max(620, area.width - 80)), height = 96;
    const tool = this.create(nativeImage.createEmpty(), 'record-bar', {
      x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + area.height - height - 26), width, height,
    });
    this.recordBarTool = tool;
    tool.data.promptHint = error;
    tool.data.recordingMode = this.recordBarTarget?.mode;
    tool.data.recordingLabel = this.recordBarTarget?.target.source.name;
    tool.data.recordingLaunchOptions = this.recordBarSession;
    tool.window.on('closed', () => { if (this.recordBarTool === tool) this.recordBarTool = undefined; });
    try {
      await tool.window.loadFile(this.options.renderer, { query: { tool: 'record-bar' } });
      if (this.recordBarTool !== tool || this.disposed) return;
      tool.window.show(); tool.window.focus();
    } catch (error) {
      this.closeRecordBar();
      throw error;
    }
  }
  async recordBarAction(action: 'screen' | 'window' | 'region' | 'camera' | 'screenshot' | 'more' | 'close', session?: RecordingLaunchOptions): Promise<void> {
    if (!this.recordBarTool) return;
    if (this.recordBarSelecting) {
      if (action === 'close') { this.endRegion(null); this.closeRecordBar(); }
      return;
    }
    if (action === 'camera') {
      const options = { cameraDevice: session?.cameraDevice ?? '', retainRaw: false, independentCursor: false, cameraOnly: true };
      const target: RecordingTarget = { source: { id: 'camera:only', kind: 'screen', name: t('仅摄像头'), thumbnail: '' }, session: options };
      this.recordBarSession = options;
      this.recordBarTarget = undefined;
      this.closeRecordBar(true);
      this.options.record('screen', target);
      return;
    }
    if (action === 'screen' || action === 'window' || action === 'region') {
      const tool = this.recordBarTool;
      const selected = this.recordBarTarget?.mode === action ? this.recordBarTarget.target : undefined;
      if (!selected) tool.window.hide();
      try {
        const target = selected ?? await this.options.selectRecordBarTarget(action);
        if (!target || this.recordBarTool !== tool) return;
        this.recordBarTarget = { mode: action, target };
        this.recordBarSession = session;
        this.closeRecordBar(true);
        this.options.record(action, { ...target, ...(session ? { session } : {}) });
      } finally {
        if (this.recordBarTool === tool && !tool.window.isDestroyed()) { tool.window.show(); tool.window.focus(); }
      }
      return;
    }
    this.closeRecordBar();
    if (action === 'screenshot') this.options.capture();
    else if (action === 'more') this.options.record();
  }
  closeRecordBar(preserveTarget = false): void {
    const tool = this.recordBarTool;
    this.recordBarTool = undefined;
    if (!preserveTarget) { this.recordBarTarget = undefined; this.recordBarSession = undefined; }
    if (tool && !tool.window.isDestroyed()) tool.window.destroy();
  }
  cancelRecordingCountdown(): void { if (this.countdown?.recording) this.endCountdown(false); }
  hidePins(): () => void {
    this.quickHides++; this.options.quickRestoreChanged(this.quickRestoreCount); this.scheduleQuickExpiry();
    const visible = [...this.tools.values()].filter(tool => (tool.data.kind === 'pin' || tool.data.kind === 'quick') && tool.window.isVisible());
    if (visible.some(tool => tool.data.kind === 'quick')) { this.quickAwaitingShow = true; this.endQuickFlights(); }
    visible.forEach(tool => tool.window.hide());
    let restored = false;
    return () => {
      if (restored) return;
      restored = true; this.quickHides--;
      visible.forEach(tool => { if (!this.disposed && !tool.window.isDestroyed() && tool.data.kind !== 'quick') tool.window.showInactive(); });
      if (!this.quickBlocked && this.quickAwaitingShow && this.quickTool) { this.quickAwaitingShow = false; this.quickTool.window.showInactive(); }
      this.options.quickRestoreChanged(this.quickRestoreCount); this.scheduleQuickExpiry();
    };
  }
  togglePins(): void {
    const pins = [...this.tools.values()].filter(tool => tool.data.kind === 'pin');
    const hide = pins.some(tool => tool.window.isVisible());
    pins.forEach(tool => hide ? tool.window.hide() : tool.window.showInactive());
  }
  closePins(): void { for (const tool of [...this.tools.values()]) if (tool.data.kind === 'pin') tool.window.close(); }
  applyLocale(): void {
    for (const tool of this.tools.values()) if (tool.titleKey) tool.window.setTitle(t(tool.titleKey));
  }
  dispose(): void { this.disposed = true; clearInterval(this.quickHealth); this.quickHealth = undefined; clearTimeout(this.quickTimer); this.quickClosed = []; this.endQuickFlights(); this.endCountdown(false); this.endRegion(null); this.finishColorPick(null, 0); this.closePins(); this.closeScrollMonitor(); this.closeRecordingMonitor(); this.closeRecordingCamera(); this.closeRecordingAnnotation(); this.closeRecordingDim(); this.closeRecordBar(); this.closeQuickAccess(); this.closeHistoryPanel(); }
}
