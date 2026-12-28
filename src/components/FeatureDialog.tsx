import { useEffect, useRef } from 'react';
import type { ReactNode, PointerEvent } from 'react';
import { X } from '@phosphor-icons/react';
import { t } from '../shared/messages';
import { InfoTip } from './InfoTip';

export function FeatureDialog({ title, description, close, children, preventClose = false, draggable = false, full = false }: { title: string; description?: ReactNode; close: () => void; children: ReactNode; preventClose?: boolean; draggable?: boolean; full?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const anchor = useRef<{ x: number; y: number } | null>(null);
  // showModal() focuses the first focusable descendant, which is the header ⓘ; without this the
  // tooltip opens on its own every time a dialog mounts.
  useEffect(() => {
    dialog.current?.showModal();
    if (closeButton.current && !closeButton.current.disabled) closeButton.current.focus();
    else (document.activeElement as HTMLElement | null)?.blur();
  }, []);

  function onPointerDown(e: PointerEvent<HTMLElement>) {
    if (e.button !== 0) return;
    const el = dialog.current;
    if (!el) return;
    const cx = parseFloat(el.style.getPropertyValue('--drag-x') || '0');
    const cy = parseFloat(el.style.getPropertyValue('--drag-y') || '0');
    anchor.current = { x: e.clientX - cx, y: e.clientY - cy };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function onPointerMove(e: PointerEvent<HTMLElement>) {
    if (!anchor.current || !dialog.current) return;
    dialog.current.style.setProperty('--drag-x', `${e.clientX - anchor.current.x}px`);
    dialog.current.style.setProperty('--drag-y', `${e.clientY - anchor.current.y}px`);
  }
  function onPointerUp() { anchor.current = null; }

  const dragHandlers = draggable ? { onPointerDown, onPointerMove, onPointerUp } : {};
  return <dialog className={full ? 'feature-dialog editor-page-dialog' : 'feature-dialog'} data-draggable={draggable || undefined} ref={dialog} aria-label={t(title)} onCancel={event => { event.preventDefault(); if (!preventClose) close(); }}>
    <header className="feature-header" {...dragHandlers}>
      <div><span className="eyebrow">EASYSHOT WORKSPACE</span><h2>{t(title)}</h2>{description && <InfoTip label={t('{title}说明', { title: t(title) })}>{description}</InfoTip>}</div>
      <button className="icon-button" aria-label={t('关闭{title}', { title: t(title) })} disabled={preventClose} ref={closeButton} onClick={close} onPointerDown={e => e.stopPropagation()}><X size={21} /></button>
    </header>
    {children}
  </dialog>;
}
