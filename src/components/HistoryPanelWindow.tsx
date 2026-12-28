import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent } from 'react';
import { ArrowsIn, ArrowsOut, ClockCounterClockwise, Copy, HandGrabbing, ImageSquare, MagnifyingGlass, PushPin, PushPinSlash, Record, Trash, X } from '@phosphor-icons/react';
import type { Result } from '../shared/model';
import { mediaHistory } from '../shared/history';
import type { MediaHistoryEntry } from '../shared/history';
import { browseHistory, compactHistory, historyTitle, moveFocus, selectCard, selectRange, toggleCard } from '../shared/history-browser';
import type { HistoryKind, HistorySpan } from '../shared/history-browser';
import { historyPanelSizes } from '../shared/history-panel';
import { formatDate, formatTime } from '../shared/format';
import { t } from '../shared/messages';
import { useLocale } from '../locale';
import '../history-panel.css';

function unwrap<T>(result: Result<T>): T { if (!result.ok) throw new Error(result.error); return result.value; }

const kinds = ['all', 'image', 'recording'] as const;
const spans = ['all', '24h', '7d', '30d'] as const;
const spanLabels: Record<HistorySpan, Parameters<typeof t>[0]> = { all: '全部', '24h': '24 小时内', '7d': '7 天内', '30d': '30 天内' };
const kindLabels: Record<HistoryKind, Parameters<typeof t>[0]> = { all: '全部', image: '图片', recording: '录屏' };

type Mode = 'compact' | 'expanded';

const entryKey = (entry: MediaHistoryEntry) => `${entry.kind}:${entry.item.id}`;

