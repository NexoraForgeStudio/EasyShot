import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { X } from '@phosphor-icons/react';
import type { DesktopStatus } from '../shared/model';
import type { ShortcutAction, ShortcutPreferences } from '../shared/shortcuts';
import { acceleratorFromKeyboard, defaultShortcutPreferences, parseShortcutPreferences, shortcutActions, shortcutParts, systemReservedShortcut } from '../shared/shortcuts';
import { t } from '../shared/messages';
import { FeatureDialog } from './FeatureDialog';
import { InfoTip } from './InfoTip';

export function shortcutPreferencesNote(): string { return t('所有快捷键都在本机注册，保存后立即生效。点击组合键后按下新键，Esc 取消，Delete 清除；录制快捷键只在录制进行时占用。'); }

interface ShortcutRow { action: ShortcutAction; label: string; hint: string }
interface ShortcutGroup { title: string; rows: ShortcutRow[] }

function shortcutGroups(): ShortcutGroup[] {
  return [
    {
      title: t('截图'), rows: [
        { action: 'region', label: t('框选截图'), hint: t('框选屏幕上的一块区域并截图') },
        { action: 'fullscreen', label: t('全屏截图'), hint: t('截取鼠标所在屏幕的完整画面') },
        { action: 'activeWindow', label: t('当前窗口截图'), hint: t('截取当前最前面的窗口') },
        { action: 'repeat', label: t('再次截图'), hint: t('沿用上一次的选区立即截图') },
        { action: 'scroll', label: t('滚动截图'), hint: t('框选区域后自动拼接长图') },
        { action: 'sourcePicker', label: t('选择来源'), hint: t('从屏幕、窗口与区域里挑一个捕捉目标') },
      ],
    },
    {
      title: t('录制'), rows: [
        { action: 'recordScreen', label: t('录制屏幕'), hint: t('直接开始录制整个屏幕') },
        { action: 'recordWindow', label: t('录制窗口'), hint: t('选择窗口后开始录制') },
        { action: 'recordRegion', label: t('录制区域'), hint: t('框选区域后开始录制') },
        { action: 'recordPause', label: t('暂停／继续录制'), hint: t('录制过程中暂停或继续') },
        { action: 'recordStop', label: t('停止录制'), hint: t('录制过程中停止并打开预览') },
      ],
    },
    {
      title: t('识别'), rows: [
        { action: 'ocr', label: t('框选识别文字'), hint: t('框选区域识别屏幕上的文字') },
        { action: 'qr', label: t('框选识别二维码'), hint: t('框选区域识别二维码') },
      ],
    },
    {
      title: t('工具'), rows: [
        { action: 'annotate', label: t('开始标注'), hint: t('回到标注工作区') },
        { action: 'whiteboard', label: t('新建白板'), hint: t('打开一张纯白画布，立即开始标注') },
        { action: 'combine', label: t('拼接图片'), hint: t('把多张图片拼成一张继续标注') },
        { action: 'pickColor', label: t('屏幕取色'), hint: t('取屏幕上任意一点的颜色') },
        { action: 'recordBar', label: t('录制'), hint: t('打开录制工具条') },
        { action: 'editVideo', label: t('编辑视频'), hint: t('选择一段本地录屏进入编辑器') },
        { action: 'history', label: t('本地历史'), hint: t('浏览本机的截图与录屏') },
      ],
    },
    {
      title: t('贴图与浮窗'), rows: [
        { action: 'pinsToggle', label: t('显示／隐藏全部贴图'), hint: t('一次收起或放回所有贴图') },
        { action: 'pinsUnlock', label: t('解锁全部贴图'), hint: t('解除所有贴图的锁定') },
        { action: 'pinsClose', label: t('关闭全部贴图'), hint: t('关闭所有贴图窗口') },
        { action: 'quickRestore', label: t('恢复最近关闭浮层'), hint: t('重新打开最近关闭的快捷浮窗') },
      ],
    },
    {
      title: t('其他'), rows: [
        { action: 'show', label: t('打开 EasyShot'), hint: t('从任何应用唤回 EasyShot 窗口') },
      ],
    },
  ];
}

