import { useEffect, useRef, useState } from 'react';
import type { AnnotationDefaults, AppPreferences, ArrowStyle, RedactionMode } from '../shared/model';
import { parseAppPreferences } from '../shared/app-preferences';
import { t } from '../shared/messages';
import { ColorControl } from './ColorControl';
import { FeatureDialog } from './FeatureDialog';
import { InfoTip } from './InfoTip';
import { TextVisualField } from './AnnotationControls';

export function annotationDefaultsNote(): string { return t('这些默认值用于新打开的截图与项目，只保存在本机；编辑器中随时可以临时修改，不影响已保存的标注。'); }

const defaultTools = [
  { id: 'arrow', label: '箭头' }, { id: 'line', label: '直线' }, { id: 'rectangle', label: '矩形' }, { id: 'ellipse', label: '圆形' },
  { id: 'freehand', label: '自由画笔' }, { id: 'text', label: '文字' }, { id: 'counter', label: '计数' }, { id: 'highlight', label: '荧光笔' },
  { id: 'spotlight', label: '聚光' }, { id: 'redact', label: '打码' },
] as const;

export function AnnotationDefaultsPanel({ close, embedded = false }: { close?: () => void; embedded?: boolean }) {
  const [draft, setDraft] = useState<AppPreferences>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const summary = useRef<HTMLParagraphElement>(null);
  async function load() {
    setLoading(true); setError('');
    try {
      const result = await window.easyshot.appPreferences();
      if (!result.ok) throw new Error(result.error);
      setDraft(result.value);
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (error && !saving && !loading) summary.current?.focus(); }, [error, saving, loading]);
  function update(value: AnnotationDefaults) { if (draft) { setDraft({ ...draft, annotation: value }); setError(''); setMessage(''); } }
  async function save() {
    if (!draft) return;
    setSaving(true); setError(''); setMessage('');
    try {
      const result = await window.easyshot.setAppPreferences(parseAppPreferences(draft));
      if (!result.ok) throw new Error(result.error);
      setDraft(result.value); setMessage(t('已保存标注默认值'));
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setSaving(false); }
  }
  const annotation = draft?.annotation;
  const content = <form className="feature-content recognition-preferences annotation-defaults" onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="recognition-preferences-body">
        {loading && <p role="status">{t('正在加载标注默认值…')}</p>}
        {error && <p className="feature-error" role="alert" tabIndex={-1} ref={summary}>{error}</p>}
        {annotation && <fieldset disabled={loading || saving}>
          <legend>{t('画笔与形状')}</legend>
          <div className="recognition-fields">
            <label>{t('默认标注工具')}<select aria-label={t('默认标注工具')} value={annotation.tool} onChange={event => update({ ...annotation, tool: event.target.value as AnnotationDefaults['tool'] })}>{defaultTools.map(tool => <option key={tool.id} value={tool.id}>{t(tool.label)}</option>)}</select></label>
            <label className="object-size-field">{t('线条粗细')}<span>{annotation.stroke} px</span>
              <input aria-label={t('默认线条粗细')} type="range" min={2} max={12} step={1} value={annotation.stroke} onChange={event => update({ ...annotation, stroke: event.target.valueAsNumber })} />
            </label>
            <label>{t('箭头样式')}<select aria-label={t('默认箭头样式')} value={annotation.arrowStyle} onChange={event => update({ ...annotation, arrowStyle: event.target.value as ArrowStyle })}><option value="solid">{t('实心单向（默认）')}</option><option value="open">{t('开口单向')}</option><option value="double">{t('实心双向')}</option><option value="curve">{t('可编辑曲线')}</option></select></label>
            <TextVisualField value={annotation.textVisual} disabled={saving} change={textVisual => update({ ...annotation, textVisual })} />
            <label className="quick-swipe-setting"><input type="checkbox" aria-label={t('形状默认实心填充')} checked={annotation.shapeFilled} onChange={event => update({ ...annotation, shapeFilled: event.target.checked })} />{t('矩形与圆形默认实心填充')}</label>
          </div>
          <ColorControl label={t('默认标注颜色')} value={annotation.color} disabled={saving} change={color => update({ ...annotation, color })} />

          <legend>{t('荧光笔')}</legend>
          <ColorControl label={t('默认荧光笔颜色')} value={annotation.highlightColor} disabled={saving} change={highlightColor => update({ ...annotation, highlightColor })} />
          <div className="recognition-fields">
            <label className="object-size-field">{t('荧光笔不透明度')}<span>{annotation.highlightOpacity} %</span>
              <input aria-label={t('默认荧光笔不透明度')} type="range" min={10} max={80} step={1} value={annotation.highlightOpacity} onChange={event => update({ ...annotation, highlightOpacity: event.target.valueAsNumber })} />
            </label>
          </div>

          <legend>{t('打码')}</legend>
          <div className="recognition-fields">
            <label>{t('默认打码类型')}<select aria-label={t('默认打码类型')} value={annotation.redactionMode} onChange={event => update({ ...annotation, redactionMode: event.target.value as RedactionMode })}><option value="opaque">{t('实心遮盖（默认）')}</option><option value="blur">{t('高斯模糊')}</option><option value="box-blur">{t('均值模糊')}</option><option value="pixelate">{t('像素化')}</option><option value="random-pixelate">{t('随机像素化')}</option></select></label>
            {annotation.redactionMode !== 'opaque' && <label>{t('打码强度')}<span><input aria-label={t('默认打码强度')} type="number" min={1} max={64} step={1} value={Number.isNaN(annotation.redactionStrength) ? '' : annotation.redactionStrength} onChange={event => update({ ...annotation, redactionStrength: event.target.valueAsNumber })} /> px</span></label>}
          </div>
          <p className="tip-row">{t('打码默认值')}<InfoTip label={t('默认打码说明')}>{t('只有实心遮盖会永久替换像素；模糊与像素化可能保留可推断的信息。默认值只决定新对象，选中已有对象时仍以对象自身设置优先。')}</InfoTip></p>
        </fieldset>}
      </div>
      <div className="feature-actions">
        {message && <p className="feature-success" role="status">{message}</p>}
        {!draft && !loading && <button className="button secondary" type="button" onClick={() => void load()}>{t('重新加载标注默认值')}</button>}
        <button className="button primary" type="submit" disabled={loading || saving || !draft}>{saving ? t('正在保存…') : t('保存标注默认值')}</button>
      </div>
    </form>;
  return embedded ? content : <FeatureDialog title={t('标注默认值')} description={annotationDefaultsNote()} close={close ?? (() => undefined)} preventClose={saving}>{content}</FeatureDialog>;
}
