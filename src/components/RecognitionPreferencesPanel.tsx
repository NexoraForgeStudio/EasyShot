import { useEffect, useRef, useState } from 'react';
import type { RecognitionPreferences } from '../shared/model';
import { ocrLanguages, parseRecognitionPreferences } from '../shared/recognition';
import { t } from '../shared/messages';
import { FeatureDialog } from './FeatureDialog';
import { InfoTip } from './InfoTip';

export function recognitionPreferencesNote(): string {
  return navigator.platform.includes('Win')
    ? t('仅保存在本机。Windows 文字识别使用系统已安装的 OCR 语言包，识别过程无需联网；每次优先使用所选语言中首个可用的非英语引擎，缺少语言包时需在系统设置中安装。框选文字与二维码的快捷键在「快捷键」设置中修改。')
    : t('仅保存在本机。关闭不保存草稿；所有语言模型随应用携带，无需联网。框选文字与二维码的快捷键在「快捷键」设置中修改。');
}

export function RecognitionPreferencesPanel({ close, saved, embedded = false }: { close?: () => void; saved: () => void; embedded?: boolean }) {
  const [draft, setDraft] = useState<RecognitionPreferences>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const summary = useRef<HTMLParagraphElement>(null);
  async function load() {
    setLoading(true); setError('');
    try {
      const result = await window.easyshot.recognitionPreferences();
      if (!result.ok) throw new Error(result.error);
      setDraft(result.value);
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (error && !saving && !loading) summary.current?.focus(); }, [error, saving, loading]);
  function update(value: RecognitionPreferences) { setDraft(value); setError(''); setMessage(''); }
  function updateAction(kind: 'ocrAction' | 'qrAction', value: string) {
    if (value !== 'review' && value !== 'copy') { setError(t('无效的识别后动作')); return; }
    if (draft) update({ ...draft, [kind]: value });
  }
  async function save() {
    setSaving(true); setError(''); setMessage('');
    try {
      const next = parseRecognitionPreferences(draft);
      const result = await window.easyshot.setRecognitionPreferences(next);
      if (!result.ok) throw new Error(result.error);
      setDraft(result.value); setMessage(t('已保存识别偏好')); saved();
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setSaving(false); }
  }
  const content = <form className="feature-content recognition-preferences" onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="recognition-preferences-body">
      {loading && <p role="status">{t('正在加载识别偏好…')}</p>}
      {error && <p className="feature-error" role="alert" tabIndex={-1} ref={summary}>{error}</p>}
      {draft && <fieldset disabled={loading || saving}>
        <legend>{t('离线文字语言（至少选择一种）')}</legend>
        <div className="recognition-languages">{ocrLanguages.map(language => <label key={language.id}><input type="checkbox" checked={draft.languages.includes(language.id)} onChange={event => update({ ...draft, languages: event.target.checked ? [...draft.languages, language.id] : draft.languages.filter(id => id !== language.id) })} />{language.label}</label>)}</div>
        <div className="recognition-fields">
          <label>{t('文字识别后动作')}<select aria-label={t('文字识别后动作')} value={draft.ocrAction} onChange={event => updateAction('ocrAction', event.target.value)}><option value="review">{t('显示结果，人工核对后复制')}</option><option value="copy">{t('自动复制并显示结果')}</option></select></label>
          <label>{t('二维码识别后动作')}<select aria-label={t('二维码识别后动作')} value={draft.qrAction} onChange={event => updateAction('qrAction', event.target.value)}><option value="review">{t('显示结果，人工核对后复制')}</option><option value="copy">{t('自动复制并显示结果')}</option></select></label>
        </div>
        <p className="tip-row">{t('识别后动作与快捷键')}<InfoTip label={t('识别后动作说明')}>{t('自动复制会覆盖系统剪贴板，仍显示结果供核对；取消、失败或无结果不会复制。不会自动打开网址、执行内容或向其他应用粘贴。快捷键冲突或保存失败时保留原设置。')}</InfoTip></p>
      </fieldset>}
      </div>
      <div className="feature-actions">
        {message && <p className="feature-success" role="status">{message}</p>}
        {!draft && !loading && <button className="button secondary" type="button" onClick={() => void load()}>{t('重新加载识别偏好')}</button>}
        <button className="button primary" type="submit" disabled={loading || saving || !draft}>{saving ? t('正在保存…') : t('保存识别偏好')}</button>
      </div>
    </form>;
  return embedded ? content : <FeatureDialog title={t('识别偏好')} description={recognitionPreferencesNote()} close={close ?? (() => undefined)} preventClose={saving}>{content}</FeatureDialog>;
}
