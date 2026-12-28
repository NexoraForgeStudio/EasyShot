import { useEffect, useRef, useState } from 'react';
import type { Result, TextPreset, TextStyle } from '../shared/model';
import { maxTextPresets, parseTextStyle } from '../shared/text-style';
import { t } from '../shared/messages';
import { InfoTip } from './InfoTip';

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

export function TextPresetControls({ value, disabled, selected = false, apply }: {
  value: TextStyle; disabled: boolean; selected?: boolean; apply: (style: TextStyle) => void;
}) {
  const [presets, setPresets] = useState<TextPreset[]>();
  const [name, setName] = useState('');
  const [pending, setPending] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  const active = useRef(true), running = useRef(false);
  const locked = disabled || pending;
  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true; setPending(true); setError(''); setMessage('');
    try { await action(); }
    catch (error) { if (active.current) setError(t('文字预设操作失败：{error}', { error: error instanceof Error ? error.message : t('请重试') })); }
    finally { running.current = false; if (active.current) setPending(false); }
  }
  async function load() {
    const entries = unwrap(await window.easyshot.textPresets());
    if (active.current) setPresets(entries);
  }
  useEffect(() => {
    active.current = true; void run(load);
    return () => { active.current = false; };
  }, []);
  return <section className="frame-controls image-text-presets" aria-label={t('文字样式预设')} aria-busy={pending}>
    <h2>{t('文字样式预设')}<InfoTip label={t('文字样式预设说明')}>{selected
      ? t('使用预设立即填入颜色与字号，可单步撤销。不会替换正在编辑的正文。')
      : t('使用预设设置后续新文字的颜色与字号，不修改已有标注或其他绘图工具。')}</InfoTip></h2>
    <label>{t('文字预设名称')}<input aria-label={t('文字预设名称')} type="text" maxLength={40} value={name} disabled={locked || !presets} onChange={event => setName(event.target.value)} /></label>
    <button type="button" className="button secondary full" disabled={locked || !presets || presets.length >= maxTextPresets} onClick={() => void run(async () => {
      const style = parseTextStyle(value);
      const entries = unwrap(await window.easyshot.saveTextPreset(name, style));
      if (active.current) { setPresets(entries); setName(''); setMessage(t('已保存文字预设，仅包含颜色与字号。')); }
    })}>{t('保存文字预设')}</button>
    <p className="tip-row">{t('预设存储规则')}<InfoTip label={t('预设存储规则说明')}>{t('本机共享并保留到下次启动，最多 20 个；同名需先删除。字号 16–320 px，不保存正文、位置或旋转。')}</InfoTip></p>
    {presets?.length === maxTextPresets && <p className="inspector-footnote">{t('已达 20 个文字预设上限，请先删除部分预设。')}</p>}
    {presets?.length === 0 && <p className="inspector-footnote">{t('暂无文字预设。')}</p>}
    <div className="saved-frame-presets text-preset-list">{presets?.map(preset => <div key={preset.id}>
      <button type="button" aria-label={t('使用文字预设 {name}', { name: preset.name })} aria-pressed={value.color.toLowerCase() === preset.style.color && value.fontSize === preset.style.fontSize}
        title={`${preset.name} · ${preset.style.fontSize} px · ${preset.style.color}`} disabled={locked} onClick={() => void run(async () => {
          apply(parseTextStyle(preset.style));
          if (active.current) setMessage(selected ? t('已填入预设，颜色与字号即时生效。') : t('已设置后续新文字样式；已有标注不变。'));
        })}>
        <span className="preset-swatch" aria-hidden="true" style={{ background: preset.style.color }} />
        <span>{preset.name}<small>{preset.style.fontSize} px · {preset.style.color.toUpperCase()}</small></span>
      </button>
      <button type="button" aria-label={t('删除文字预设 {name}', { name: preset.name })} disabled={locked} onClick={() => void run(async () => {
        const entries = unwrap(await window.easyshot.deleteTextPreset(preset.id));
        if (active.current) { setPresets(entries); setMessage(t('已删除文字预设，当前样式与已有文字不变。')); }
      })}>{t('删除')}</button>
    </div>)}</div>
    {message && <p className="inspector-footnote" aria-live="polite">{message}</p>}
    {error && <div className="frame-error" role="alert">{error}<button type="button" className="button secondary full" disabled={locked} onClick={() => void run(load)}>{t('重试读取文字预设')}</button></div>}
  </section>;
}
