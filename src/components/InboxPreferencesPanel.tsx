import { useEffect, useRef, useState } from 'react';
import { FolderSimple, Trash } from '@phosphor-icons/react';
import type { InboxPreferences, InboxSystemStatus } from '../shared/model';
import { inboxFolderLimit, parseInboxPreferences } from '../shared/inbox';
import { t } from '../shared/messages';
import { InfoTip } from './InfoTip';

const isMac = navigator.platform.includes('Mac');
const isWindows = navigator.platform.includes('Win');

export function inboxPreferencesNote(): string {
  return t('收件箱接收系统截图、文件夹图片与剪贴板图片；收件箱内的源文件导入后删除，别处的文件保留。');
}

export function InboxPreferencesPanel() {
  const [draft, setDraft] = useState<InboxPreferences>();
  const [system, setSystem] = useState<InboxSystemStatus>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const summary = useRef<HTMLParagraphElement>(null);

  async function load() {
    setLoading(true); setError('');
    try {
      const [result, status] = await Promise.all([window.easyshot.inboxPreferences(), window.easyshot.inboxSystemStatus()]);
      if (!result.ok) throw new Error(result.error);
      setDraft(result.value);
      if (!status.ok) throw new Error(status.error);
      setSystem(status.value);
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (error && !saving && !loading) summary.current?.focus(); }, [error, saving, loading]);
  function update(value: InboxPreferences) { setDraft(value); setError(''); setMessage(''); }

  async function refreshSystem() {
    setError('');
    try {
      const result = await window.easyshot.inboxSystemStatus();
      if (!result.ok) throw new Error(result.error);
      setSystem(result.value);
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  }

  async function addFolder() {
    if (!draft) return;
    setError(''); setMessage('');
    try {
      const result = await window.easyshot.chooseInboxFolder();
      if (!result.ok) throw new Error(result.error);
      const path = result.value?.replace(/[\\/]+$/, '');
      if (!path) return;
      if (draft.folders.includes(path)) { setMessage(t('该文件夹已在监听列表中')); return; }
      if (draft.folders.length >= inboxFolderLimit) { setError(t('最多监听 3 个文件夹')); return; }
      update({ ...draft, folders: [...draft.folders, path] });
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  }

  async function save() {
    if (!draft) return;
    setSaving(true); setError(''); setMessage('');
    try {
      const value = parseInboxPreferences({
        ...draft, systemCapture: isMac || isWindows ? draft.systemCapture : false,
        watchDesktop: isMac ? draft.watchDesktop : false,
      });
      const result = await window.easyshot.setInboxPreferences(value);
      if (!result.ok) throw new Error(result.error);
      setDraft(result.value); setMessage(t('已保存收件箱设置'));
      const status = await window.easyshot.inboxSystemStatus();
      if (status.ok) setSystem(status.value);
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { setSaving(false); }
  }

  return <form className="feature-content recognition-preferences" onSubmit={event => { event.preventDefault(); void save(); }}>
    <div className="recognition-preferences-body">
      {loading && <p role="status">{t('正在加载收件箱设置…')}</p>}
      {error && <p className="feature-error" role="alert" tabIndex={-1} ref={summary}>{error}</p>}
      {draft && <fieldset disabled={loading || saving}>
        <legend>{t('自动接收')}</legend>
        <div className="settings-row inbox-row">
          <div><strong>{isWindows ? t('自动导入系统截图') : t('接管系统截图')}</strong><span>{isMac ? t('macOS 截图直接进入 EasyShot 收件箱，退出时恢复原设置') : isWindows ? t('监听 Windows 系统截图目录中的新图片，不修改系统设置、不删除原文件') : t('当前系统不支持系统截图接管')}</span>
            {system?.folder && isWindows && <span className="inbox-system-folder" title={system.folder}>{t('系统截图目录：{folder}', { folder: system.folder })}</span>}
            {isWindows && system?.supported && !system.exists && <span>{t('目录尚未创建；系统首次保存截图后会自动开始接收')}</span>}
            {isWindows && <span>{t('只接收保存为文件的截图；仅在剪贴板中的截图需另外开启剪贴板监听。自定义保存位置请添加监听文件夹。')}</span>}
          </div>
          <input type="checkbox" aria-label={isWindows ? t('自动导入系统截图') : t('接管系统截图')} checked={(isMac || isWindows) && draft.systemCapture} disabled={!isMac && !system?.supported && !draft.systemCapture} onChange={event => update({ ...draft, systemCapture: event.currentTarget.checked })} />
        </div>
        {system?.warning && <p className="feature-error" role="alert">{t(system.warning)}</p>}
        <div className="settings-row inbox-row">
          <div><strong>{t('监听桌面截图')}</strong><span>{isMac ? t('只接收 macOS 标记为截图的图片，普通图片留在桌面') : t('当前系统不提供统一的桌面截图标记，请添加实际保存截图的监听文件夹')}</span></div>
          <input type="checkbox" aria-label={t('监听桌面截图')} checked={isMac && draft.watchDesktop} disabled={!isMac} onChange={event => update({ ...draft, watchDesktop: event.currentTarget.checked })} />
        </div>
        <div className="settings-row inbox-row">
          <div><strong>{t('监听剪贴板图片')}</strong><span>{t('从其他应用复制图片时自动导入；EasyShot 自己的复制不会回流')}</span></div>
          <input type="checkbox" aria-label={t('监听剪贴板图片')} checked={draft.clipboard} onChange={event => update({ ...draft, clipboard: event.currentTarget.checked })} />
        </div>
        <p className="tip-row">{t('收件箱规则')}<InfoTip label={t('收件箱规则说明')}>{isWindows ? t('Windows 只监听系统注册的截图目录，不修改截图快捷键或保存位置；开启前已有的图片不会导入，源文件始终保留。目录中的所有新图片均按文件夹规则接收，不依赖文件名判断截图。关闭后停止监听。') : t('系统截图接管会修改 macOS 的截图保存位置，关闭接管或退出 EasyShot 时逐项恢复；收件箱内的源文件导入后删除，桌面的文件保留。剪贴板只接收新复制、未被应用标记为隐私或临时的图片。')}</InfoTip></p>
      </fieldset>}
      {draft && <fieldset disabled={loading || saving}>
        <legend>{t('监听文件夹')}</legend>
        <p className="feature-description">{t('这些文件夹里的新图片会进入 EasyShot，原文件保留；最多 3 个。')}</p>
        <ul className="inbox-folders">
          {draft.folders.map(folder => <li key={folder}>
            <span title={folder}>{folder}</span>
            <button type="button" className="icon-button" aria-label={t('移除文件夹 {folder}', { folder })} onClick={() => update({ ...draft, folders: draft.folders.filter(value => value !== folder) })}><Trash size={14} aria-hidden="true" /></button>
          </li>)}
          {!draft.folders.length && <li className="empty">{t('还没有监听文件夹')}</li>}
        </ul>
        <div className="feature-actions inbox-add">
          <button type="button" className="button secondary" disabled={saving || draft.folders.length >= inboxFolderLimit} onClick={() => void addFolder()}><FolderSimple size={15} aria-hidden="true" />{t('添加文件夹')}</button>
        </div>
      </fieldset>}
    </div>
    <div className="feature-actions">
      {message && <p className="feature-success" role="status">{message}</p>}
      {!draft && !loading && <button className="button secondary" type="button" onClick={() => void load()}>{t('重新加载收件箱设置')}</button>}
      {isWindows && draft && <button className="button secondary" type="button" disabled={loading || saving} onClick={() => void refreshSystem()}>{t('刷新截图目录')}</button>}
      <button className="button primary" type="submit" disabled={loading || saving || !draft}>{saving ? t('正在保存…') : t('保存收件箱设置')}</button>
    </div>
  </form>;
}
