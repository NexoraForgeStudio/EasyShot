import { useRef, useState } from 'react';
import { t } from '../shared/messages';
import { InfoTip } from './InfoTip';

export function SettingsBackupPanel() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const summary = useRef<HTMLParagraphElement>(null);
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try { await action(); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  function exportSettings() {
    void run(async () => {
      const result = await window.easyshot.exportSettings();
      if (!result.ok) throw new Error(result.error);
      if (result.value) setMessage(t('已导出设置备份：{path}', { path: result.value }));
    });
  }
  function importSettings() {
    if (!window.confirm(t('导入会覆盖当前的语言、外观、输出、浮窗、识别、快捷键与录屏设置。继续？'))) return;
    void run(async () => {
      const result = await window.easyshot.importSettings();
      if (!result.ok) throw new Error(result.error);
      if (result.value) setMessage(t('已导入设置备份（版本 {version}）。所有窗口已同步更新。', { version: result.value.version }));
    });
  }
  function resetSettings() {
    if (!window.confirm(t('恢复默认设置会覆盖所有偏好，包括语言、外观、输出、浮窗、识别、快捷键与录屏设置。此操作不可撤销，建议先导出备份。继续？'))) return;
    void run(async () => {
      const result = await window.easyshot.resetSettings();
      if (!result.ok) throw new Error(result.error);
      setMessage(t('已恢复默认设置。'));
    });
  }
  return <section className="settings-section">
    <h3>{t('设置备份')}<InfoTip label={t('设置备份说明')}>{t('备份包含语言、外观、输出与历史显示、标注默认值、浮窗、识别、快捷键与录屏设置，不包含截图、项目和录屏文件。导入前会完整校验，任何一项无效都不会写入。')}</InfoTip></h3>
    <p>{t('换机或重装前导出一份备份，可在新环境中一次恢复全部偏好。')}</p>
    {error && <p className="feature-error" role="alert" tabIndex={-1} ref={summary}>{error}</p>}
    {message && <p className="feature-success" role="status">{message}</p>}
    <div className="settings-row">
      <div><strong>{t('导出设置备份')}</strong><span>{t('保存为单个 JSON 文件')}</span></div>
      <button className="button secondary" disabled={busy} onClick={exportSettings}>{busy ? t('正在处理…') : t('导出')}</button>
    </div>
    <div className="settings-row">
      <div><strong>{t('导入设置备份')}</strong><span>{t('校验通过后覆盖当前偏好')}</span></div>
      <button className="button secondary" disabled={busy} onClick={importSettings}>{t('导入')}</button>
    </div>
    <div className="settings-row">
      <div><strong>{t('恢复默认设置')}</strong><span>{t('所有偏好回到初始值，文件不会被删除')}</span></div>
      <button className="button danger" disabled={busy} onClick={resetSettings}>{t('恢复默认')}</button>
    </div>
  </section>;
}
