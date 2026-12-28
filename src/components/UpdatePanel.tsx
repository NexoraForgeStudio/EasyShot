import { useEffect, useRef, useState } from 'react';
import type { Result } from '../shared/model';
import type { UpdatePreferences, UpdateState } from '../shared/updates';
import { officialDownloadUrl } from '../shared/updates';
import { t } from '../shared/messages';
import { formatDate, formatDateTime } from '../shared/format';
import { InfoTip } from './InfoTip';

function mib(bytes: number): string { return (bytes / 1024 / 1024).toFixed(1); }

export function UpdatePanel() {
  const [state, setState] = useState<UpdateState>();
  const [error, setError] = useState('');
  const summary = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    let current = true;
    void window.easyshot.updateState().then(result => {
      if (!current) return;
      if (result.ok) setState(result.value); else setError(result.error);
    }).catch(caught => { if (current) setError(caught instanceof Error ? caught.message : String(caught)); });
    const unsubscribe = window.easyshot.onUpdateState(next => { if (current) setState(next); });
    return () => { current = false; unsubscribe(); };
  }, []);
  useEffect(() => { if (state?.phase === 'error') summary.current?.focus(); }, [state?.phase, state?.error]);

  async function run(action: () => Promise<Result<UpdateState>>) {
    setError('');
    try {
      const result = await action();
      if (!result.ok) throw new Error(result.error);
      setState(result.value);
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  }
  async function toggle(key: keyof UpdatePreferences, enabled: boolean) {
    if (!state) return;
    const previous = state.preferences;
    const next = { ...previous, [key]: enabled };
    setState({ ...state, preferences: next }); setError('');
    try {
      const result = await window.easyshot.setUpdatePreferences(next);
      if (!result.ok) throw new Error(result.error);
      setState(result.value);
    } catch (caught) {
      setState(value => value && { ...value, preferences: previous });
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }
  async function install() {
    setError('');
    try {
      const result = await window.easyshot.installUpdate();
      if (!result.ok) throw new Error(result.error);
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  }
  // An unsigned Windows build cannot install itself, so the same button hands the installer to the
  // browser there instead. macOS keeps the in-app download it ships with.
  async function openPage(url: string | undefined) {
    setError('');
    try {
      const result = await window.easyshot.openExternal(url ?? officialDownloadUrl);
      if (!result.ok) throw new Error(result.error);
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  }

  const phase = state?.phase ?? 'idle';
  const working = phase === 'checking' || phase === 'downloading';
  const versionLabel = state?.latestVersion ?? state?.currentVersion ?? '';
  const disabled = !state || phase === 'unsupported';
  return <>
    {(error || state?.error) && <p className="feature-error" role="alert" tabIndex={-1} ref={summary}>{error || state?.error}</p>}
    <section className="settings-section">
      <h3>{t('更新')}<InfoTip label={t('更新说明')}>{state?.inAppInstall
        ? t('更新包来自 easyshot.org 的官方下载源，安装前会校验哈希与 Apple 签名。检查更新不会上传你的截图、项目或录屏。')
        : t('更新包来自 easyshot.org 的官方下载源，安装前会校验哈希。检查更新不会上传你的截图、项目或录屏。')}</InfoTip></h3>
      <div className="settings-shortcuts">
        <div><span>{t('当前版本')}</span><kbd>{state?.currentVersion ?? t('正在读取…')}</kbd></div>
        <div><span>{t('上次检查')}</span><kbd>{state?.checkedAt ? formatDateTime(state.checkedAt) : t('尚未检查')}</kbd></div>
      </div>
      <div className="settings-row">
        <div><strong>{t('启动时自动检查更新')}</strong><span>{t('每天最多检查一次，发现新版本时通知你')}</span></div>
        <input type="checkbox" aria-label={t('启动时自动检查更新')} checked={state?.preferences.autoCheck ?? false} disabled={disabled} onChange={event => void toggle('autoCheck', event.currentTarget.checked)} />
      </div>
      <div className="settings-row">
      {state?.inAppInstall ? <div className="settings-row">
        <div><strong>{t('自动下载更新')}</strong><span>{t('下载完成后在退出时安装，也可以随时重启安装')}</span></div>
        <input type="checkbox" aria-label={t('自动下载更新')} checked={state?.preferences.autoDownload ?? false} disabled={disabled} onChange={event => void toggle('autoDownload', event.currentTarget.checked)} />
      </div> : <div className="settings-row">
        <div><strong>{t('发现更新时自动打开下载页')}</strong><span>{t('有新版本时在浏览器中自动打开官方下载页，也可以随时手动下载')}</span></div>
        <input type="checkbox" aria-label={t('发现更新时自动打开下载页')} checked={state?.preferences.autoDownload ?? false} disabled={disabled} onChange={event => void toggle('autoDownload', event.currentTarget.checked)} />
      </div>}
      </div>
      {phase === 'unsupported' && <p role="note">{t('此构建不检查更新，请安装正式发布的 EasyShot。')}</p>}
      {phase === 'checking' && <p role="status">{t('正在检查更新…')}</p>}
      {phase === 'current' && <p className="feature-success" role="status">{t('已是最新版本 {version}', { version: versionLabel })}</p>}
      {phase === 'available' && <div className="update-release">
        <p role="status"><strong>{t('发现新版本 {version}', { version: versionLabel })}</strong>{state?.releaseDate && <span> · {formatDate(state.releaseDate)}</span>}</p>
        {state?.releaseNotes && <p className="update-notes">{state.releaseNotes}</p>}
        {state?.inAppInstall
          ? <button className="button" disabled={working} onClick={() => void run(() => window.easyshot.downloadUpdate())}>{t('下载更新')}</button>
          : <button className="button" onClick={() => void openPage(state?.downloadUrl)}>{t('在浏览器中下载安装包')}</button>}
      </div>}
      {phase === 'downloading' && <p className="update-status" role="status">
        {t('正在下载更新 {percent}%', { percent: Math.floor(state?.percent ?? 0) })}
        <progress max={100} value={state?.percent ?? 0} aria-label={t('更新下载进度')} />
        {state?.total ? <span>{t('已下载 {done} MiB，共 {total} MiB', { done: mib(state.transferred ?? 0), total: mib(state.total) })}</span> : null}
      </p>}
      {phase === 'ready' && <div className="update-release">
        <p className="feature-success" role="status">{t('新版本 {version} 已下载，重启后完成安装。', { version: versionLabel })}</p>
        <div className="feature-actions">
          <button className="button" onClick={() => void install()}>{t('重启并安装')}</button>
          <button className="button secondary" onClick={() => void openPage(officialDownloadUrl)}>{t('前往官网下载')}</button>
        </div>
      </div>}
      <div className="settings-row">
        <div><strong>{t('手动检查')}</strong><span>{t('立即向官方下载源查询最新版本')}</span></div>
        <button className="button secondary" disabled={disabled || working || phase === 'ready'} onClick={() => void run(() => window.easyshot.checkForUpdates())}>
          {phase === 'checking' ? t('正在检查…') : t('检查更新')}
        </button>
      </div>
      <div className="settings-row">
        <div><strong>{t('官网下载页')}</strong><span>{t('自动更新不可用时，也可以随时前往官网手动下载最新安装包。')}</span></div>
        <button className="button secondary" onClick={() => void openPage(officialDownloadUrl)}>{t('前往官网下载')}</button>
      </div>
    </section>
  </>;
}