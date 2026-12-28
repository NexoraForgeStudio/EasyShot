import { useCallback, useEffect, useState } from 'react';
import { ArrowsClockwise, CheckCircle, CursorClick, FolderSimple, Hand, Microphone, MinusCircle, Monitor, Question, VideoCamera, XCircle } from '@phosphor-icons/react';
import { t } from '../shared/messages';
import type { PermissionKind, PermissionStatus } from '../shared/model';

type Icon = typeof Monitor;
interface Row { kind: PermissionKind; icon: Icon; label: string; requirement: string; detail: string }

// Labels are resolved per render, so switching language repaints an already-open settings window.
function rows(): Row[] {
  return [
    { kind: 'screen', icon: Monitor, label: t('屏幕录制'), requirement: t('必需'), detail: t('截图与录屏取帧所需') },
    { kind: 'storage', icon: FolderSimple, label: t('存储位置'), requirement: t('必需'), detail: t('历史、录屏与识别结果写入本机数据目录') },
    { kind: 'microphone', icon: Microphone, label: t('麦克风'), requirement: t('可选'), detail: t('录制系统声音与麦克风时使用') },
    { kind: 'camera', icon: VideoCamera, label: t('摄像头'), requirement: t('可选'), detail: t('录制摄像头画面时使用') },
    { kind: 'accessibility', icon: Hand, label: t('辅助功能'), requirement: t('可选'), detail: t('自动滚动定位目标窗口时使用') },
    { kind: 'input', icon: CursorClick, label: t('输入监控'), requirement: t('可选'), detail: t('录制点击与快捷键提示时使用') },
  ];
}

function statusView(status: PermissionStatus | undefined): { label: string; tone: 'ok' | 'warn' | 'neutral'; icon: Icon } {
  if (status === undefined) return { label: t('读取中…'), tone: 'neutral', icon: MinusCircle };
  switch (status) {
    case 'granted': return { label: t('已授权'), tone: 'ok', icon: CheckCircle };
    case 'denied': return { label: t('未授权'), tone: 'warn', icon: XCircle };
    case 'not-requested': return { label: t('尚未请求'), tone: 'neutral', icon: MinusCircle };
    case 'restricted': return { label: t('受系统限制'), tone: 'warn', icon: XCircle };
    case 'unsupported': return { label: t('不适用'), tone: 'neutral', icon: MinusCircle };
    default: return { label: t('无法检测'), tone: 'neutral', icon: Question };
  }
}

export function PermissionsPanel() {
  const [statuses, setStatuses] = useState<Partial<Record<PermissionKind, PermissionStatus>>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<PermissionKind>();
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const result = await window.easyshot.permissionReport();
      if (!result.ok) throw new Error(result.error);
      setStatuses(Object.fromEntries(result.value.map(entry => [entry.kind, entry.status])));
      setError('');
    } catch (caught) {
      setError(t('无法读取权限状态：{error}', { error: caught instanceof Error ? caught.message : String(caught) }));
    } finally { setRefreshing(false); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  // Granting in System Settings happens outside the window; returning focus is the moment to re-read.
  useEffect(() => {
    const reread = () => { void refresh(); };
    window.addEventListener('focus', reread);
    return () => window.removeEventListener('focus', reread);
  }, [refresh]);

  async function open(kind: PermissionKind) {
    setBusy(kind); setError('');
    try {
      const result = kind === 'storage' ? await window.easyshot.openStorageFolder()
        : kind === 'screen' ? await window.easyshot.openScreenPermissionSettings()
        : kind === 'accessibility' ? await window.easyshot.openAccessibilityPermissionSettings()
        : kind === 'input' ? await window.easyshot.openInputPermissionSettings()
        : await window.easyshot.openMediaPermissionSettings(kind);
      if (!result.ok) throw new Error(result.error);
    } catch (caught) {
      setError(t('无法打开设置：{error}', { error: caught instanceof Error ? caught.message : String(caught) }));
    } finally { setBusy(undefined); }
  }

  const loaded = Object.keys(statuses).length > 0;
  return <div className="permissions">
    <p className="permission-intro">{t('截图、录屏与识别都在本机完成，系统会为每项能力单独授权。在系统设置中修改后回到这里，状态会自动刷新。')}</p>
    <section className="permission-card" aria-busy={!loaded || refreshing}>
      <ul className="permission-list">
        {rows().map(row => {
          const status = statuses[row.kind];
          const view = statusView(status);
          const StatusIcon = view.icon;
          return <li className="permission-row" key={row.kind}>
            <row.icon size={20} aria-hidden="true" />
            <div className="permission-copy">
              <strong>{row.label}<span className="permission-requirement">{row.requirement}</span></strong>
              <span>{row.detail}</span>
            </div>
            <span className={`permission-status ${view.tone}`}><StatusIcon size={14} weight="fill" aria-hidden="true" />{view.label}</span>
            <button className="button secondary" disabled={busy === row.kind || status === 'unsupported' || (!navigator.platform.includes('Mac') && !['storage', 'microphone', 'camera'].includes(row.kind))} aria-label={row.kind === 'storage' ? t('打开存储文件夹') : t('打开{label}设置', { label: row.label })} onClick={() => void open(row.kind)}>
              {busy === row.kind ? t('正在打开…') : row.kind === 'storage' ? t('打开文件夹') : t('打开设置')}
            </button>
          </li>;
        })}
      </ul>
      <div className="permission-footer">
        <span>{t('屏幕录制授权后需重启 EasyShot 才会生效。')}</span>
        <button className="button secondary" disabled={refreshing} onClick={() => void refresh()}><ArrowsClockwise size={15} aria-hidden="true" />{refreshing ? t('正在刷新…') : t('刷新状态')}</button>
      </div>
    </section>
    {error && <p className="settings-error" role="alert">{error}</p>}
  </div>;
}
