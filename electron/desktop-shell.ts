import { app, dialog, globalShortcut, Menu, nativeImage, Tray } from 'electron';
import type { BrowserWindow } from 'electron';
import type { DesktopAction, DesktopStatus, RecordingControlAction, RecordingProgress } from '../src/shared/model.js';
import type { ShortcutAction, ShortcutPreferences } from '../src/shared/shortcuts.js';
import { defaultShortcutPreferences, shortcutActions } from '../src/shared/shortcuts.ts';
import { t } from '../src/shared/messages/index.ts';
import type { ShortcutChange } from './shortcut-preferences.js';
import { perfStart } from './perf.js';

// Menu items are looked up by id, so a language change relabels the live native menu in place
// instead of rebuilding it and losing the recording state that setup and clicks have set on it.
const menuLabels: ReadonlyArray<readonly [id: string, key: string]> = [
  ['desktop-show', '打开 EasyShot'],
  ['capture-region', '框选截图'],
  ['capture-fullscreen', '全屏截图'],
  ['capture-active-window', '当前窗口截图'],
  ['capture-scroll', '滚动截图…'],
  ['capture-picker', '选择来源…'],
  ['capture-repeat', '重复上次选区'],
  ['recognize', '识别'],
  ['recognize-ocr', '识别文字'],
  ['recognize-qr', '识别二维码'],
  ['tools', '工具'],
  ['open-annotate', '开始标注'],
  ['open-whiteboard', '新建白板'],
  ['combine-images', '拼接图片…'],
  ['pick-color', '屏幕取色'],
  ['record', '录制'],
  ['record-bar', '录制…'],
  ['edit-video', '编辑视频…'],
  ['pins', '贴图与浮窗'],
  ['pins-toggle', '显示／隐藏全部'],
  ['pins-unlock', '解锁全部贴图'],
  ['pins-close', '关闭全部'],
  ['quick-restore', '恢复最近关闭浮层'],
  ['history', '本地历史'],
  ['settings-menu', '设置'],
  ['shortcut-settings', '快捷键…'],
  ['settings', '偏好设置…'],
  ['more-settings', '更多设置'],
  ['history-settings', '截图与历史…'],
  ['recognition-settings', '识别…'],
  ['quick-settings', '快捷浮窗…'],
  ['inbox-settings', '收件箱…'],
  ['check-updates', '检查更新…'],
  ['quit', '退出 EasyShot'],
];
const applicationLabels: ReadonlyArray<readonly [id: string, key: string]> = [
  ['capture', '捕捉'], ['edit', '编辑'], ['window', '窗口'], ['help', '帮助'], ['about-easyshot', '关于 EasyShot'],
];
const alwaysOnActions = shortcutActions.filter(action => action !== 'recordPause' && action !== 'recordStop');
const isRecordingAction = (action: ShortcutAction): action is 'recordPause' | 'recordStop' => action === 'recordPause' || action === 'recordStop';

function sdSegment2D(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax, vy = by - ay;
  const wx = px - ax, wy = py - ay;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / (vx * vx + vy * vy)));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function renderTrayBitmap(size: number): Buffer {
  const pixels = Buffer.alloc(size * size * 4);
  const scale = 24 / size;
  const aa = scale * 0.9;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = (x + 0.5) * scale;
      const py = (y + 0.5) * scale;
      // Symmetry into top-left quadrant of 24x24 viewBox
      const qx = px < 12 ? px : 24 - px;
      const qy = py < 12 ? py : 24 - py;
      // Rounded viewfinder corner bracket: corner at (4, 4), radius 1.8 -> arc center (5.8, 5.8), legs to 8.5
      const dVert = sdSegment2D(qx, qy, 4, 5.8, 4, 8.5);
      const dHorz = sdSegment2D(qx, qy, 5.8, 4, 8.5, 4);
      const dArc = (qx <= 5.8 && qy <= 5.8) ? Math.abs(Math.hypot(qx - 5.8, qy - 5.8) - 1.8) : Infinity;
      const dBracket = Math.min(dVert, dHorz, dArc) - 1.05;
      // Optical shutter ring at (12, 12), r=4.6, half-stroke=0.98
      const distCenter = Math.hypot(px - 12, py - 12);
      const dRing = Math.abs(distCenter - 4.6) - 0.98;
      // Central shutter iris core at (12, 12), r=1.7
      const dCore = distCenter - 1.7;
      const d = Math.min(dBracket, dRing, dCore);
      const alpha = Math.max(0, Math.min(1, 0.5 - d / aa));
      if (alpha > 0) {
        const index = (y * size + x) * 4;
        // BGRA / RGBA neutral space-graphite (#1D1D1F) template pixels
        pixels[index] = 29;
        pixels[index + 1] = 29;
        pixels[index + 2] = 31;
        pixels[index + 3] = Math.round(alpha * 255);
      }
    }
  }
  return pixels;
}

