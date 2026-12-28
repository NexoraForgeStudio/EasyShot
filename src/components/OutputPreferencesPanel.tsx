import { useEffect, useRef, useState } from 'react';
import type { AppPreferences, HistoryStorage } from '../shared/model';
import { fileNameFor, namingTokens, parseAppPreferences } from '../shared/app-preferences';
import { t } from '../shared/messages';
import { FeatureDialog } from './FeatureDialog';
import { InfoTip } from './InfoTip';

export function outputPreferencesNote(): string { return t('命名、截图后动作、导出格式与历史显示只保存在本机。清空历史不会删除已导出的图片、项目或录屏。'); }

function size(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

export function OutputPreferencesPanel({ close, embedded = false }: { close?: () => void; embedded?: boolean }) {
  const [draft, setDraft] = useState<AppPreferences>();
  const [storage, setStorage] = useState<HistoryStorage>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const summary = useRef<HTMLParagraphElement>(null);
  const templateInput = useRef<HTMLInputElement>(null);
  async function load() {
    setLoading(true); setError('');
    try {
      const [preferences, usage] = await Promise.all([window.easyshot.appPreferences(), window.easyshot.historyStorage()]);
      if (!preferences.ok) throw new Error(preferences.error);
      if (!usage.ok) throw new Error(usage.error);
      setDraft(preferences.value); setStorage(usage.value);
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (error && !saving && !loading) summary.current?.focus(); }, [error, saving, loading]);
  function update(value: AppPreferences) { setDraft(value); setError(''); setMessage(''); }
  function insertToken(token: string) {
    if (!draft) return;
    const input = templateInput.current, start = input?.selectionStart ?? draft.naming.template.length;
    const end = input?.selectionEnd ?? start;
    const template = `${draft.naming.template.slice(0, start)}{${token}}${draft.naming.template.slice(end)}`.slice(0, 80);
    update({ ...draft, naming: { template } });
    requestAnimationFrame(() => {
      const at = Math.min(start + token.length + 2, template.length);
      templateInput.current?.focus(); templateInput.current?.setSelectionRange(at, at);
    });
  }
  let preview = '';
  if (draft) {
    try { preview = fileNameFor(draft.naming.template, 'image', { image: t('截图'), recording: t('录屏') }); }
    catch { preview = ''; }
  }
  async function save() {
    if (!draft) return;
    setSaving(true); setError(''); setMessage('');
    try {
      const result = await window.easyshot.setAppPreferences(parseAppPreferences(draft));
      if (!result.ok) throw new Error(result.error);
      setDraft(result.value); setMessage(t('已保存输出与历史设置'));
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setSaving(false); }
  }
  async function clear() {
    if (!window.confirm(t('确定清空全部本地截图历史？此操作不可撤销，但不会删除导出图片、项目或录屏。'))) return;
    setClearing(true); setError(''); setMessage('');
    try {
      const result = await window.easyshot.clearHistory();
      if (!result.ok) throw new Error(result.error);
      setStorage({ count: 0, bytes: 0 });
      setMessage(t('已清空 {count} 张截图，释放 {bytes}', { count: result.value.removedCount, bytes: size(result.value.removedBytes) }));
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setClearing(false); }
  }
  const content = <form className="feature-content recognition-preferences output-preferences" onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="recognition-preferences-body">
        {loading && <p role="status">{t('正在加载输出与历史设置…')}</p>}
        {error && <p className="feature-error" role="alert" tabIndex={-1} ref={summary}>{error}</p>}
        {draft && <fieldset disabled={loading || saving}>
          <legend className="tip-row">{t('文件命名')}<InfoTip label={t('文件命名说明')}>{t('自动保存、另存为与录屏保存默认使用此模板；日期为 YYYY-MM-DD，时间为 HH.MM.SS，类型为“截图”或“录屏”。重名时自动追加 -2、-3。')}</InfoTip></legend>
          <div className="recognition-fields">
            <label>{t('文件名模板')}<input ref={templateInput} aria-label={t('文件名模板')} value={draft.naming.template} maxLength={80} onChange={event => update({ ...draft, naming: { template: event.target.value } })} /></label>
          </div>
          <div className="output-tokens" role="group" aria-label={t('插入命名占位符')}>
            {namingTokens.map(token => <button key={token} type="button" disabled={saving} onClick={() => insertToken(token)}>{`{${token}}`}</button>)}
            <InfoTip label={t('占位符说明')}>{t('占位符 date、time、kind、app 分别表示日期、时间、截图或录屏、EasyShot。文件名不能包含路径分隔符或 : * ? " < > |，也不能以点开头。')}</InfoTip>
          </div>
          <p className="output-preview" aria-live="polite">{preview ? t('预览：{name}.png', { name: preview }) : t('模板无效，保存时会提示原因')}</p>
        </fieldset>}
        {draft && <fieldset disabled={loading || saving}>
          <legend className="tip-row">{t('截图完成后')}<InfoTip label={t('截图后动作说明')}>{t('每张截图都会加入本地历史。复制与自动保存失败时仍保留截图并提示原因；浮窗还受「浮窗」总开关控制，两者同时开启时会显示浮窗。打开编辑器会同时显示浮窗，可关闭其中一项。')}</InfoTip></legend>
          <div className="recognition-fields">
            <label className="quick-swipe-setting"><input type="checkbox" aria-label={t('截图后复制到剪贴板')} checked={draft.afterCapture.copyToClipboard} onChange={event => update({ ...draft, afterCapture: { ...draft.afterCapture, copyToClipboard: event.target.checked } })} />{t('复制到剪贴板')}</label>
            <label className="quick-swipe-setting"><input type="checkbox" aria-label={t('截图后自动保存')} checked={draft.afterCapture.saveAutomatically} onChange={event => update({ ...draft, afterCapture: { ...draft.afterCapture, saveAutomatically: event.target.checked } })} />{t('自动保存到图片文件夹')}</label>
            <label className="quick-swipe-setting"><input type="checkbox" aria-label={t('截图后显示快捷浮窗')} checked={draft.afterCapture.showQuickAccess} onChange={event => update({ ...draft, afterCapture: { ...draft.afterCapture, showQuickAccess: event.target.checked } })} />{t('显示快捷浮窗')}</label>
            <label className="quick-swipe-setting"><input type="checkbox" aria-label={t('截图后打开编辑器')} checked={draft.afterCapture.openEditor} onChange={event => update({ ...draft, afterCapture: { ...draft.afterCapture, openEditor: event.target.checked } })} />{t('在主窗口打开编辑器')}</label>
          </div>
        </fieldset>}
        {draft && <fieldset disabled={loading || saving}>
          <legend className="tip-row">{t('截图细节')}<InfoTip label={t('默认导出格式说明')}>{t('打开截图或项目时采用此格式与质量；编辑器内仍可临时修改。PNG 保留透明度，JPEG 体积更小但不支持透明。')}</InfoTip></legend>
          <div className="recognition-fields">
            <label>{t('默认导出格式')}<select aria-label={t('默认导出格式')} value={draft.details.format} onChange={event => update({ ...draft, details: { ...draft.details, format: event.target.value === 'jpeg' ? 'jpeg' : 'png' } })}><option value="png">{t('PNG · 保留透明度')}</option><option value="jpeg">{t('JPEG · 有损压缩')}</option></select></label>
            {draft.details.format === 'jpeg' && <label>{t('JPEG 质量（70–100）')}<input aria-label={t('默认 JPEG 质量')} type="number" min={70} max={100} step={1} value={Number.isNaN(draft.details.quality) ? '' : draft.details.quality} onChange={event => update({ ...draft, details: { ...draft.details, quality: event.target.valueAsNumber } })} /></label>}
          </div>
        </fieldset>}
        {draft && <fieldset disabled={loading || saving}>
          <legend>{t('历史显示')}</legend>
          <div className="recognition-fields">
            <label>{t('默认筛选')}<select aria-label={t('历史默认筛选')} value={draft.historyDisplay.filter} onChange={event => update({ ...draft, historyDisplay: { ...draft.historyDisplay, filter: event.target.value as AppPreferences['historyDisplay']['filter'] } })}><option value="all">{t('全部')}</option><option value="image">{t('截图')}</option><option value="recording">{t('录屏')}</option></select></label>
            <label>{t('缩略图尺寸')}<select aria-label={t('历史缩略图尺寸')} value={draft.historyDisplay.thumbnailSize} onChange={event => update({ ...draft, historyDisplay: { ...draft.historyDisplay, thumbnailSize: event.target.value === 'compact' ? 'compact' : 'comfortable' } })}><option value="comfortable">{t('舒适（默认）')}</option><option value="compact">{t('紧凑')}</option></select></label>
          </div>
        </fieldset>}
        {draft && <section className="settings-section output-storage" aria-label={t('本地截图存储')}>
          <h3>{t('本地截图存储')}</h3>
          <p>{storage ? t('{count} 张截图，占用 {bytes}', { count: storage.count, bytes: size(storage.bytes) }) : t('正在读取存储占用…')}</p>
          <div className="settings-row">
            <div><strong>{t('清空截图历史')}</strong><span>{t('只删除 EasyShot 的历史副本；导出图片、项目与录屏不受影响')}</span></div>
            <button className="button secondary" type="button" disabled={clearing || loading || !storage?.count} onClick={() => void clear()}>{clearing ? t('正在清空…') : t('清空历史')}</button>
          </div>
        </section>}
      </div>
      <div className="feature-actions">
        {message && <p className="feature-success" role="status">{message}</p>}
        {!draft && !loading && <button className="button secondary" type="button" onClick={() => void load()}>{t('重新加载输出与历史设置')}</button>}
        <button className="button primary" type="submit" disabled={loading || saving || !draft}>{saving ? t('正在保存…') : t('保存输出与历史设置')}</button>
      </div>
    </form>;
  return embedded ? content : <FeatureDialog title={t('输出与历史')} description={outputPreferencesNote()} close={close ?? (() => undefined)} preventClose={saving}>{content}</FeatureDialog>;
}
