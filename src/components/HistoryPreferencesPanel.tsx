import { useEffect, useRef, useState } from 'react';
import type { CapturePreferences, RetentionPreview } from '../shared/model';
import { captureAspects, parseCaptureOptions } from '../shared/desktop';
import { parseCapturePreferences } from '../shared/history';
import { t } from '../shared/messages';
import { FeatureDialog } from './FeatureDialog';
import { InfoTip } from './InfoTip';

export function historyPreferencesNote(): string { return t('仅保存在本机。清理只删除 EasyShot 历史副本，不删除导入源文件、导出图片、项目、录屏或贴图。关闭不保存草稿。'); }

export function HistoryPreferencesPanel({ close, saved, embedded = false }: { close?: () => void; saved: (preferences: CapturePreferences) => void; embedded?: boolean }) {
  const [draft, setDraft] = useState<CapturePreferences>();
  const [preview, setPreview] = useState<RetentionPreview>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [cleanup, setCleanup] = useState<{ pendingCount: number; warning?: string }>({ pendingCount: 0 });
  const summary = useRef<HTMLParagraphElement>(null);
  const confirmation = useRef<HTMLElement>(null);
  async function load() {
    setBusy(true); setError('');
    try {
      const [preferences, status] = await Promise.all([window.easyshot.capturePreferences(), window.easyshot.historyStatus()]);
      if (!preferences.ok) throw new Error(preferences.error);
      if (!status.ok) throw new Error(status.error);
      setDraft(preferences.value); setCleanup(status.value);
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (error && !busy) summary.current?.focus(); }, [error, busy]);
  useEffect(() => { if (preview) confirmation.current?.focus(); }, [preview]);
  function update(value: CapturePreferences) { setDraft(value); setPreview(undefined); setError(''); setMessage(''); }
  async function submit() {
    setBusy(true); setError(''); setMessage('');
    try {
      const next = parseCapturePreferences(draft);
      if (!preview) {
        const result = await window.easyshot.previewCapturePreferences(next);
        if (!result.ok) throw new Error(result.error);
        setPreview(result.value);
      } else {
        const result = await window.easyshot.saveCapturePreferences(next, preview.token);
        if (!result.ok) throw new Error(result.error);
        setCleanup(result.value); setDraft(result.value.preferences); setPreview(undefined);
        setMessage(t('已保存截图与历史偏好')); saved(result.value.preferences);
      }
    } catch (error) { setPreview(undefined); setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  async function retry() {
    setBusy(true); setError(''); setMessage(''); setPreview(undefined);
    try {
      const result = await window.easyshot.maintainHistory();
      if (!result.ok) throw new Error(result.error);
      setCleanup(result.value); saved(result.value.preferences);
      if (!result.value.warning) setMessage(t('历史副本清理已完成'));
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  const content = <form className="feature-content recognition-preferences history-preferences" noValidate onSubmit={event => { event.preventDefault(); void submit(); }}>
      <div className="recognition-preferences-body">
        {busy && !draft && <p role="status">{t('正在加载截图与历史偏好…')}</p>}
        {(error || cleanup.warning) && <p className="feature-error" role="alert" tabIndex={-1} ref={summary}>{error || cleanup.warning}</p>}
        {draft && <fieldset disabled={busy || Boolean(preview)} aria-label={t('默认截图选项')}>
          <legend className="tip-row">{t('默认截图选项')}<InfoTip label={t('默认截图选项说明')}>{t('用于普通截图、框选和重复选区；来源选择器可临时覆盖。识别框选、滚动截图取帧不使用延迟或比例默认值。')}</InfoTip></legend>
          <div className="recognition-fields">
            <label>{t('默认截图延迟')}<select aria-label={t('默认截图延迟')} value={draft.capture.delaySeconds} onChange={event => update({ ...draft, capture: parseCaptureOptions({ ...draft.capture, delaySeconds: Number(event.target.value) }) })}>{[0, 3, 5, 10].map(value => <option key={value} value={value}>{value ? t('{seconds} 秒', { seconds: value }) : t('立即截图')}</option>)}</select></label>
            <label>{t('默认截图比例')}<select aria-label={t('默认截图比例')} value={draft.capture.aspect} onChange={event => update({ ...draft, capture: parseCaptureOptions({ ...draft.capture, aspect: event.target.value }) })}>{captureAspects.map(value => <option key={value.value} value={value.value}>{t(value.label)}</option>)}</select></label>
          </div>
          <label className="capture-snap"><input type="checkbox" checked={draft.capture.snapWindows} disabled={!/Mac|Win/.test(navigator.platform)} onChange={event => update({ ...draft, capture: { ...draft.capture, snapWindows: event.target.checked } })} />{t('默认吸附窗口边缘')}</label>
          <legend className="tip-row">{t('历史自动保留')}<InfoTip label={t('历史自动保留说明')}>{t('默认保留最新 30 张，不按时间清理（0 天）。最多 500 张、3650 天，每张最多 50 MB。启动、加入截图及每分钟检查；达到任一限制即可清理，无法撤销。编辑器当前已加载的图片和未保存修改仍保留。')}</InfoTip></legend>
          <div className="recognition-fields">
            <label>{t('最多保留张数')}<input aria-label={t('最多保留张数')} type="number" min="1" max="500" step="1" value={draft.retention.maxCount} onChange={event => update({ ...draft, retention: { ...draft.retention, maxCount: Number(event.target.value) } })} /></label>
            <label>{t('保留天数')}<input aria-label={t('保留天数')} type="number" min="0" max="3650" step="1" value={draft.retention.maxAgeDays} onChange={event => update({ ...draft, retention: { ...draft.retention, maxAgeDays: Number(event.target.value) } })} /></label>
          </div>
        </fieldset>}
        {preview && <section className="history-retention-preview" aria-label={t('清理预览')} tabIndex={-1} ref={confirmation}>
          <h3>{t('将清理 {count} 张历史副本', { count: preview.remove.length })}</h3>
          <p>{t('预计释放 {bytes} MiB，保留 {count} 张。确认后立即保存并清理；预览 5 分钟内有效，历史变化需重新确认。', { bytes: (preview.bytes / 1024 / 1024).toFixed(2), count: preview.remainingCount })}</p>
          {!!preview.remove.length && <ul>{preview.remove.map(item => <li key={item.id}>{item.name} · {new Date(item.createdAt).toLocaleString()}</li>)}</ul>}
        </section>}
      </div>
      <div className="feature-actions">
        {message && <p className="feature-success" role="status">{message}</p>}
        {!draft && !busy && <button className="button secondary" type="button" onClick={() => void load()}>{t('重新加载历史偏好')}</button>}
        {(cleanup.pendingCount > 0 || cleanup.warning) && <button className="button secondary" type="button" disabled={busy} onClick={() => void retry()}>{t('重试历史清理')}</button>}
        {preview && <button className="button secondary" type="button" disabled={busy} onClick={() => setPreview(undefined)}>{t('返回修改')}</button>}
        <button className={`button ${preview?.remove.length ? 'danger' : 'primary'}`} type="submit" disabled={busy || !draft}>{preview ? preview.remove.length ? t('确认保存并清理') : t('确认保存偏好') : t('预览并保存偏好')}</button>
      </div>
    </form>;
  return embedded ? content : <FeatureDialog title={t('截图与历史偏好')} description={historyPreferencesNote()} close={close ?? (() => undefined)} preventClose={busy}>{content}</FeatureDialog>;
}
