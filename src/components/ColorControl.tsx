import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, Crosshair, Star } from '@phosphor-icons/react';
import type { Result } from '../shared/model';
import { maxFavoriteColors, pickScreenColor } from '../shared/colors';
import type { ScreenEyeDropper } from '../shared/colors';
import { t } from '../shared/messages';
import { InfoTip } from './InfoTip';

interface Palette {
  colors?: string[];
  pending: boolean;
  error: string;
  load: () => void;
  save: (color: string) => void;
  remove: (color: string) => void;
}
const PaletteContext = createContext<Palette | undefined>(undefined);
const quickColors = ['#ed5b45', '#f59f00', '#ffd43b', '#40c057', '#228be6', '#7950f2', '#e64980', '#868e96', '#ffffff', '#171717'] as const;

export function ColorPaletteProvider({ children }: { children: ReactNode }) {
  const [colors, setColors] = useState<string[]>();
  const [pending, setPending] = useState(false), [error, setError] = useState('');
  const locked = useRef(false), active = useRef(true);
  async function run(action: () => Promise<Result<string[]>>) {
    if (locked.current) return;
    locked.current = true; setPending(true); setError('');
    try {
      const result = await action();
      if (!result.ok) throw new Error(result.error);
      if (active.current) setColors(result.value);
    } catch (error) {
      if (active.current) setError(t('常用色板操作失败：{error}', { error: error instanceof Error ? error.message : t('请重试') }));
    } finally {
      locked.current = false;
      if (active.current) setPending(false);
    }
  }
  function load() { void run(() => window.easyshot.colorPalette()); }
  useEffect(() => {
    active.current = true; load();
    return () => { active.current = false; };
  }, []);
  return <PaletteContext.Provider value={{ colors, pending, error, load,
    save: color => { void run(() => window.easyshot.saveFavoriteColor(color)); },
    remove: color => { void run(() => window.easyshot.deleteFavoriteColor(color)); },
  }}>{children}</PaletteContext.Provider>;
}

