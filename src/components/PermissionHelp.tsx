import { useState } from 'react';
import { ArrowSquareOut } from '@phosphor-icons/react';
import { InfoTip } from './InfoTip';
import { t } from '../shared/messages';

const permissions = [
  { kind: 'screen', label: '屏幕录制', error: /屏幕录制权限|screen recording (?:permission|access)/i },
  { kind: 'microphone', label: '麦克风', error: /麦克风(?:权限|访问)|microphone (?:permission|access)/i },
  { kind: 'camera', label: '摄像头', error: /摄像头(?:权限|访问)|相机权限|camera (?:permission|access)/i },
  { kind: 'input', label: '输入监控', error: /输入监控.*(?:授权|权限)|input monitoring (?:permission|access)/i },
  { kind: 'accessibility', label: '辅助功能', error: /辅助功能.*(?:授权|允许|权限)|accessibility (?:permission|access)/i },
] as const;

export function permissionFor(error: string) {
  return permissions.find(permission => permission.error.test(error));
}

export function PermissionSummary({ error }: { error: string }) {
  const permission = permissionFor(error);
  return <>{permission ? t('需要{label}权限', { label: t(permission.label) }) : t(error)}</>;
}

export function PermissionHelp({ error, disabled = false, compact = false }: { error: string; disabled?: boolean; compact?: boolean }) {
  const [opening, setOpening] = useState(false);
  const [status, setStatus] = useState<{ ok: true } | { ok: false; error: string }>();
  const permission = permissionFor(error);
  const windows = navigator.platform.includes('Win');
  if (!permission || (!navigator.platform.includes('Mac') && !(windows && ['microphone', 'camera'].includes(permission.kind)))) return null;
  const { kind, label } = permission;
  async function open() {
    setOpening(true); setStatus(undefined);
    try {
      const result = kind === 'screen'
        ? await window.easyshot.openScreenPermissionSettings()
        : kind === 'input'
        ? await window.easyshot.openInputPermissionSettings()
        : kind === 'accessibility'
        ? await window.easyshot.openAccessibilityPermissionSettings()
        : await window.easyshot.openMediaPermissionSettings(kind);
      if (!result.ok) throw new Error(result.error);
      setStatus({ ok: true });
    } catch (failure) {
      setStatus({ ok: false, error: failure instanceof Error ? failure.message : String(failure) });
    } finally { setOpening(false); }
  }
  const feedback = status?.ok ? windows ? t('已打开 Windows 隐私设置，请允许桌面应用访问并重新准备录制') : t(compact ? '已打开设置，授权后请重启 EasyShot。' : '已打开设置，请手动允许后重启应用')
    : status ? t('无法打开设置：{error}', { error: t(status.error) }) : '';
  return <span className={`permission-help${compact ? ' permission-help--compact' : ''}`}>
    {compact && <span className={`permission-help-instruction${status ? ' permission-help-status' : ''}`} role={status ? status.ok ? 'status' : 'alert' : undefined}>{feedback || (windows ? t('在 Windows 隐私设置中允许桌面应用访问{label}，然后重新准备录制。', { label: t(label) }) : t('在「隐私与安全性 → {label}」中允许 EasyShot，然后重启应用。', { label: t(label) }))}</span>}
    <button className="button secondary" disabled={disabled || opening} onClick={() => void open()}>{compact && <ArrowSquareOut size={14} aria-hidden="true" />}{opening ? t('正在打开设置…') : compact ? t('打开系统设置') : t('打开{label}设置', { label: t(label) })}</button>
    {!compact && <InfoTip label={t('{label}权限说明', { label: t(label) })}>
      <span><PermissionSummary error={error} /></span>
      <span>{windows ? t('Windows 的{label}权限由隐私设置中的桌面应用访问开关控制；修改后请返回应用重新准备录制。', { label: t(label) }) : t('若系统设置没有定位到 EasyShot，请进入「隐私与安全性 → {label}」手动允许；开发时应用也可能显示为 Electron。', { label: t(label) })}</span>
    </InfoTip>}
    {!compact && status && <span className="permission-help-status" role={status.ok ? 'status' : 'alert'}>{feedback}</span>}
  </span>;
}