export function HistoryPanelWindow() {
  useLocale();
  const [entries, setEntries] = useState<MediaHistoryEntry[]>([]);
  const [mode, setMode] = useState<Mode>('compact');
  const [kind, setKind] = useState<HistoryKind>('all');
  const [span, setSpan] = useState<HistorySpan>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [anchor, setAnchor] = useState(-1);
  const [focus, setFocus] = useState(-1);
  const [pinned, setPinned] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const panel = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const snapshot = unwrap(await window.easyshot.historyPanel('list'));
      setEntries(mediaHistory(snapshot.images, snapshot.recordings));
      setError('');
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setLoaded(true); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const stopHistory = window.easyshot.onHistoryChanged(() => void load());
    const stopRecordings = window.easyshot.onRecordingsChanged(() => void load());
    return () => { stopHistory(); stopRecordings(); };
  }, [load]);
  useEffect(() => { panel.current?.focus(); }, []);
  // The window is only as large as the current mode needs; the main process keeps it top-centre.
  useEffect(() => { void window.easyshot.historyPanel('resize', historyPanelSizes[mode]); }, [mode]);
  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(''), 3000);
    return () => clearTimeout(timer);
  }, [message]);

  const visible = useMemo(() => browseHistory(entries, { kind, span, query }, Date.now()), [entries, kind, span, query]);
  const shown = mode === 'compact' ? compactHistory(visible) : visible;
  const keys = shown.map(entryKey);
  const selectedEntries = visible.filter(entry => selected.includes(entryKey(entry)));
  const selectedImages = selectedEntries.filter(entry => entry.kind === 'image');

  function check(result: Result<unknown>) { if (!result.ok) throw new Error(result.error); }
  function fail(failure: unknown) { setError(failure instanceof Error ? failure.message : String(failure)); setMessage(''); }
  function open(entry: MediaHistoryEntry) {
    void window.easyshot.historyPanel('open', { kind: entry.kind, id: entry.item.id }).then(check).catch(fail);
  }
  function clearSelection() { setSelected([]); setAnchor(-1); }

  async function copySelected() {
    const images = selectedEntries.filter(entry => entry.kind === 'image');
    if (!images.length) { setMessage(t('录屏暂不支持复制到剪贴板')); return; }
    try {
      const copied = unwrap(await window.easyshot.historyPanel('copy', images.map(entry => ({ kind: entry.kind, id: entry.item.id }))));
      setMessage(t('已复制 {count} 项', { count: copied }));
    } catch (failure) { fail(failure); }
  }
  async function deleteSelected() {
    if (!selectedEntries.length) return;
    try {
      const removed = unwrap(await window.easyshot.historyPanel('delete', selectedEntries.map(entry => ({ kind: entry.kind, id: entry.item.id }))));
      setMessage(t('已删除 {count} 项', { count: removed }));
      clearSelection(); setFocus(-1);
      await load();
    } catch (failure) { fail(failure); }
  }
  // A plain click still opens in the compact strip; the modifiers that mean "pick several" there are
  // the same ones the home library honours, so a tick can start in either mode.
  function choose(index: number, event: ReactMouseEvent<HTMLElement>) {
    const key = keys[index];
    if (key === undefined) return;
    setFocus(index); setMessage('');
    if (event.shiftKey) { setSelected(current => selectRange(current, keys, anchor >= 0 ? anchor : index, index)); return; }
    if (event.metaKey || event.ctrlKey) { setSelected(current => toggleCard(current, key)); setAnchor(index); return; }
    if (mode === 'compact') { open(shown[index]); return; }
    setSelected(selectCard(keys, index)); setAnchor(index);
  }
  // The checkbox is the click target that never opens: it only decides what a later drag carries.
  function tick(index: number, extend: boolean) {
    const key = keys[index];
    if (key === undefined) return;
    setFocus(index); setMessage('');
    if (extend && anchor >= 0) { setSelected(current => selectRange(current, keys, anchor, index)); return; }
    setSelected(current => toggleCard(current, key)); setAnchor(index);
  }
  // Ticked cards drag out of the panel as real files, so a chat input or a folder takes the lot at
  // once. A card that is not ticked travels alone, which is how the home library behaves too.
  function dragEntries(event: ReactDragEvent<HTMLElement>, entries: readonly MediaHistoryEntry[]) {
    // The main process owns this drag. Letting Chromium start a second drag session for the same
    // gesture strands the renderer's drag loop on macOS (and can lock the whole window).
    event.preventDefault();
    const images = entries.filter(entry => entry.kind === 'image');
    if (!images.length) return;
    try {
      event.dataTransfer.effectAllowed = 'copy';
      window.easyshot.startHistoryPanelDrag(images.map(entry => ({ id: entry.item.id, name: entry.item.name })));
    } catch (failure) { fail(failure); }
  }
  function dragCard(event: ReactDragEvent<HTMLElement>, entry: MediaHistoryEntry) {
    if (entry.kind !== 'image') { event.preventDefault(); return; }
    dragEntries(event, selected.includes(entryKey(entry)) ? selectedEntries : [entry]);
  }
  function collapse() { setMode('compact'); clearSelection(); setFocus(-1); }
  function togglePinned() { const next = !pinned; setPinned(next); void window.easyshot.historyPanel('pin', next).then(check).catch(fail); }
  function onKeyDown(event: KeyboardEvent) {
    const typing = event.target instanceof HTMLElement && (event.target.tagName === 'INPUT' || event.target.tagName === 'TEXTAREA');
    if (typing && event.key !== 'Escape') return;
    const horizontal = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    const vertical = mode === 'expanded' ? event.key === 'ArrowDown' ? 4 : event.key === 'ArrowUp' ? -4 : 0 : 0;
    const motion = horizontal || vertical;
    if (motion && !typing) {
      event.preventDefault();
      const next = moveFocus(focus, motion, shown.length);
      setFocus(next);
      if (event.shiftKey && next >= 0) setSelected(current => selectRange(current, keys, anchor >= 0 ? anchor : next, next));
      else if (!event.shiftKey) setAnchor(next);
      return;
    }
    const command = event.metaKey || event.ctrlKey;
    if (command && event.key.toLowerCase() === 'a') { event.preventDefault(); setSelected(keys); return; }
    if (command && event.key.toLowerCase() === 'c') { event.preventDefault(); void copySelected(); return; }
    if (command && event.key.toLowerCase() === 'e') { event.preventDefault(); mode === 'compact' ? setMode('expanded') : collapse(); return; }
    if (event.key === 'Enter' && shown[focus]) { event.preventDefault(); open(shown[focus]); return; }
    if ((event.key === 'Backspace' || event.key === 'Delete') && selected.length) { event.preventDefault(); void deleteSelected(); return; }
    if (event.key === 'Escape') {
      event.preventDefault();
      // Escape peels one layer at a time: the ticks first, then the expanded panel, then the panel.
      if (selected.length) { clearSelection(); return; }
      if (mode === 'expanded') collapse();
      else void window.easyshot.historyPanel('close').then(check).catch(fail);
    }
  }
  // The panel outlives focus: after a delete the clicked card unmounts, so a window-level listener
  // keeps Escape and the shortcuts working wherever focus lands.
  const handler = useRef(onKeyDown);
  handler.current = onKeyDown;
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handler.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  function card(entry: MediaHistoryEntry, index: number) {
    const key = entryKey(entry), title = historyTitle(entry), chosen = selected.includes(key);
    const image = entry.kind === 'image';
    return <article key={key} className={`history-card${chosen ? ' selected' : ''}${focus === index ? ' focused' : ''}`}
      data-entry-key={key} data-checked={chosen} draggable={image} onDragStart={event => dragCard(event, entry)}>
      <input className="history-pick" type="checkbox" checked={chosen} aria-label={t('选择 {name}', { name: title })}
        onClick={event => { event.stopPropagation(); if (event.shiftKey) event.preventDefault(); tick(index, event.shiftKey); }}
        onChange={() => undefined} />
      <button type="button" className="history-card-open"
        aria-label={image ? t('打开 {name}', { name: title }) : t('打开录屏 {id}', { id: entry.item.id })}
        title={image ? t('点击打开原图，也可直接拖到其他应用') : `${t('录屏')} · ${formatDate(entry.item.createdAt)}`}
        onClick={event => choose(index, event)}
        onDoubleClick={() => open(entry)}>
        <span className="history-card-media">
          {image ? <img src={entry.item.thumbnail} alt="" draggable={false} />
            : <span className="history-card-recording"><Record size={26} aria-hidden="true" /><span>{t('{seconds} 秒', { seconds: (entry.item.durationMs / 1000).toFixed(1) })}</span></span>}
        </span>
        <span className="history-card-caption"><strong>{title}</strong>
          <span>{image ? `${entry.item.width} × ${entry.item.height}` : t('录屏')} · {formatTime(entry.item.createdAt)}</span></span>
      </button>
    </article>;
  }

  return <div ref={panel} className={`history-panel ${mode}`} tabIndex={-1}>
    <header className="history-panel-head">
      <span className="history-panel-title"><ClockCounterClockwise size={15} aria-hidden="true" />{t('本地历史')}
        <span className="history-panel-count" aria-live="polite">{visible.length === 1 ? t('1 项') : t('{count} 项', { count: visible.length })}</span></span>
      {mode === 'compact' && selected.length > 0 && <span className="history-selection-chip" role="group" aria-label={t('已选 {count} 项', { count: selected.length })}>
        <span className="history-selection-count">{t('已选 {count} 项', { count: selected.length })}</span>
        {selectedImages.length > 0 && <button type="button" className="history-drag-pill" draggable
          aria-label={t('将选中的截图拖到其他应用')} title={t('将选中的截图拖到其他应用')}
          onDragStart={event => dragEntries(event, selectedImages)}><HandGrabbing size={13} aria-hidden="true" />{t('拖到应用')}</button>}
        <button type="button" className="history-chip-clear" aria-label={t('取消选择')} title={t('取消选择')} onClick={clearSelection}><X size={12} aria-hidden="true" /></button>
      </span>}
      {mode === 'compact' && <span className="history-pills" role="group" aria-label={t('历史类型')}>
        {kinds.map(value => <button type="button" key={value} aria-pressed={kind === value} onClick={() => { setKind(value); clearSelection(); }}>{t(kindLabels[value])}</button>)}
      </span>}
      <span className="history-panel-controls">
        <button type="button" aria-label={mode === 'compact' ? t('打开完整历史') : t('收起')} title={mode === 'compact' ? t('打开完整历史') : t('收起')}
          onClick={() => mode === 'compact' ? setMode('expanded') : collapse()}>{mode === 'compact' ? <ArrowsOut size={15} /> : <ArrowsIn size={15} />}</button>
        <button type="button" aria-label={pinned ? t('取消固定') : t('固定')} title={pinned ? t('取消固定') : t('固定')} aria-pressed={pinned} onClick={togglePinned}>
          {pinned ? <PushPinSlash size={15} weight="fill" /> : <PushPin size={15} />}</button>
        <button type="button" aria-label={t('关闭历史浮窗')} title={t('关闭历史浮窗')} onClick={() => void window.easyshot.historyPanel('close').then(check).catch(fail)}><X size={15} /></button>
      </span>
    </header>

    {mode === 'expanded' && <div className="history-panel-tools">
      <span className="history-pills" role="group" aria-label={t('历史类型')}>
        {kinds.map(value => <button type="button" key={value} aria-pressed={kind === value} onClick={() => { setKind(value); clearSelection(); }}>{t(kindLabels[value])}</button>)}
      </span>
      <label className="history-search"><MagnifyingGlass size={14} aria-hidden="true" />
        <input value={query} placeholder={t('搜索截图与录屏名称')} aria-label={t('搜索截图与录屏名称')} onChange={event => setQuery(event.target.value)} /></label>
      <span className="history-pills spans" role="group" aria-label={t('时间范围')}>
        {spans.map(value => <button type="button" key={value} aria-pressed={span === value} onClick={() => { setSpan(value); clearSelection(); }}>{t(spanLabels[value])}</button>)}
      </span>
    </div>}

    {error && <div className="history-panel-error" role="alert">{t('历史读取失败：{error}', { error })}
      <button type="button" onClick={() => { setError(''); void load(); }}>{t('重试')}</button></div>}

    {!shown.length ? <div className="history-panel-empty">
      <ImageSquare size={26} weight="light" aria-hidden="true" />
      <strong>{loaded ? (entries.length ? t('没有匹配的记录') : t('还没有捕捉内容')) : t('正在读取本地历史…')}</strong>
    </div> : <div className={mode === 'compact' ? 'history-strip' : 'history-grid'} aria-label={t('本地历史列表')}>
      {shown.map(card)}
    </div>}

    {mode === 'expanded' && <footer className={`history-panel-foot selection${selected.length ? ' active' : ''}`}>
      {selected.length ? <>
        <span className="history-selected">{t('已选 {count} 项', { count: selected.length })}</span>
        <span className="history-selection-actions">
          <button type="button" className="history-drag-button" draggable={selectedImages.length > 0} disabled={!selectedImages.length}
            aria-label={t('将选中的截图拖到其他应用')} title={t('将选中的截图拖到其他应用')}
            onDragStart={event => dragEntries(event, selectedImages)}><HandGrabbing size={14} aria-hidden="true" />{t('拖到应用')}</button>
          <button type="button" onClick={() => void copySelected()}><Copy size={14} aria-hidden="true" />{t('复制')}</button>
          <button type="button" onClick={() => { const entry = selectedEntries[0]; if (entry) open(entry); }}><ArrowsOut size={14} aria-hidden="true" />{t('打开')}</button>
          <button type="button" className="danger" onClick={() => void deleteSelected()}><Trash size={14} aria-hidden="true" />{t('删除')}</button>
        </span>
        <button type="button" className="history-clear-selection" onClick={clearSelection}>{t('取消选择')}</button>
      </> : <span className="history-hint">{t('勾选后可一起拖到其他应用 · ⇧ 连选 ⌘A 全选')}</span>}
    </footer>}
    {message && <span className="history-toast" role="status">{message}</span>}
  </div>;
}