export class DesktopShell {
  private tray?: Tray;
  private status: DesktopStatus = { tray: false, shortcuts: [] };
  private dispatch?: (action: DesktopAction) => void;
  private menu?: Menu;
  private menuActions?: {
    show: () => void; region: () => void; fullscreen: () => void; activeWindow: () => void; scroll: () => void; capture: () => void; repeat: () => void;
    annotate: () => void; whiteboard: () => void; combine: () => void; editVideo: () => void; history: () => void; settings: () => void;
    recordBar: () => void; pickColor: () => void; togglePins: () => void; closePins: () => void; restoreQuick: () => void; unlockPins?: () => void;
  };
  private shortcuts = new Map<string, ShortcutAction>();
  // A global key runs the very closure its menu row calls, so the two cannot drift apart.
  private shortcutRunners: Partial<Record<ShortcutAction, () => void>> = {};
  private recordingShortcuts = new Map<string, 'recordPause' | 'recordStop'>();
  private shortcutPreferences: ShortcutPreferences = defaultShortcutPreferences();
  private shortcutError?: string;
  private recordingControl?: (action: RecordingControlAction) => void;
  private recordingProgress?: RecordingProgress;
  private quickRestoreCount = 0;
  private reveal?: () => void;
  setup(window: BrowserWindow, action: (action: DesktopAction) => void, togglePins: () => void, closePins: () => void, restoreQuick: () => void, openRecordBar: () => void, unlockPins: (() => void) | undefined, pickColor: () => void, openHistoryPanel: () => void): void {
    const show = () => { if (window.isMinimized()) window.restore(); window.show(); window.focus(); };
    this.reveal = show;
    this.dispatch = event => { show(); action(event); };
    const go = (event: DesktopAction) => { show(); action(event); };
    // Direct capture must not steal focus from the target window or reveal an
    // old editor. The renderer reveals only the new image when requested.
    const capture = (event: DesktopAction) => action(event);
    this.menuActions = {
      show,
      region: () => capture({ type: 'region' }),
      fullscreen: () => capture({ type: 'capture-fullscreen' }),
      activeWindow: () => capture({ type: 'capture-active-window' }),
      scroll: () => go({ type: 'scroll' }),
      capture: () => go({ type: 'capture' }),
      repeat: () => capture({ type: 'repeat' }),
      annotate: () => go({ type: 'annotate' }),
      whiteboard: () => go({ type: 'whiteboard' }),
      combine: () => go({ type: 'combine-images' }),
      editVideo: () => go({ type: 'edit-video' }),
      history: openHistoryPanel,
      settings: () => go({ type: 'settings' }),
      recordBar: openRecordBar,
      pickColor,
      togglePins, closePins, restoreQuick, unlockPins,
    };
    const row = this.menuActions;
    this.shortcutRunners = {
      show, region: row.region, fullscreen: row.fullscreen, activeWindow: row.activeWindow, scroll: row.scroll,
      sourcePicker: row.capture, repeat: row.repeat, ocr: () => go({ type: 'ocr' }), qr: () => go({ type: 'qr' }),
      annotate: row.annotate, whiteboard: row.whiteboard, combine: row.combine, pickColor: row.pickColor, recordBar: row.recordBar,
      editVideo: row.editVideo, history: row.history, pinsToggle: row.togglePins, pinsUnlock: () => row.unlockPins?.(),
      pinsClose: row.closePins, quickRestore: row.restoreQuick,
      recordScreen: () => go({ type: 'record', mode: 'screen' }), recordWindow: () => go({ type: 'record', mode: 'window' }),
      recordRegion: () => go({ type: 'record', mode: 'region' }),
    };
    const menu = this.buildMenu();
    this.menu = menu;
    try {
      const icon = nativeImage.createFromBitmap(renderTrayBitmap(18), { width: 18, height: 18 });
      icon.addRepresentation({ scaleFactor: 2, width: 36, height: 36, buffer: renderTrayBitmap(36) });
      if (process.platform === 'darwin') icon.setTemplateImage(true);
      this.tray = new Tray(icon);
      this.tray.setToolTip(t('EasyShot · 本地截图'));
      this.tray.setContextMenu(menu);
      this.tray.on('double-click', show);
      this.status.tray = true;
    } catch (error) {
      console.error('[EasyShot:tray]', error);
      this.status.error = `无法创建托盘：${error instanceof Error ? error.message : String(error)}`;
    }
    this.installApplicationMenu(menu);
    if (process.platform !== 'darwin') { window.setAutoHideMenuBar(false); window.setMenuBarVisibility(true); }
  }
  // The capture menu is shared by the menu bar and the tray, so both are installed together. The
  // application Menu cannot gain or lose items in place, which is why a binding change builds a new
  // one instead of editing the capture submenu.
  private installApplicationMenu(capture: Menu): void {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ label: 'EasyShot', submenu: [{ role: 'about' as const }, { type: 'separator' as const }, { role: 'quit' as const }] }] : []),
      { id: 'capture', label: t('捕捉'), submenu: capture },
      { id: 'edit', label: t('编辑'), submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      { id: 'window', label: t('窗口'), submenu: [{ role: 'minimize' }, { role: 'close' }] },
      // Windows has no global menu bar, so the in-window bar needs the About/Help entry every Windows app has.
      ...(process.platform === 'darwin' ? [] : [{ id: 'help', label: t('帮助'), submenu: [{
        id: 'about-easyshot', label: t('关于 EasyShot'), click: () => {
          void dialog.showMessageBox({ type: 'info', title: 'EasyShot', message: `EasyShot ${app.getVersion()}`, detail: t('本地截图、屏幕录制与实时标注'), buttons: [t('好')] });
        },
      }] }]),
    ]));
  }
  // Native menu items only accept an accelerator at construction, so a binding change rebuilds the
  // menu and reapplies what clicks, recording state and the quick-restore count set on the old items.
  // The dropdown has to stay shorter than the space under the menu bar: Windows clamps an over-tall
  // popup to the top of the screen, where the row under the pointer is activated on mouse-up and the
  // menu vanishes as soon as it opens. Secondary actions therefore live in grouped submenus.
  private buildMenu(): Menu {
    const action = this.menuActions!;
    return Menu.buildFromTemplate([
      { id: 'recording-status', label: t('准备录制'), enabled: false, visible: false },
      { id: 'recording-pause', label: t('暂停录制'), visible: false, accelerator: this.activeAccelerator('recordPause'), registerAccelerator: false },
      { id: 'recording-stop', label: t('停止并预览'), visible: false, accelerator: this.activeAccelerator('recordStop'), registerAccelerator: false },
      { id: 'recording-separator', type: 'separator', visible: false },
      { id: 'desktop-show', label: t('打开 EasyShot'), accelerator: this.activeAccelerator('show'), registerAccelerator: false, click: action.show },
      { type: 'separator' },
      { id: 'capture-region', label: t('框选截图'), accelerator: this.activeAccelerator('region'), registerAccelerator: false, click: action.region },
      { id: 'capture-fullscreen', label: t('全屏截图'), accelerator: this.activeAccelerator('fullscreen'), registerAccelerator: false, click: action.fullscreen },
      { id: 'capture-active-window', label: t('当前窗口截图'), accelerator: this.activeAccelerator('activeWindow'), registerAccelerator: false, click: action.activeWindow },
      { id: 'capture-scroll', label: t('滚动截图…'), accelerator: this.activeAccelerator('scroll'), registerAccelerator: false, click: action.scroll },
      { id: 'capture-picker', label: t('选择来源…'), accelerator: this.activeAccelerator('sourcePicker'), registerAccelerator: false, click: action.capture },
      { id: 'capture-repeat', label: t('重复上次选区'), accelerator: this.activeAccelerator('repeat'), registerAccelerator: false, click: action.repeat },
      { type: 'separator' },
      { id: 'recognize', label: t('识别'), submenu: [
        { id: 'recognize-ocr', label: t('识别文字'), accelerator: this.activeAccelerator('ocr'), registerAccelerator: false, click: () => this.dispatch?.({ type: 'ocr' }) },
        { id: 'recognize-qr', label: t('识别二维码'), accelerator: this.activeAccelerator('qr'), registerAccelerator: false, click: () => this.dispatch?.({ type: 'qr' }) },
      ] },
      { id: 'tools', label: t('工具'), submenu: [
        { id: 'open-annotate', label: t('开始标注'), accelerator: this.activeAccelerator('annotate'), registerAccelerator: false, click: action.annotate },
        { id: 'open-whiteboard', label: t('新建白板'), accelerator: this.activeAccelerator('whiteboard'), registerAccelerator: false, click: action.whiteboard },
        { id: 'combine-images', label: t('拼接图片…'), accelerator: this.activeAccelerator('combine'), registerAccelerator: false, click: action.combine },
        { id: 'pick-color', label: t('屏幕取色'), accelerator: this.activeAccelerator('pickColor'), registerAccelerator: false, click: action.pickColor },
      ] },
      { id: 'record', label: t('录制'), submenu: [
        { id: 'record-bar', label: t('录制…'), accelerator: this.activeAccelerator('recordBar'), registerAccelerator: false, click: action.recordBar },
        { id: 'edit-video', label: t('编辑视频…'), accelerator: this.activeAccelerator('editVideo'), registerAccelerator: false, click: action.editVideo },
      ] },
      { type: 'separator' },
      { id: 'pins', label: t('贴图与浮窗'), submenu: [
        { id: 'pins-toggle', label: t('显示／隐藏全部'), accelerator: this.activeAccelerator('pinsToggle'), registerAccelerator: false, click: action.togglePins },
        { id: 'pins-unlock', label: t('解锁全部贴图'), accelerator: this.activeAccelerator('pinsUnlock'), registerAccelerator: false, click: () => action.unlockPins?.() },
        { id: 'pins-close', label: t('关闭全部'), accelerator: this.activeAccelerator('pinsClose'), registerAccelerator: false, click: action.closePins },
        { type: 'separator' },
        { id: 'quick-restore', label: t('恢复最近关闭浮层'), enabled: this.quickRestoreCount > 0, accelerator: this.activeAccelerator('quickRestore'), registerAccelerator: false, click: action.restoreQuick },
      ] },
      { id: 'history', label: t('本地历史'), accelerator: this.activeAccelerator('history'), registerAccelerator: false, click: action.history },
      { type: 'separator' },
      { id: 'settings-menu', label: t('设置'), submenu: [
        { id: 'shortcut-settings', label: t('快捷键…'), click: () => this.dispatch?.({ type: 'shortcut-settings' }) },
        { id: 'settings', label: t('偏好设置…'), accelerator: process.platform === 'darwin' ? 'Command+,' : 'Control+,', registerAccelerator: false, click: action.settings },
        { type: 'separator' },
        { id: 'more-settings', label: t('更多设置'), submenu: [
          { id: 'history-settings', label: t('截图与历史…'), click: () => this.dispatch?.({ type: 'history-settings' }) },
          { id: 'recognition-settings', label: t('识别…'), click: () => this.dispatch?.({ type: 'recognition-settings' }) },
          { id: 'quick-settings', label: t('快捷浮窗…'), click: () => this.dispatch?.({ type: 'quick-settings' }) },
          { id: 'inbox-settings', label: t('收件箱…'), click: () => this.dispatch?.({ type: 'inbox-settings' }) },
        ] },
        { type: 'separator' },
        { id: 'check-updates', label: t('检查更新…'), click: () => this.dispatch?.({ type: 'check-updates' }) },
      ] },
      { type: 'separator' },
      { id: 'quit', label: t('退出 EasyShot'), click: () => app.quit() },
    ]);
  }
  private rebuildMenu(): void {
    if (!this.menuActions) return;
    const menu = this.buildMenu();
    this.menu = menu;
    if (this.recordingControl) this.wireRecordingClicks();
    if (this.recordingProgress) this.updateRecordingControls(this.recordingProgress);
    this.tray?.setContextMenu(menu);
    this.installApplicationMenu(menu);
  }
  private wireRecordingClicks(): void {
    const pause = this.menu?.getMenuItemById('recording-pause');
    const stop = this.menu?.getMenuItemById('recording-stop');
    if (pause) pause.click = () => this.recordingControl?.(this.recordingProgress?.state === 'paused' ? 'resume' : 'pause');
    if (stop) stop.click = () => this.recordingControl?.('stop');
  }
  // Relabels what the main process put on screen: the capture menu, the menu bar headings it owns,
  // and the tray title and tooltip, which follow the recording state rather than a fixed key.
  applyLocale(): void {
    const application = Menu.getApplicationMenu();
    for (const [id, key] of applicationLabels) {
      const item = application?.getMenuItemById(id);
      if (item) item.label = t(key);
    }
    if (!this.menu) return;
    for (const [id, key] of menuLabels) {
      const item = this.menu.getMenuItemById(id);
      if (item) item.label = t(key);
    }
    if (this.recordingProgress) this.updateRecordingControls(this.recordingProgress);
    else {
      if (process.platform === 'darwin') this.tray?.setTitle('');
      this.tray?.setToolTip(t('EasyShot · 本地截图'));
    }
  }
  showWindow(): void { this.reveal?.(); }
  setQuickRestoreCount(count: number): void {
    this.quickRestoreCount = count;
    const item = this.menu?.getMenuItemById('quick-restore');
    if (item) item.enabled = count > 0;
  }
  // Displaying a key the system refused would make the menu lie, so only live registrations surface.
  private activeAccelerator(action: ShortcutAction): string | undefined {
    const accelerator = this.shortcutPreferences.shortcuts[action];
    if (!accelerator) return undefined;
    return this.shortcuts.get(accelerator) === action || this.recordingShortcuts.get(accelerator) === action ? accelerator : undefined;
  }
  // Startup registration is per key: one key taken by another app must not cost the user every
  // other shortcut. Saving from the settings panel goes through prepare() and is all-or-nothing.
  installShortcuts(preferences: ShortcutPreferences): void {
    for (const key of [...this.shortcuts.keys(), ...this.recordingShortcuts.keys()]) globalShortcut.unregister(key);
    this.shortcuts.clear();
    this.recordingShortcuts.clear();
    this.shortcutPreferences = preferences;
    for (const action of alwaysOnActions) this.registerAction(action, preferences.shortcuts[action]);
    if (this.recordingControl) for (const action of ['recordPause', 'recordStop'] as const) this.registerAction(action, preferences.shortcuts[action]);
    this.rebuildMenu();
  }
  prepareShortcuts(preferences: ShortcutPreferences): ShortcutChange {
    const wanted = this.wanted(preferences);
    const prepared: string[] = [];
    try {
      for (const [accelerator] of wanted) {
        if (this.shortcuts.has(accelerator) || this.recordingShortcuts.has(accelerator)) continue;
        if (globalShortcut.isRegistered(accelerator) || !globalShortcut.register(accelerator, () => this.fire(accelerator))) {
          throw new Error(`无法注册 ${accelerator}，请关闭占用该组合键的应用或改按其他组合键`);
        }
        prepared.push(accelerator);
      }
    } catch (error) {
      prepared.forEach(key => globalShortcut.unregister(key));
      throw error;
    }
    return {
      commit: () => {
        for (const key of [...this.shortcuts.keys(), ...this.recordingShortcuts.keys()]) if (!wanted.has(key)) globalShortcut.unregister(key);
        this.shortcuts.clear();
        this.recordingShortcuts.clear();
        for (const [accelerator, action] of wanted) {
          if (isRecordingAction(action)) this.recordingShortcuts.set(accelerator, action);
          else this.shortcuts.set(accelerator, action);
        }
        this.shortcutPreferences = preferences;
        this.shortcutError = undefined;
        this.rebuildMenu();
      },
      rollback: () => prepared.forEach(key => globalShortcut.unregister(key)),
    };
  }
  private wanted(preferences: ShortcutPreferences): Map<string, ShortcutAction> {
    const wanted = new Map<string, ShortcutAction>();
    for (const action of alwaysOnActions) {
      const accelerator = preferences.shortcuts[action];
      if (accelerator) wanted.set(accelerator, action);
    }
    if (this.recordingControl) for (const action of ['recordPause', 'recordStop'] as const) {
      const accelerator = preferences.shortcuts[action];
      if (accelerator) wanted.set(accelerator, action);
    }
    return wanted;
  }
  private registerAction(action: ShortcutAction, accelerator: string): void {
    if (!accelerator || this.shortcuts.has(accelerator) || this.recordingShortcuts.has(accelerator)) return;
    if (!globalShortcut.register(accelerator, () => this.fire(accelerator))) {
      console.error('[EasyShot:shortcut]', `无法注册 ${accelerator}，可能与其他应用冲突`);
      return;
    }
    if (isRecordingAction(action)) this.recordingShortcuts.set(accelerator, action);
    else this.shortcuts.set(accelerator, action);
  }
  private fire(accelerator: string): void {
    perfStart(`shortcut ${accelerator}`);
    const action = this.shortcuts.get(accelerator);
    if (action) {
      this.shortcutRunners[action]?.();
      return;
    }
    const control = this.recordingShortcuts.get(accelerator);
    if (control === 'recordStop') this.recordingControl?.('stop');
    else if (control === 'recordPause' && (this.recordingProgress?.state === 'recording' || this.recordingProgress?.state === 'paused')) {
      this.recordingControl?.(this.recordingProgress.state === 'paused' ? 'resume' : 'pause');
    }
  }
  beginRecordingControls(control: (action: RecordingControlAction) => void): void {
    this.endRecordingControls();
    if (!this.menu?.getMenuItemById('recording-pause') || !this.menu?.getMenuItemById('recording-stop')) throw new Error('桌面录制菜单尚未就绪');
    this.recordingControl = control;
    for (const action of ['recordPause', 'recordStop'] as const) {
      const accelerator = this.shortcutPreferences.shortcuts[action];
      if (!accelerator || this.shortcuts.has(accelerator) || this.recordingShortcuts.has(accelerator)) continue;
      if (globalShortcut.register(accelerator, () => this.fire(accelerator))) this.recordingShortcuts.set(accelerator, action);
      else console.error('[EasyShot:record-shortcut]', `无法注册 ${accelerator}；请使用菜单栏控制录制`);
    }
    // Rebuilt after registration so the pause/stop rows show the keys that just became live.
    this.rebuildMenu();
    this.updateRecordingControls({ state: 'preparing', elapsedMs: 0 });
  }
  hasRecordingStop(): boolean { return !!this.tray || [...this.recordingShortcuts.values()].includes('recordStop'); }
  updateRecordingControls(progress: RecordingProgress): void {
    this.recordingProgress = progress;
    const time = `${Math.floor(progress.elapsedMs / 60000).toString().padStart(2, '0')}:${Math.floor(progress.elapsedMs / 1000 % 60).toString().padStart(2, '0')}`;
    const label = progress.state === 'recording' ? t('录制 {time}', { time }) : progress.state === 'paused' ? t('暂停 {time}', { time }) : progress.state === 'finishing' ? t('正在保存录制…') : t('正在准备录制…');
    if (process.platform === 'darwin') this.tray?.setTitle(label);
    this.tray?.setToolTip(t('EasyShot · {label}', { label }));
    for (const id of ['recording-status', 'recording-pause', 'recording-stop', 'recording-separator']) {
      const item = this.menu?.getMenuItemById(id);
      if (item) item.visible = true;
    }
    const status = this.menu?.getMenuItemById('recording-status');
    if (status) status.label = label;
    const pause = this.menu?.getMenuItemById('recording-pause');
    if (pause) { pause.label = progress.state === 'paused' ? t('继续录制') : t('暂停录制'); pause.enabled = progress.state === 'recording' || progress.state === 'paused'; }
    const stop = this.menu?.getMenuItemById('recording-stop');
    if (stop) { stop.label = progress.state === 'preparing' ? t('取消启动') : t('停止并预览'); stop.enabled = progress.state !== 'finishing'; }
  }
  endRecordingControls(): void {
    this.recordingShortcuts.forEach((_action, key) => globalShortcut.unregister(key)); this.recordingShortcuts.clear();
    this.recordingControl = undefined;
    this.recordingProgress = undefined;
    this.rebuildMenu();
    if (process.platform === 'darwin') this.tray?.setTitle('');
    this.tray?.setToolTip(t('EasyShot · 本地截图'));
  }
  reportShortcutError(message: string): void { this.shortcutError = `快捷键偏好加载失败：${message}。请使用菜单或重新保存快捷键。`; }
  reportRecognitionError(message: string): void { this.status.error = `识别偏好加载失败：${message}。已使用默认识别设置。`; }
  getStatus(): DesktopStatus {
    const shortcuts = shortcutActions.flatMap(action => {
      const accelerator = this.shortcutPreferences.shortcuts[action];
      if (!accelerator) return [];
      if (isRecordingAction(action) && !this.recordingShortcuts.has(accelerator)) return [];
      const registered = this.shortcuts.get(accelerator) === action || this.recordingShortcuts.get(accelerator) === action;
      return [{ action, accelerator, registered }];
    });
    return {
      ...this.status,
      error: [this.status.error, this.shortcutError].filter(Boolean).join('；') || undefined,
      shortcuts,
    };
  }
  dispose(): void {
    this.endRecordingControls();
    this.shortcuts.forEach((_action, key) => globalShortcut.unregister(key));
    this.shortcuts.clear();
    this.tray?.destroy();
  }
}
