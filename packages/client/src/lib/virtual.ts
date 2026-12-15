import { useCallback, useEffect, useState, type RefObject } from 'react';

export interface VirtualWindowOptions {
  count: number;
  rowHeight: number;
  overscan?: number;
  scrollRef: RefObject<HTMLElement | null>;
  enabled?: boolean;
}

export interface VirtualWindow {
  start: number;
  end: number;
  topPad: number;
  bottomPad: number;
  scrollToIndex: (index: number) => void;
}

function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  let cur: HTMLElement | null = el;
  while (cur) {
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(cur) : null;
    if (style && (style.overflowY === 'auto' || style.overflowY === 'scroll')) {
      // An `overflow-x: auto` wrapper computes `overflowY: 'auto'` without bounding height;
      // skip `auto` containers that have layout height and do not overflow vertically.
      if (style.overflowY === 'scroll' || cur.scrollHeight > cur.clientHeight || cur.clientHeight === 0) {
        return cur;
      }
    }
    cur = cur.parentElement;
  }
  return el;
}

function listOffsetInTarget(el: HTMLElement | null, target: HTMLElement): number {
  if (!el || el === target) return 0;
  const targetRect = target.getBoundingClientRect();
  const listRect = el.getBoundingClientRect();
  // In jsdom or unlaid-out environments rects are 0x0; avoid adding scrollTop to 0.
  if (targetRect.height === 0 && listRect.height === 0) return 0;
  return Math.max(0, listRect.top - targetRect.top + target.scrollTop);
}

/**
 * Windowed virtualization hook for long vertical lists and flattened trees.
 * Renders all items when `enabled` is false; otherwise renders only the visible slice + `overscan`.
 */
export function useVirtualWindow({
  count,
  rowHeight,
  overscan = 15,
  scrollRef,
  enabled = true,
}: VirtualWindowOptions): VirtualWindow {
  const [metrics, setMetrics] = useState({ scrollTop: 0, height: 600 });

  useEffect(() => {
    if (!enabled) return;
    const el = scrollRef.current;
    const target = findScrollParent(el);
    if (!target) return;

    const measure = () => {
      const h = target.clientHeight > 0 ? target.clientHeight : 600;
      const offset = listOffsetInTarget(el, target);
      const top = Math.max(0, target.scrollTop - offset);
      setMetrics((prev) => (prev.scrollTop === top && prev.height === h ? prev : { scrollTop: top, height: h }));
    };

    measure();
    target.addEventListener('scroll', measure, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
      ro.observe(target);
      if (el && el !== target) ro.observe(el);
    }
    return () => {
      target.removeEventListener('scroll', measure);
      ro?.disconnect();
    };
  }, [enabled, scrollRef, count]);

  const scrollToIndex = useCallback(
    (index: number) => {
      const el = scrollRef.current;
      const target = findScrollParent(el);
      if (!target || index < 0) return;
      const offset = listOffsetInTarget(el, target);
      const top = offset + index * rowHeight;
      const h = target.clientHeight > 0 ? target.clientHeight : 600;
      if (top < target.scrollTop) {
        target.scrollTop = top;
      } else if (top + rowHeight > target.scrollTop + h) {
        target.scrollTop = Math.max(0, top - h + rowHeight);
      }
      const rel = Math.max(0, target.scrollTop - offset);
      setMetrics((prev) => (prev.scrollTop === rel && prev.height === h ? prev : { scrollTop: rel, height: h }));
    },
    [scrollRef, rowHeight]
  );

  if (!enabled || count === 0) {
    return { start: 0, end: count, topPad: 0, bottomPad: 0, scrollToIndex };
  }

  const visibleCount = Math.ceil(metrics.height / rowHeight);
  const rawStart = Math.floor(metrics.scrollTop / rowHeight) - overscan;
  const start = Math.max(0, rawStart);
  const end = Math.min(count, Math.floor(metrics.scrollTop / rowHeight) + visibleCount + overscan);
  const topPad = start * rowHeight;
  const bottomPad = Math.max(0, (count - end) * rowHeight);

  return { start, end, topPad, bottomPad, scrollToIndex };
}
