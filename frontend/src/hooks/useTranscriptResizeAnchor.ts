"use client";

import { useEffect, useRef } from "react";

/** Keep the same visible segment when wrapping changes during a native resize. */
export function useTranscriptResizeAnchor(recordId: string | undefined) {
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let width = container.clientWidth;
    let height = container.clientHeight;
    let frame = 0;
    let anchor: { element: HTMLElement; offset: number } | undefined;

    const remember = () => {
      // A resize-generated scroll must not overwrite the pre-resize anchor.
      if (container.clientWidth !== width || container.clientHeight !== height) return;
      const top = container.getBoundingClientRect().top;
      const segments = container.querySelectorAll<HTMLElement>(".transcript-segment");
      // Binary search avoids laying out every off-screen segment while scrolling.
      let low = 0, high = segments.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (segments[middle].getBoundingClientRect().bottom <= top) low = middle + 1;
        else high = middle;
      }
      const element = segments[low];
      anchor = element ? { element, offset: element.getBoundingClientRect().top - top } : undefined;
    };
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(remember);
    };
    const observer = new ResizeObserver(() => {
      if (container.clientWidth === width && container.clientHeight === height) return;
      width = container.clientWidth;
      height = container.clientHeight;
      if (anchor?.element.isConnected && container.scrollTop > 0) {
        const offset = anchor.element.getBoundingClientRect().top - container.getBoundingClientRect().top;
        container.scrollTop += offset - anchor.offset;
      }
      onScroll();
    });
    remember();
    observer.observe(container);
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      container.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [recordId]);
  return containerRef;
}
