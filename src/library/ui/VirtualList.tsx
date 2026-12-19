import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Fixed-row-height windowing: only the rows in view (plus a margin) are in the DOM, so 5,000 songs
 * scroll as smoothly as 50. No dependency; rows must all be `rowHeight` px tall.
 *
 * `anchor` + `itemKey` (2026-12-18, songs joining the list while a folder is scanned): when the items change while
 * `anchor` is on (or was on for the previous items), a list scrolled down keeps the row at its top where it was, so
 * songs sorted in above it do not push the rows under the finger. At the very top the list simply fills in. Off, the
 * list behaves exactly as before (scrollTop kept).
 */
export function VirtualList<T>({ items, rowHeight, render, overscan = 8, className, itemKey, anchor = false }: {
  items: readonly T[];
  rowHeight: number;
  render: (item: T, index: number) => ReactNode;
  overscan?: number;
  className?: string;
  itemKey?: (item: T) => string;
  anchor?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Only the visible RANGE is state: scrolling inside the same rows causes no re-render.
  const [range, setRange] = useState({ first: 0, last: Math.min(items.length, 30) });
  const rangeAt = (el: HTMLDivElement, n: number) => ({
    first: Math.max(0, Math.floor(el.scrollTop / rowHeight) - overscan),
    last: Math.min(n, Math.ceil((el.scrollTop + (el.clientHeight || 600)) / rowHeight) + overscan),
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const { first, last } = rangeAt(el, items.length);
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
  }, [items.length, rowHeight, overscan]); // rangeAt reads only rowHeight and overscan

  const prev = useRef({ items, anchor });
  useLayoutEffect(() => {
    const was = prev.current;
    prev.current = { items, anchor };
    const el = ref.current;
    if (!el || !itemKey || was.items === items || !(anchor || was.anchor)) return;
    const top = el.scrollTop;
    if (top <= 0) return;
    const i = Math.floor(top / rowHeight);
    const held = was.items[i];
    if (held === undefined) return;
    const key = itemKey(held);
    let j = -1;
    for (let n = 0; n < items.length; n++)
      if (itemKey(items[n]) === key) {
        j = n;
        break;
      }
    if (j < 0 || j === i) return;
    el.scrollTop = top + (j - i) * rowHeight;
    // The new range before paint, so the moved view never shows a blank frame.
    const r = rangeAt(el, items.length);
    setRange((cur) => (cur.first === r.first && cur.last === r.last ? cur : r));
  }); // every commit: `prev` must also follow `anchor` turning off without new items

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
