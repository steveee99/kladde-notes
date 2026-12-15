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
      return cur;
    }
    cur = cur.parentElement;
  }
  return el;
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
    const target = findScrollParent(scrollRef.current);
    if (!target) return;

    const measure = () => {
      const h = target.clientHeight > 0 ? target.clientHeight : 600;
      const top = target.scrollTop;
      setMetrics((prev) => (prev.scrollTop === top && prev.height === h ? prev : { scrollTop: top, height: h }));
    };

    measure();
    target.addEventListener('scroll', measure, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
      ro.observe(target);
    }
    return () => {
      target.removeEventListener('scroll', measure);
      ro?.disconnect();
    };
  }, [enabled, scrollRef, count]);

  const scrollToIndex = useCallback(
    (index: number) => {
      const target = findScrollParent(scrollRef.current);
      if (!target || index < 0) return;
      const top = index * rowHeight;
      const h = target.clientHeight > 0 ? target.clientHeight : 600;
      if (top < target.scrollTop) {
        target.scrollTop = top;
      } else if (top + rowHeight > target.scrollTop + h) {
        target.scrollTop = Math.max(0, top - h + rowHeight);
      }
      setMetrics((prev) => ({ ...prev, scrollTop: target.scrollTop }));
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
