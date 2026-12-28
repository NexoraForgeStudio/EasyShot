import { StudioModels } from './StudioModels';
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Cpu, Info, Keyboard, LockSimple, Monitor, Palette, PencilSimple, PushPin, Scan, SlidersHorizontal, Tray, X } from '@phosphor-icons/react';
import type { DesktopStatus } from '../shared/model';
import { t } from '../shared/messages';
import { BrandMark } from './BrandMark';
import { AppearanceControls } from './AppearanceControls';
import { LocaleControls } from './LocaleControls';
import { HistoryPreferencesPanel, historyPreferencesNote } from './HistoryPreferencesPanel';
import { RecognitionPreferencesPanel, recognitionPreferencesNote } from './RecognitionPreferencesPanel';
import { QuickAccessPreferencesPanel, quickAccessPreferencesNote } from './QuickAccessPreferencesPanel';
import { InboxPreferencesPanel, inboxPreferencesNote } from './InboxPreferencesPanel';
import { ShortcutPreferencesPanel, shortcutPreferencesNote } from './ShortcutPreferencesPanel';
import { OutputPreferencesPanel, outputPreferencesNote } from './OutputPreferencesPanel';
import { AnnotationDefaultsPanel, annotationDefaultsNote } from './AnnotationDefaultsPanel';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import { UpdatePanel } from './UpdatePanel';
import { SettingsBackupPanel } from './SettingsBackupPanel';
import { PermissionsPanel } from './PermissionsPanel';
import { InfoTip } from './InfoTip';
import type { CapturePreferences } from '../shared/model';

export type SettingsTab = 'general' | 'shortcuts' | 'capture' | 'output' | 'annotation' | 'inbox' | 'recognition' | 'models' | 'floating' | 'permissions' | 'about';

// Labels are resolved per render, so switching language repaints an already-open settings window.
function tabs(): { id: SettingsTab; label: string; icon: typeof SlidersHorizontal; note?: string }[] {
  return [
    { id: 'general', label: t('通用'), icon: SlidersHorizontal },
    { id: 'shortcuts', label: t('快捷键'), icon: Keyboard, note: shortcutPreferencesNote() },
    { id: 'capture', label: t('捕捉与历史'), icon: Monitor, note: historyPreferencesNote() },
    { id: 'output', label: t('输出与历史'), icon: Palette, note: outputPreferencesNote() },
    { id: 'annotation', label: t('标注'), icon: PencilSimple, note: annotationDefaultsNote() },
    { id: 'inbox', label: t('收件箱'), icon: Tray, note: inboxPreferencesNote() },
    { id: 'recognition', label: t('识别'), icon: Scan, note: recognitionPreferencesNote() },
    { id: 'models', label: t('AI 模型'), icon: Cpu },
    { id: 'floating', label: t('浮窗'), icon: PushPin, note: quickAccessPreferencesNote() },
    { id: 'permissions', label: t('权限'), icon: LockSimple },
    { id: 'about', label: t('关于'), icon: Info },
  ];
}

function shortcuts(): [string, string][] {
  return [
    [t('新建截图'), '⌘ N'],
    [t('框选截图'), '⌘ ⇧ 2'],
    [t('导入图片'), '⌘ O'],
    [t('打开项目'), '⇧ ⌘ O'],
    [t('保存／导出'), '⌘ S'],
    [t('复制图片'), '⌘ C'],
    [t('撤销／重做'), '⌘ Z / ⇧ ⌘ Z'],
  ];
}

