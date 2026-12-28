import { useEffect, useRef } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { t } from '../shared/messages';

export function InlineTextEditor({ id, value, style, existing, inputRef, change, compose, finish, cancel, save }: {
  id: string; value: string; style: CSSProperties; existing: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  change: (value: string) => void; compose: (active: boolean) => void;
  finish: () => void; cancel: () => void; save: (project: boolean) => void;
}) {
  const composing = useRef(false), pendingBlur = useRef(false);
  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    if (existing) inputRef.current?.select();
  }, [id]);
  return <textarea ref={inputRef} data-inline-text-editor className="inline-text-editor" aria-label={t('画布文字输入')}
    title={t('直接输入文字；Enter 换行；点击外部或 Ctrl/⌘ Enter 完成；Esc 取消')} placeholder={t('输入文字')}
    value={value} maxLength={300} style={style} spellCheck={false}
    onChange={event => change(event.target.value)}
    onCompositionStart={() => { composing.current = true; compose(true); }}
    onCompositionEnd={event => {
      change(event.currentTarget.value); composing.current = false; compose(false);
      if (pendingBlur.current) { pendingBlur.current = false; finish(); }
    }}
    onFocus={() => { pendingBlur.current = false; }}
    onBlur={() => { if (composing.current) pendingBlur.current = true; else finish(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (event.key === 'Escape') { event.preventDefault(); cancel(); }
      else if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); finish(); }
      else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); save(event.shiftKey); }
    }} />;
}
