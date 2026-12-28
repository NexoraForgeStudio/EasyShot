import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Info } from '@phosphor-icons/react';
import { t } from '../shared/messages';

// Feature panels are modal <dialog>s, which paint in the top layer above normal content, so the
// bubble is a manual popover portalled to the body: it escapes the clipping panel and stays on top.
export function InfoTip({ label = t('说明'), children }: { label?: string; children: ReactNode }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const [box, setBox] = useState<DOMRect>();
  const [open, setOpen] = useState(false);
  const place = useCallback(() => setBox(trigger.current?.getBoundingClientRect()), []);
  useEffect(() => {
    const node = bubble.current;
    if (!node) return;
    const shown = node.matches(':popover-open');
    if (open && !shown) node.showPopover();
    if (!open && shown) node.hidePopover();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    const onScroll = () => place();
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, { capture: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', onScroll);
    };
  }, [open, place]);
  const width = 320, gap = 8;
  // Popovers carry a UA `inset: 0`, so the unused axes are pinned back to auto before the anchor wins.
  const style = box ? {
    left: Math.min(Math.max(12, box.left + box.width / 2 - width / 2), Math.max(12, window.innerWidth - width - 12)),
    width,
    top: box.bottom + gap + 160 > window.innerHeight && box.top > 180 ? 'auto' : box.bottom + gap,
    bottom: box.bottom + gap + 160 > window.innerHeight && box.top > 180 ? window.innerHeight - box.top + gap : 'auto',
    right: 'auto',
    margin: 0,
  } : undefined;
  return <span className="info-tip">
    <button type="button" ref={trigger} className="info-tip-trigger" aria-label={label} aria-describedby={open ? id : undefined}
      onClick={event => event.stopPropagation()}
      onMouseEnter={() => { place(); setOpen(true); }} onMouseLeave={() => setOpen(false)}
      onFocus={() => { place(); setOpen(true); }} onBlur={() => setOpen(false)}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); place(); setOpen(value => !value); } }}>
      <Info size={14} aria-hidden="true" />
    </button>
    {createPortal(<span className="info-tip-bubble" popover="manual" role="tooltip" id={id} ref={bubble} style={style}>{children}</span>, document.body)}
  </span>;
}
