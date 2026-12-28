import { useEffect, useRef, useState } from 'react';
import type { QuickAccessPreferences } from '../shared/model';
import { parseQuickAccessPreferences } from '../shared/quick-access';
import { t } from '../shared/messages';
import { FeatureDialog } from './FeatureDialog';
import { InfoTip } from './InfoTip';

export function quickAccessPreferencesNote(): string { return t('图片与录屏共用此设置。浮窗可跟随新截图所在屏幕，也可显示在全屏应用上方；新截图可从框选位置飞入浮窗。偏好保存在本机；位置与最近关闭记录仅在本次会话保留，退出后不恢复媒体。'); }

const panelActions = [
  { id: 'edit', label: '编辑' }, { id: 'copy', label: '复制' }, { id: 'save', label: '保存' }, { id: 'pin', label: '贴图' },
] as const;
const anchors = [
  { id: 'top-left', label: '左上角' }, { id: 'top-right', label: '右上角' }, { id: 'bottom-left', label: '左下角' }, { id: 'bottom-right', label: '右下角（默认）' },
] as const;

export function QuickAccessPreferencesPanel({ close, embedded = false }: { close?: () => void; embedded?: boolean }) {
  const [draft, setDraft] = useState<QuickAccessPreferences>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const summary = useRef<HTMLParagraphElement>(null);
  async function load() {
    setLoading(true); setError('');
    try {
      const result = await window.easyshot.quickAccessPreferences();
      if (!result.ok) throw new Error(result.error);
      setDraft(result.value);
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (error && !saving && !loading) summary.current?.focus(); }, [error, saving, loading]);
  function update(value: QuickAccessPreferences) { setDraft(value); setError(''); setMessage(''); }
  async function save() {
    setSaving(true); setError(''); setMessage('');
    try {
      const result = await window.easyshot.setQuickAccessPreferences(parseQuickAccessPreferences(draft));
      if (!result.ok) throw new Error(result.error);
      setDraft(result.value); setMessage(t('已保存快捷浮窗偏好'));
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setSaving(false); }
  }
  const content = <form className="feature-content recognition-preferences quick-access-preferences" onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="recognition-preferences-body">
        {loading && <p role="status">{t('正在加载快捷浮窗偏好…')}</p>}
        {error && <p className="feature-error" role="alert" tabIndex={-1} ref={summary}>{error}</p>}
        {draft && <fieldset disabled={loading || saving}>
          <legend>{t('浮窗显示与生命周期')}</legend>
          <div className="recognition-fields">
            <label>{t('快捷浮窗尺寸')}<select aria-label={t('快捷浮窗尺寸')} value={draft.size} onChange={event => {
              const size = event.target.value;
              if (size === 'small' || size === 'medium' || size === 'large') update({ ...draft, size });
              else setError(t('无效的快捷浮窗尺寸'));
            }}><option value="small">{t('小 · 280 × 560')}</option><option value="medium">{t('中 · 320 × 640（默认）')}</option><option value="large">{t('大 · 400 × 720')}</option></select></label>
            <label>{t('自动关闭闲置项')}<select aria-label={t('自动关闭闲置项')} value={draft.autoCloseSeconds} onChange={event => update({ ...draft, autoCloseSeconds: Number(event.target.value) })}>
              {[0, 5, 10, 30, 60].map(seconds => <option key={seconds} value={seconds}>{seconds ? t('{seconds} 秒', { seconds }) : t('永不（默认）')}</option>)}
            </select></label>
            <label className="quick-swipe-setting"><input type="checkbox" aria-label={t('启用滑动移出')} checked={draft.swipeToDismiss} onChange={event => update({ ...draft, swipeToDismiss: event.target.checked })} />{t('启用滑动移出（默认关闭）')}</label>
            <label className="quick-swipe-setting"><input type="checkbox" aria-label={t('跟随截图所在屏幕')} checked={draft.panelDisplay === 'follow-capture'} onChange={event => update({ ...draft, panelDisplay: event.target.checked ? 'follow-capture' : 'primary' })} />{t('跟随截图所在屏幕（默认关闭）')}</label>
            <label className="quick-swipe-setting"><input type="checkbox" aria-label={t('在全屏应用上方显示')} checked={draft.showOverFullScreen} onChange={event => update({ ...draft, showOverFullScreen: event.target.checked })} />{t('在全屏应用上方显示（默认开启）')}</label>
            <label className="quick-swipe-setting"><input type="checkbox" aria-label={t('飞入动画')} checked={draft.flightAnimation} onChange={event => update({ ...draft, flightAnimation: event.target.checked })} />{t('飞入动画（默认开启）')}</label>
            <label>{t('最多同时显示条目')}<select aria-label={t('最多同时显示条目')} value={draft.maxEntries} onChange={event => update({ ...draft, maxEntries: Number(event.target.value) })}>{Array.from({ length: 10 }, (_, index) => index + 1).map(count => <option key={count} value={count}>{count}</option>)}</select></label>
            <label>{t('新浮窗停靠角落')}<select aria-label={t('新浮窗停靠角落')} value={draft.anchor} onChange={event => update({ ...draft, anchor: event.target.value as QuickAccessPreferences['anchor'] })}>{anchors.map(anchor => <option key={anchor.id} value={anchor.id}>{t(anchor.label)}</option>)}</select></label>
          </div>
          <fieldset>
            <legend className="tip-row">{t('浮窗动作面板')}<InfoTip label={t('动作面板说明')}>{t('浮窗卡片只显示勾选的动作，至少保留一项；「贴图」仅作用于截图，录屏卡片自动隐藏。最多同时显示 1–10 条，超出时移除最旧的条目。停靠角落决定新浮窗的位置，拖动过的浮窗保持原位。')}</InfoTip></legend>
            <div className="recognition-languages quick-actions" role="group" aria-label={t('浮窗动作面板')}>
              {panelActions.map(action => {
                const enabled = draft.actions.includes(action.id);
                return <label key={action.id}><input type="checkbox" checked={enabled} disabled={enabled && draft.actions.length === 1} onChange={event => update({
                  ...draft,
                  actions: event.target.checked
                    ? panelActions.filter(item => item.id === action.id || draft.actions.includes(item.id)).map(item => item.id)
                    : draft.actions.filter(id => id !== action.id),
                })} />{t(action.label)}</label>;
              })}
            </div>
          </fieldset>
          <p className="tip-row">{t('生命周期与显示说明')}<InfoTip label={t('生命周期与显示说明')}>{t('逐项计时，悬停、键盘焦点、播放、文件操作及屏幕捕捉期间暂停；原生拖出后暂停到下一次返回浮窗交互，复制、保存不会立即关闭。关闭、超时及超出容量的条目按容量上限保留，可从侧栏或捕捉菜单恢复。滑动仅在专用区域生效，移出按钮始终可用，不影响缩略图文件拖放。浮窗首次出现时停在主显示器，之后停在你拖动放置的位置，拖动可跨显示器；勾选“跟随截图所在屏幕”后，新截图到来时浮窗才移动到截图所在的显示器并保持原来的相对位置。显示在全屏应用上方时出现在所有桌面和全屏空间。飞入动画约 0.65 秒，系统开启“减少动态效果”时直接显示。')}</InfoTip></p>
        </fieldset>}
      </div>
      <div className="feature-actions">
        {message && <p className="feature-success" role="status">{message}</p>}
        {!draft && !loading && <button className="button secondary" type="button" onClick={() => void load()}>{t('重新加载快捷浮窗偏好')}</button>}
        <button className="button primary" type="submit" disabled={loading || saving || !draft}>{saving ? t('正在保存…') : t('保存快捷浮窗偏好')}</button>
      </div>
    </form>;
  return embedded ? content : <FeatureDialog title={t('快捷浮窗偏好')} description={quickAccessPreferencesNote()} close={close ?? (() => undefined)} preventClose={saving}>{content}</FeatureDialog>;
}
