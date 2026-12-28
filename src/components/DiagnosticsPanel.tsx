import { useEffect, useRef, useState } from 'react';
import type { DiagnosticInfo } from '../shared/model';
import { t } from '../shared/messages';
import { InfoTip } from './InfoTip';

export function DiagnosticsPanel() {
  const [info, setInfo] = useState<DiagnosticInfo>();
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const summary = useRef<HTMLParagraphElement>(null);
  async function load() {
    setError('');
    try {
      const result = await window.easyshot.diagnostics();
      if (!result.ok) throw new Error(result.error);
      setInfo(result.value);
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (error) summary.current?.focus(); }, [error]);
  async function openLogs() {
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await window.easyshot.openLogsFolder();
      if (!result.ok) throw new Error(result.error);
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  async function saveReport() {
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await window.easyshot.saveDiagnosticReport();
      if (!result.ok) throw new Error(result.error);
      if (result.value) setMessage(t('已保存诊断报告：{path}', { path: result.value }));
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  return <>
    {error && <p className="feature-error" role="alert" tabIndex={-1} ref={summary}>{error}</p>}
    {message && <p className="feature-success" role="status">{message}</p>}
    <section className="settings-section">
      <h3>{t('运行环境')}<InfoTip label={t('诊断说明')}>{t('诊断信息只包含版本、路径与本地数量，不读取截图内容，也不会上传。日志记录错误与警告，保存在本机数据目录。')}</InfoTip></h3>
      <p>{t('报告包含应用与运行时版本、数据目录、日志位置和本地截图与录屏数量；日志最多保留最近 200 行。')}</p>
      {!info && !error && <p role="status">{t('正在读取诊断信息…')}</p>}
      {info && <div className="settings-shortcuts diagnostics-list">
        <div><span>{t('应用版本')}</span><kbd>{info.version}</kbd></div>
        <div><span>{t('运行时')}</span><kbd>Electron {info.electron} · Chromium {info.chrome}</kbd></div>
        <div><span>Node.js</span><kbd>{info.node}</kbd></div>
        <div><span>{t('平台')}</span><kbd>{info.platform} · {info.arch}</kbd></div>
        <div><span>{t('界面语言')}</span><kbd>{info.locale} · {info.appearance}</kbd></div>
        <div><span>{t('本地截图')}</span><kbd>{info.captures.count} · {(info.captures.bytes / 1024 / 1024).toFixed(2)} MiB</kbd></div>
        <div><span>{t('本地录屏')}</span><kbd>{info.recordings}</kbd></div>
        <div><span>{t('数据目录')}</span><kbd title={info.dataDir}>{info.dataDir}</kbd></div>
        <div><span>{t('日志文件')}</span><kbd title={info.logFile}>{info.logFile || t('尚未创建')}</kbd></div>
      </div>}
      <div className="settings-row">
        <div><strong>{t('打开日志文件夹')}</strong><span>{t('查看 main.log 与上一份轮转日志')}</span></div>
        <button className="button secondary" disabled={busy} onClick={() => void openLogs()}>{t('打开文件夹')}</button>
      </div>
      <div className="settings-row">
        <div><strong>{t('保存诊断报告')}</strong><span>{t('导出文本文件，便于反馈问题时附带')}</span></div>
        <button className="button secondary" disabled={busy || !info} onClick={() => void saveReport()}>{busy ? t('正在处理…') : t('保存诊断报告')}</button>
      </div>
      {!info && error && <button className="button secondary" onClick={() => void load()}>{t('重新读取诊断信息')}</button>}
    </section>
  </>;
}
