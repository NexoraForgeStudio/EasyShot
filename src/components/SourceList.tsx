import { useEffect, useRef, useState } from 'react';
import { AppWindow, ArrowClockwise, MagnifyingGlass, Monitor } from '@phosphor-icons/react';
import type { CaptureSource } from '../shared/model';
import { t } from '../shared/messages';
import { PermissionHelp } from './PermissionHelp';

export function SourceList({ selected, onSelect, disabled = false, kind }: {
  selected?: string; onSelect: (source: CaptureSource | undefined) => void; disabled?: boolean; kind?: CaptureSource['kind'];
}) {
  const [sources, setSources] = useState<CaptureSource[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef(0);
  async function load() {
    const id = ++request.current;
    setLoading(true); setError(''); setNotice('');
    try {
      const result = await window.easyshot.sources();
      if (!result.ok) throw new Error(result.error);
      if (id !== request.current) return;
      setSources(result.value);
      if (selected && !result.value.some(source => source.id === selected)) {
        onSelect(undefined); setNotice(t('已选来源已关闭或不再可用，请重新选择。'));
      }
    } catch (error) {
      if (id !== request.current) return;
      setSources([]); onSelect(undefined);
      setError(error instanceof Error ? error.message : t('无法读取截图来源'));
    } finally { if (id === request.current) setLoading(false); }
  }
  useEffect(() => { void load(); return () => { request.current++; }; }, []);
  useEffect(() => {
    const focus = () => { if (!disabled) void load(); };
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  }, [disabled, selected, onSelect]);
  const available = sources.filter(source => !kind || source.kind === kind);
  const visible = available.filter(source => source.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const noun = kind === 'window' ? '窗口' : kind === 'screen' ? '屏幕' : '来源';
  // The sense markers exist because English has to agree with the number inside a sentence — "1 window",
  // "5 windows" — while the Chinese key stays Window for every count. The marker never reaches that side.
  const label = `${noun}#${visible.length === 1 ? 'one' : 'plural'}`;
  // An empty list always reads as plural, which is the sense the two help sentences were written for.
  const helpLabel = `${noun}#plural`;
  return <div className="feature-sources">
    <div className="source-toolbar">
      <label className="source-search"><MagnifyingGlass size={17} aria-hidden="true" /><input aria-label={t('搜索截图来源')} type="search" placeholder={kind === 'window' ? t('搜索窗口或网页标题') : t('搜索截图来源')} value={query} disabled={disabled} onChange={event => setQuery(event.target.value)} /></label>
      <span className="source-count" aria-live="polite">{t('{count} 个{label}', { count: visible.length, label: t(label) })}</span>
      <button className="button secondary" disabled={disabled || loading} onClick={() => void load()}><ArrowClockwise size={15} aria-hidden="true" />{t('刷新来源')}</button>
    </div>
    {loading && <p role="status">{t('正在读取屏幕与窗口…')}</p>}
    {error && <div className="feature-error" role="alert">{error}<PermissionHelp key={error} error={error} disabled={disabled} /></div>}
    {notice && <p className="source-hint" role="status">{notice}</p>}
    {!loading && !error && !visible.length && <p className="source-empty" role="status">{query.trim() ? t('没有匹配的{label}。请尝试窗口或网页标题，或刷新来源。', { label: t(helpLabel) }) : t('没有可用{label}。请将目标窗口切换到当前桌面，取消最小化后刷新来源，并确认屏幕录制权限。', { label: t(helpLabel) })}</p>}
    <div className="source-grid" aria-busy={loading}>{visible.map(source => <button key={source.id} disabled={disabled || loading} className={selected === source.id ? 'chosen' : ''} aria-label={t('选择 {name}', { name: source.name })} aria-pressed={selected === source.id} onClick={() => onSelect(source)}>
      <div className="source-preview"><img src={source.thumbnail} alt="" /></div><span>{source.appIcon ? <img className="source-app-icon" src={source.appIcon} alt="" /> : source.kind === 'window' ? <AppWindow size={18} aria-hidden="true" /> : <Monitor size={18} aria-hidden="true" />}<strong title={source.name}>{source.name}</strong><small>{source.kind === 'screen' ? t('屏幕') : t('窗口')}</small></span>
    </button>)}</div>
  </div>;
}