function recordingControlAction(action: ShortcutAction): boolean {
  return action === 'recordPause' || action === 'recordStop';
}

const modifierKeys = new Set(['Meta', 'Control', 'Alt', 'Shift']);

export function ShortcutPreferencesPanel({ close, saved, embedded = false }: { close?: () => void; saved?: () => void; embedded?: boolean }) {
  const [draft, setDraft] = useState<ShortcutPreferences>();
  const [baseline, setBaseline] = useState<ShortcutPreferences>();
  const [desktop, setDesktop] = useState<DesktopStatus>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [capturing, setCapturing] = useState<ShortcutAction>();
  const [captureError, setCaptureError] = useState('');
  const summary = useRef<HTMLParagraphElement>(null);
  const mac = navigator.platform.includes('Mac');

  async function load() {
    setLoading(true); setError('');
    try {
      const [preferences, status] = await Promise.all([window.easyshot.shortcutPreferences(), window.easyshot.desktopStatus()]);
      if (!preferences.ok) throw new Error(preferences.error);
      setDraft(preferences.value); setBaseline(preferences.value);
      if (status.ok) setDesktop(status.value);
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (error && !saving && !loading) summary.current?.focus(); }, [error, saving, loading]);
  function update(value: ShortcutPreferences) { setDraft(value); setError(''); setMessage(''); setCaptureError(''); }
  function assign(action: ShortcutAction, accelerator: string) {
    if (!draft) return;
    update({ shortcuts: { ...draft.shortcuts, [action]: accelerator } });
    setCapturing(undefined);
  }
  function ownerOf(accelerator: string, action: ShortcutAction): ShortcutRow | undefined {
    if (!draft) return undefined;
    for (const group of shortcutGroups()) for (const row of group.rows) {
      if (row.action !== action && draft.shortcuts[row.action] === accelerator) return row;
    }
    return undefined;
  }
  function capture(event: KeyboardEvent<HTMLButtonElement>, action: ShortcutAction) {
    if (capturing !== action) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') { setCapturing(undefined); setCaptureError(''); return; }
    if ((event.key === 'Delete' || event.key === 'Backspace') && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      assign(action, ''); return;
    }
    if (modifierKeys.has(event.key)) { setCaptureError(t('继续按住修饰键，再按一个字母、数字或功能键')); return; }
    const accelerator = acceleratorFromKeyboard(event, mac);
    if (!accelerator) { setCaptureError(t('快捷键需包含 Command／Ctrl，或使用 F1–F24')); return; }
    const owner = ownerOf(accelerator, action);
    if (owner) {
      setCaptureError(t('快捷键 {shortcut} 已被「{label}」使用', { shortcut: shortcutParts(accelerator, mac).join(' '), label: owner.label }));
      return;
    }
    assign(action, accelerator);
  }
  async function save() {
    if (!draft) return;
    setSaving(true); setError(''); setMessage('');
    setCapturing(undefined); setCaptureError('');
    try {
      const result = await window.easyshot.setShortcutPreferences(parseShortcutPreferences(draft));
      if (!result.ok) throw new Error(result.error);
      setDraft(result.value); setBaseline(result.value); setMessage(t('已保存快捷键'));
      const status = await window.easyshot.desktopStatus();
      if (status.ok) setDesktop(status.value);
      saved?.();
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setSaving(false); }
  }
  function restoreDefaults() {
    if (!draft) return;
    update(defaultShortcutPreferences());
    setCapturing(undefined);
  }
  const dirty = Boolean(draft && baseline && shortcutActions.some(action => draft.shortcuts[action] !== baseline.shortcuts[action]));
  const defaults = defaultShortcutPreferences();
  const differsFromDefaults = Boolean(draft && shortcutActions.some(action => draft.shortcuts[action] !== defaults.shortcuts[action]));

  function rowNote(row: ShortcutRow) {
    if (!draft) return undefined;
    const value = draft.shortcuts[row.action];
    if (value && systemReservedShortcut(value, mac)) return { tone: 'warning' as const, text: mac
      ? t('macOS 将 ⌘⇧3/4/5 保留给系统截图，EasyShot 可能收不到该组合键。')
      : t('Windows 将该组合键保留给系统，EasyShot 可能收不到；请改用 Ctrl 或 Alt 加字母与数字的组合。') };
    const status = desktop?.shortcuts.find(item => item.action === row.action);
    if (value && status && status.accelerator === value && baseline?.shortcuts[row.action] === value && !status.registered) {
      return { tone: 'warning' as const, text: t('系统未能注册该组合键，可能被其他应用占用；保存前请换一个组合键。') };
    }
    return undefined;
  }

  const content = <form className="feature-content shortcut-preferences" onSubmit={event => { event.preventDefault(); void save(); }}>
    <div className="shortcut-preferences-body">
      {loading && <p role="status">{t('正在加载快捷键…')}</p>}
      {error && <p className="feature-error" role="alert" tabIndex={-1} ref={summary}>{error}</p>}
      {draft && shortcutGroups().map(group => <fieldset key={group.title} disabled={loading || saving}>
        <legend>{group.title}</legend>
        <div className="shortcut-rows">{group.rows.map(row => {
          const value = draft.shortcuts[row.action];
          const note = rowNote(row);
          const active = capturing === row.action;
          return <div className="shortcut-row" key={row.action}>
            <div className="shortcut-row-text">
              <strong>{row.label}</strong>
              <span>{row.hint}{recordingControlAction(row.action) && <em>{t('录制时生效')}</em>}</span>
              {note && <span className={`shortcut-row-note ${note.tone}`}>{note.text}</span>}
              {active && captureError && <span className="shortcut-row-note error" role="alert">{captureError}</span>}
            </div>
            <div className="shortcut-row-controls">
              <button type="button" className={`shortcut-recorder${active ? ' capturing' : ''}`} aria-label={t('设置{label}快捷键', { label: row.label })}
                onClick={() => { if (active) { setCapturing(undefined); setCaptureError(''); } else { setCapturing(row.action); setCaptureError(''); setMessage(''); } }}
                onKeyDown={event => capture(event, row.action)}
                onBlur={() => { if (active) { setCapturing(undefined); setCaptureError(''); } }}>
                {active ? <span className="shortcut-capturing">{t('请按下新的组合键…')}</span>
                  : value ? <span className="shortcut-keys">{shortcutParts(value, mac).map((part, index) => <kbd key={index}>{part}</kbd>)}</span>
                  : <span className="shortcut-empty">{t('未启用')}</span>}
              </button>
              <button type="button" className="shortcut-clear" aria-label={t('清除{label}快捷键', { label: row.label })} disabled={!value || active}
                onClick={() => assign(row.action, '')}><X size={13} /></button>
            </div>
          </div>;
        })}</div>
      </fieldset>)}
      {draft && <p className="tip-row">{t('录入与冲突')}<InfoTip label={t('快捷键录入说明')}>{t('录入时按 Esc 取消，按 Delete 清除。组合键需包含 Command／Ctrl，或使用 F1–F24；仅按住修饰键不会生效。与系统或其他应用冲突时，保存会失败并保留原有设置。')}</InfoTip></p>}
    </div>
    <div className="feature-actions">
      {message && <p className="feature-success" role="status">{message}</p>}
      {!draft && !loading && <button className="button secondary" type="button" onClick={() => void load()}>{t('重新加载快捷键')}</button>}
      <button className="button secondary" type="button" disabled={loading || saving || !draft || !differsFromDefaults} onClick={restoreDefaults}>{t('恢复默认')}</button>
      <button className="button primary" type="submit" disabled={loading || saving || !draft || !dirty}>{saving ? t('正在保存…') : t('保存快捷键')}</button>
    </div>
  </form>;
  return embedded ? content : <FeatureDialog title={t('快捷键')} description={shortcutPreferencesNote()} close={close ?? (() => undefined)} preventClose={saving}>{content}</FeatureDialog>;
}
