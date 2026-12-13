import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Fixed-row-height windowing: only the rows in view (plus a margin) are in the DOM, so 5,000 songs
 * scroll as smoothly as 50. No dependency; rows must all be `rowHeight` px tall.
 */
export function VirtualList<T>({ items, rowHeight, render, overscan = 8, className }: {
  items: readonly T[];
  rowHeight: number;
  render: (item: T, index: number) => ReactNode;
  overscan?: number;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Only the visible RANGE is state: scrolling inside the same rows causes no re-render.
  const [range, setRange] = useState({ first: 0, last: Math.min(items.length, 30) });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const first = Math.max(0, Math.floor(el.scrollTop / rowHeight) - overscan);
      const last = Math.min(items.length, Math.ceil((el.scrollTop + (el.clientHeight || 600)) / rowHeight) + overscan);
      setRange((r) => (r.first === first && r.last === last ? r : { first, last }));
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      ro.disconnect();
    };
  }, [items.length, rowHeight, overscan]);

  const { first, last } = range;
  return (
    <div ref={ref} className={`overflow-y-auto ${className ?? ''}`} role="list">
      <div style={{ height: items.length * rowHeight, position: 'relative' }}>
        {items.slice(first, last).map((item, i) => (
          <div key={first + i} role="listitem" style={{ position: 'absolute', top: (first + i) * rowHeight, left: 0, right: 0, height: rowHeight }}>
            {render(item, first + i)}
          </div>
        ))}
      </div>
    </div>
  );
}