export function SettingsPanel({ close, initialTab = 'general', historySaved, recognitionSaved }: {
  close: () => void; initialTab?: SettingsTab;
  historySaved: (preferences: CapturePreferences) => void;
  recognitionSaved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [desktop, setDesktop] = useState<DesktopStatus>();
  const [mask, setMask] = useState<{ supported: boolean; enabled: boolean }>();
  const [quickEnabled, setQuickEnabled] = useState<boolean>();
  const [recordingQuickEnabled, setRecordingQuickEnabled] = useState<boolean>();
  const [recordingQuickWorking, setRecordingQuickWorking] = useState(false);
  const [restorable, setRestorable] = useState(0);
  const [appVersion, setAppVersion] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => { dialog.current?.showModal(); }, []);
  function refresh() {
    return Promise.all([
      window.easyshot.desktopStatus(),
      window.easyshot.desktopMaskStatus(),
      window.easyshot.quickAccessEnabled(),
      window.easyshot.quickAccessRestoreCount(),
      window.easyshot.recordingQuickAccessEnabled(),
      window.easyshot.updateState(),
    ]).then(([desktopResult, maskResult, quickResult, restoreResult, recordingQuickResult, updateResult]) => {
      if (desktopResult.ok) setDesktop(desktopResult.value); else setError(desktopResult.error);
      if (maskResult.ok) setMask(maskResult.value); else setError(previous => previous || maskResult.error);
      if (quickResult.ok) setQuickEnabled(quickResult.value); else setError(previous => previous || quickResult.error);
      if (restoreResult.ok) setRestorable(restoreResult.value);
      if (recordingQuickResult.ok) setRecordingQuickEnabled(recordingQuickResult.value); else setError(previous => previous || recordingQuickResult.error);
      if (updateResult.ok) setAppVersion(updateResult.value.currentVersion); else setError(previous => previous || updateResult.error);
    }).catch(caught => setError(caught instanceof Error ? caught.message : String(caught)));
  }
  useEffect(() => { void refresh(); }, []);
  // The General tab repeats registration failures from the Shortcuts tab, so opening it re-reads the status.
  useEffect(() => { if (tab === 'general') void refresh(); }, [tab]);

  async function toggleMask(enabled: boolean) {
    const previous = mask;
    setMask(value => value && { ...value, enabled }); setError('');
    try {
      const result = await window.easyshot.setDesktopMaskEnabled(enabled);
      if (!result.ok) throw new Error(result.error);
    } catch (caught) {
      setMask(previous);
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }
  async function toggleQuick(enabled: boolean, recording = false) {
    const previous = recording ? recordingQuickEnabled : quickEnabled;
    const update = recording ? setRecordingQuickEnabled : setQuickEnabled;
    update(enabled); setError(''); setMessage('');
    if (recording) setRecordingQuickWorking(true);
    try {
      const result = await (recording ? window.easyshot.setRecordingQuickAccessEnabled(enabled) : window.easyshot.setQuickAccessEnabled(enabled));
      if (!result.ok) throw new Error(result.error);
    } catch (caught) {
      update(previous);
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally { if (recording) setRecordingQuickWorking(false); }
  }
  async function restore() {
    setError(''); setMessage('');
    try {
      const result = await window.easyshot.restoreQuickAccess();
      if (!result.ok) throw new Error(result.error);
      setRestorable(0);
      setMessage(t('已恢复 {count} 项快捷浮窗', { count: result.value }));
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  }
  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    const items = tabs();
    const index = items.findIndex(item => item.id === tab);
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'ArrowDown' ? (index + 1) % items.length
      : event.key === 'ArrowUp' ? (index + items.length - 1) % items.length
      : event.key === 'Home' ? 0 : items.length - 1;
    setTab(items[next].id);
    document.getElementById(`settings-tab-${items[next].id}`)?.focus();
  }
  const current = tabs().find(item => item.id === tab)!;

  return <dialog className="settings-dialog" ref={dialog} aria-label={t('设置')} onCancel={event => { event.preventDefault(); close(); }}>
    <div className="settings-shell">
      <nav className="settings-side" aria-label={t('设置分类')}>
        <h2>{t('设置')}</h2>
        <div role="tablist" aria-orientation="vertical" className="settings-tabs">
          {tabs().map(({ id, label, icon: Icon }) => <button key={id} id={`settings-tab-${id}`} role="tab" aria-selected={tab === id} aria-controls="settings-panel" tabIndex={tab === id ? 0 : -1} onKeyDown={navigate} onClick={() => setTab(id)}><Icon size={16} aria-hidden="true" />{label}</button>)}
        </div>
      </nav>
      <div className="settings-main">
        <header><div className="settings-title"><h2>{current.label}</h2>{current.note && <InfoTip label={t('{label}说明', { label: current.label })}>{current.note}</InfoTip>}</div><button className="icon-button" aria-label={t('关闭设置')} onClick={close}><X size={17} /></button></header>
        <div className="settings-content" id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${tab}`}>
          {error && <p className="settings-error" role="alert">{error}</p>}
          {message && <p className="feature-success" role="status">{message}</p>}
          {tab === 'models' && <StudioModels />}
          {tab === 'general' && <>
            <section className="settings-section">
              <h3>{t('界面语言')}</h3>
              <p>{t('当前为简体中文或英语，未来可扩展。所有窗口会同步切换。')}</p>
              <LocaleControls />
            </section>
            <section className="settings-section">
              <h3>{t('外观')}</h3>
              <p>{t('跟随系统，或固定为浅色、深色。所有窗口会同步切换。')}</p>
              <AppearanceControls />
            </section>
            <section className="settings-section">
              <h3>{t('截图')}</h3>
              <div className="settings-row">
                <div><strong>{t('截图时隐藏桌面图标')}</strong><span>{mask?.supported ? t('取帧时临时隐藏，完成后自动恢复') : t('当前系统不支持')}</span></div>
                <input type="checkbox" aria-label={t('截图时隐藏桌面图标')} checked={mask?.enabled ?? false} disabled={!mask?.supported} onChange={event => void toggleMask(event.currentTarget.checked)} />
              </div>
            </section>
            <section className="settings-section">
              <h3>{t('全局快捷键')}</h3>
              <p role={desktop?.error || desktop?.shortcuts.some(item => !item.registered) ? 'alert' : undefined}>
                {desktop?.error || (desktop?.shortcuts.some(item => !item.registered) ? t('全局快捷键注册失败：{accelerators}。请通过按钮或菜单操作。', { accelerators: desktop.shortcuts.filter(item => !item.registered).map(item => item.accelerator).join('、') }) : t('随时从任何应用开始截图或识别。'))}
              </p>
              <div className="settings-row">
                <div><strong>{t('自定义快捷键')}</strong><span>{t('截图、滚动、录制与识别都可以改成自己的组合键')}</span></div>
                <button className="button secondary" onClick={() => setTab('shortcuts')}>{t('管理快捷键')}</button>
              </div>
            </section>
          </>}
          {tab === 'shortcuts' && <ShortcutPreferencesPanel embedded saved={refresh} />}
          {tab === 'capture' && <HistoryPreferencesPanel embedded saved={historySaved} />}
          {tab === 'output' && <OutputPreferencesPanel embedded />}
          {tab === 'annotation' && <AnnotationDefaultsPanel embedded />}
          {tab === 'inbox' && <InboxPreferencesPanel />}
          {tab === 'recognition' && <RecognitionPreferencesPanel embedded saved={recognitionSaved} />}
          {tab === 'floating' && <>
            <section className="settings-section">
              <h3>{t('截图后自动显示')}</h3>
              <div className="settings-row">
                <div><strong>{t('显示快捷浮窗')}</strong><span>{t('新截图自动堆叠在屏幕边缘')}</span></div>
                <input type="checkbox" aria-label={t('自动显示截图快捷浮窗')} checked={quickEnabled ?? false} disabled={quickEnabled === undefined} onChange={event => void toggleQuick(event.currentTarget.checked)} />
              </div>
              <div className="settings-row">
                <div><strong>{t('录制完成后显示快捷浮窗')}</strong></div>
                <input type="checkbox" aria-label={t('自动显示录屏快捷浮窗')} checked={recordingQuickEnabled ?? false} disabled={recordingQuickEnabled === undefined || recordingQuickWorking} onChange={event => void toggleQuick(event.currentTarget.checked, true)} />
              </div>
              <div className="settings-row">
                <div><strong>{t('恢复最近关闭的浮层')}</strong><span>{t('本次运行中关闭的条目最多保留 5 项')}</span></div>
                <button className="button secondary" disabled={!restorable} onClick={() => void restore()}>{restorable ? t('恢复 {count} 项', { count: restorable }) : t('恢复')}</button>
              </div>
            </section>
            <QuickAccessPreferencesPanel embedded />
          </>}
          {tab === 'permissions' && <PermissionsPanel />}
          {tab === 'about' && <>
            <div className="settings-about"><span className="brand-mark"><BrandMark size={24} /></span><div><strong>EasyShot</strong><span>{appVersion ? t('版本 {version}', { version: appVersion }) : t('正在读取…')}</span></div></div>
            <UpdatePanel />
            <section className="settings-section">
              <h3>{t('本地优先')}</h3>
              <p>{t('截图、项目、录屏与识别结果都在这台电脑上处理。EasyShot 不会上传你的图片。')}</p>
              <div className="settings-row"><div><strong>{t('存储位置')}</strong><span>{t('由 EasyShot 管理的本地应用数据目录')}</span></div><LockSimple size={16} aria-hidden="true" /></div>
            </section>
            <section className="settings-section">
              <h3>{t('常用快捷键')}</h3>
              <div className="settings-shortcuts">{shortcuts().map(([label, key]) => <div key={label}><span>{label}</span><kbd>{key}</kbd></div>)}</div>
            </section>
            <DiagnosticsPanel />
            <SettingsBackupPanel />
          </>}
        </div>
      </div>
    </div>
  </dialog>;
}
