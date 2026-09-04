"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { tooltipPosition } from '@/lib/tooltipPosition';

// One viewport-level layer keeps hints outside clipped cards and scroll panels.
export default function TooltipLayer() {
  const [active, setActive] = useState<{ owner: HTMLElement; text: string } | null>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hide = () => {
      clearTimeout(timer);
      setActive(null);
    };
    const findOwner = (target: EventTarget | null) => target instanceof Element
      ? target.closest<HTMLElement>('[data-tip]') : null;
    const show = (event: Event) => {
      if (event instanceof PointerEvent && event.pointerType === 'touch') return;
      const owner = findOwner(event.target);
      if (!owner) return;
      if (event instanceof PointerEvent && event.relatedTarget instanceof Node && owner.contains(event.relatedTarget)) return;
      hide();
      const open = () => {
        if (owner.isConnected && owner.dataset.tip) setActive({ owner, text: owner.dataset.tip });
      };
      if (event.type === 'focusin') open();
      else timer = setTimeout(open, 250);
    };
    const leave = (event: Event) => {
      const owner = findOwner(event.target);
      if (!owner) return;
      const related = (event as PointerEvent | FocusEvent).relatedTarget;
      if (related instanceof Node && owner.contains(related)) return;
      hide();
    };
    const keyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') hide(); };
    document.addEventListener('pointerover', show);
    document.addEventListener('pointerout', leave);
    document.addEventListener('focusin', show);
    document.addEventListener('focusout', leave);
    document.addEventListener('pointerdown', hide);
    document.addEventListener('scroll', hide, true);
    document.addEventListener('keydown', keyDown);
    window.addEventListener('resize', hide);
    window.addEventListener('blur', hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerover', show);
      document.removeEventListener('pointerout', leave);
      document.removeEventListener('focusin', show);
      document.removeEventListener('focusout', leave);
      document.removeEventListener('pointerdown', hide);
      document.removeEventListener('scroll', hide, true);
      document.removeEventListener('keydown', keyDown);
      window.removeEventListener('resize', hide);
      window.removeEventListener('blur', hide);
    };
  }, []);

  useLayoutEffect(() => {
    if (!active || !tooltip.current) return;
    const element = tooltip.current;
    const position = tooltipPosition(active.owner.getBoundingClientRect(), element.getBoundingClientRect(), {
      width: document.documentElement.clientWidth,
      height: document.documentElement.clientHeight,
    });
    element.style.left = `${position.left}px`;
    element.style.top = `${position.top}px`;
    element.style.visibility = 'visible';
    const previous = active.owner.getAttribute('aria-describedby');
    active.owner.setAttribute('aria-describedby', [previous, id].filter(Boolean).join(' '));
    return () => {
      if (previous === null) active.owner.removeAttribute('aria-describedby');
      else active.owner.setAttribute('aria-describedby', previous);
    };
  }, [active, id]);

  return active ? createPortal(
    <div ref={tooltip} id={id} role="tooltip" className="app-tooltip" style={{ visibility: 'hidden' }}>
      {active.text}
    </div>,
    document.body,
  ) : null;
}