export function ColorControl({ label, value, disabled, scope, change, compact = false }: {
  label: string; value: string; disabled: boolean; scope?: string | object; change: (color: string) => void; compact?: boolean;
}) {
  const palette = useContext(PaletteContext);
  if (!palette) throw new Error('颜色控件缺少共享色板');
  const request = useRef<AbortController | undefined>(undefined);
  const compactMenu = useRef<HTMLDetailsElement>(null);
  const [picking, setPicking] = useState(false), [error, setError] = useState(''), [status, setStatus] = useState('');
  useEffect(() => {
    setPicking(false);
    return () => { request.current?.abort(); request.current = undefined; };
  }, [value, disabled, scope]);
  async function pick(closeOnPick = false) {
    if (disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPicking(true); setError(''); setStatus(t('请点击屏幕选择颜色，Esc 取消'));
    try {
      const Picker = (window as Window & { EyeDropper?: ScreenEyeDropper }).EyeDropper;
      const color = await pickScreenColor(Picker, controller.signal);
      if (request.current !== controller || controller.signal.aborted) return;
      if (color) {
        change(color);
        setStatus(t('已取色 {color}，尚未收藏', { color }));
        if (closeOnPick) compactMenu.current?.removeAttribute('open');
      }
      else setStatus(t('已取消取色'));
    } catch (error) {
      if (request.current === controller && !controller.signal.aborted) {
        setError(t('屏幕取色失败：{error}', { error: error instanceof Error ? error.message : t('请重试') })); setStatus('');
      }
    } finally {
      if (request.current === controller) { request.current = undefined; setPicking(false); }
    }
  }
  const saved = palette.colors?.includes(value.toLowerCase());
  const full = (palette.colors?.length ?? 0) >= maxFavoriteColors;
  const favoriteList = <div className="color-palette-list">{palette.colors?.map(color => <div key={color}>
    <button type="button" aria-label={t('使用收藏颜色 {color}', { color })} aria-pressed={value.toLowerCase() === color} disabled={disabled || picking} onClick={() => { change(color); setError(''); setStatus(''); }}>
      <span aria-hidden="true" style={{ background: color }} /><code>{color.toUpperCase()}</code>
    </button>
    <button type="button" aria-label={t('删除收藏颜色 {color}', { color })} disabled={disabled || palette.pending} onClick={() => palette.remove(color)}>{t('删除')}</button>
  </div>)}</div>;
  if (compact) return <div className="color-control color-control--compact" role="group" aria-label={t('{label}设置', { label })}>
    <span className="compact-color-label">{t('颜色')}</span>
    <details ref={compactMenu} className="color-palette compact-color-menu">
      <summary aria-label={t('颜色选项')} title={t('颜色选项')}>
        <span className="compact-color-trigger-dot" style={{ background: value }} aria-hidden="true" />
        <span className="compact-accessible-text">{t('常用色板')} · {palette.colors?.length ?? '…'} / {maxFavoriteColors}</span>
      </summary>
      <div className="compact-color-popover">
        <div className="compact-quick-colors" role="group" aria-label={t('快速颜色')}>
          {quickColors.map(color => <button key={color} type="button" aria-label={t('使用颜色 {color}', { color })} title={color}
            aria-pressed={value.toLowerCase() === color} disabled={disabled || picking}
            onClick={() => { change(color); compactMenu.current?.removeAttribute('open'); }}>
            <span style={{ background: color }} aria-hidden="true" />
          </button>)}
        </div>
        <div className="compact-color-section-title">{t('自定义颜色')}</div>
        <div className="compact-custom-color-row">
          <label className="compact-native-color">
            <input aria-label={label} type="color" value={value} disabled={disabled || picking} onChange={event => { change(event.target.value); setError(''); setStatus(''); }} />
            <code>{value.toUpperCase()}</code>
          </label>
          <button type="button" className="compact-pick-color" aria-label={t('屏幕取色：{label}', { label })} disabled={disabled || picking} onClick={() => void pick(true)}>
            <Crosshair size={15} aria-hidden="true" />{t('屏幕取色')}
          </button>
          {picking && <button type="button" onClick={() => { request.current?.abort(); setPicking(false); setStatus(t('已取消取色')); }}>{t('取消取色')}</button>}
          <button className="compact-favorite-color" type="button" aria-label={t('收藏{label}', { label })} title={t('收藏颜色')} disabled={disabled || picking || palette.pending || !palette.colors || saved || full}
            onClick={() => palette.save(value)}>{saved ? <Check size={15} weight="bold" aria-hidden="true" /> : <Star size={15} aria-hidden="true" />}<span className="compact-accessible-text">{saved ? t('已收藏') : t('收藏颜色')}</span></button>
        </div>
        <div className="compact-palette-heading"><span>{t('常用色板')}</span><span>{palette.colors?.length ?? '…'} / {maxFavoriteColors}</span><InfoTip label={t('常用色板说明')}>{t('应用内共享，手动收藏并去重；删除不改变当前颜色。')}</InfoTip></div>
        {palette.pending && <p aria-live="polite">{t('正在更新常用色板…')}</p>}
        {palette.colors?.length === 0 && <p>{t('暂无收藏颜色。')}</p>}
        {full && <p>{t('已达 24 色上限，请先删除部分颜色再收藏。')}</p>}
        {favoriteList}
        {palette.error && <div className="color-control-error" role="alert">{palette.error}<button type="button" disabled={disabled || palette.pending} onClick={palette.load}>{t('重试读取常用色板')}</button></div>}
        {error && <p className="color-control-error" role="alert">{error}</p>}
        <p className="color-control-status" aria-live="polite">{status}</p>
      </div>
    </details>
  </div>;
  return <div className="color-control" role="group" aria-label={t('{label}设置', { label })}>
    <label className="color-control-value">{label}<span><input aria-label={label} type="color" value={value} disabled={disabled || picking} onChange={event => { change(event.target.value); setError(''); setStatus(''); }} /><code>{value.toUpperCase()}</code></span></label>
    <div className="color-control-actions">
      <button type="button" aria-label={t('屏幕取色：{label}', { label })} disabled={disabled || picking} onClick={() => void pick()}>{t('屏幕取色')}</button>
      {picking && <button type="button" onClick={() => { request.current?.abort(); setPicking(false); setStatus(t('已取消取色')); }}>{t('取消取色')}</button>}
      <button type="button" aria-label={t('收藏{label}', { label })} disabled={disabled || picking || palette.pending || !palette.colors || saved || full}
        title={full && !saved ? t('最多收藏 24 色，请先删除部分颜色') : undefined} onClick={() => palette.save(value)}>{saved ? t('已收藏') : t('收藏颜色')}</button>
    </div>
    <details className="color-palette">
      <summary>{t('常用色板')} · {palette.colors?.length ?? '…'} / {maxFavoriteColors}<InfoTip label={t('常用色板说明')}>{t('应用内共享，手动收藏并去重；删除不改变当前颜色。')}</InfoTip></summary>
      <div className="color-palette-body">
        {palette.pending && <p aria-live="polite">{t('正在更新常用色板…')}</p>}
        {palette.colors?.length === 0 && <p>{t('暂无收藏颜色。')}</p>}
        {full && <p>{t('已达 24 色上限，请先删除部分颜色再收藏。')}</p>}
        {favoriteList}
      </div>
    </details>
    {palette.error && <div className="color-control-error" role="alert">{palette.error}<button type="button" disabled={disabled || palette.pending} onClick={palette.load}>{t('重试读取常用色板')}</button></div>}
    {error && <p className="color-control-error" role="alert">{error}</p>}
    <p className="color-control-status" aria-live="polite">{status}</p>
  </div>;
}
