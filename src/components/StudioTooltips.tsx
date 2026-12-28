import { useEffect, useRef } from 'react';

// Use one tooltip outside the scrolling inspector so hints can cross its edges.
export function StudioTooltips() {
  const tip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = tip.current!, root = node.parentElement!;
    let active: HTMLElement | null = null, original = '', timer = 0;
    function hide() {
      window.clearTimeout(timer);
      if (active && original && !active.title) active.title = original;
      active = null;
      node.hidden = true;
    }
    function enter(event: Event) {
      const button = event.target instanceof Element ? event.target.closest<HTMLElement>('button, [role=button]') : null;
      if (button === active) return;
      hide();
      if (!button || !button.querySelector('svg')) return;
      const label = button.title || button.getAttribute('aria-label');
      if (!label) return;
      active = button;
      original = button.title;
      button.title = '';
      timer = window.setTimeout(() => {
        if (!button.isConnected) return hide();
        node.textContent = label;
        node.hidden = false;
        const box = button.getBoundingClientRect();
        node.style.left = Math.max(6, Math.min(innerWidth - node.offsetWidth - 6, box.left + (box.width - node.offsetWidth) / 2)) + 'px';
        node.style.top = (box.top > node.offsetHeight + 12 ? box.top - node.offsetHeight - 7 : box.bottom + 7) + 'px';
      }, 300);
    }
    function blur(event: Event) {
      if (active === event.target) hide();
    }
    function scroll(event: Event) {
      if (active && event.target instanceof Element && event.target.contains(active) && !active.matches(':hover')) hide();
    }
    root.addEventListener('pointermove', enter);
    root.addEventListener('pointerover', enter);
    root.addEventListener('focusin', enter);
    root.addEventListener('pointerleave', hide);
    root.addEventListener('focusout', blur);
    root.addEventListener('pointerdown', hide);
    root.addEventListener('scroll', scroll, true);
    return () => {
      hide();
      root.removeEventListener('pointermove', enter);
      root.removeEventListener('pointerover', enter);
      root.removeEventListener('focusin', enter);
      root.removeEventListener('pointerleave', hide);
      root.removeEventListener('focusout', blur);
      root.removeEventListener('pointerdown', hide);
      root.removeEventListener('scroll', scroll, true);
    };
  }, []);
  return <div ref={tip} role="tooltip" className="studio-tip" hidden />;
}
