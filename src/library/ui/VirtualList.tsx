import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { reducedMotion } from '@/prefs/prefs';
import { asideBy, useListDrag, type ListDrag } from './listDrag';

/**
 * Fixed-row-height windowing: only the rows in view (plus a margin) are in the DOM, so 5,000 songs
 * scroll as smoothly as 50. No dependency; rows must all be `rowHeight` px tall.
 *
 * `anchor` + `itemKey` (2026-12-18, songs joining the list while a folder is scanned): when the items change while
 * `anchor` is on (or was on for the previous items), a list scrolled down keeps the row at its top where it was, so
 * songs sorted in above it do not push the rows under the finger. At the very top the list simply fills in. Off, the
 * list behaves exactly as before (scrollTop kept).
 *
 * `head` (M14 filter leftovers, 2026-12-19: the artist bar scrolling away with the songs on short phones): content
 * above the rows, inside the same scroller, so it scrolls away with them 1:1. The rows' window is measured from where
 * the rows begin; `role="list"` moves to the rows' box so the head is not a list child. Without `head`, nothing changes.
 */
/** The rows to render: those in view (plus `overscan` each side), `headH` px of other content above the rows. */
export function windowRange(scrollTop: number, viewH: number, n: number, rowHeight: number, overscan: number, headH = 0) {
  const top = Math.max(0, scrollTop - headH);
  const shown = Math.max(0, scrollTop + (viewH || 600) - headH);
  return { first: Math.max(0, Math.floor(top / rowHeight) - overscan), last: Math.min(n, Math.ceil(shown / rowHeight) + overscan) };
}

export function VirtualList<T>({ items, rowHeight, render, overscan = 8, className, itemKey, anchor = false, head, onRest, drag }: {
  /** Rows can be dragged to another place (listDrag.ts). */
  drag?: ListDrag;
  items: readonly T[];
  rowHeight: number;
  render: (item: T, index: number) => ReactNode;
  overscan?: number;
  className?: string;
  itemKey?: (item: T) => string;
  anchor?: boolean;
  head?: ReactNode;
  /** The rows really in view [first, last), once the list has not moved for half a second (also when it first shows, and
   *  when its items change). */
  onRest?: (first: number, last: number) => void;
}) {
  const rest = useRef(onRest);
  rest.current = onRest;
  const ref = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const hasHead = head !== undefined && head !== null && head !== false;
  /** Where the rows begin inside the scrolled content (0 without a head). */
  const headH = (el: HTMLDivElement) => (hasHead && body.current ? body.current.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop : 0);
  // Only the visible RANGE is state: scrolling inside the same rows causes no re-render.
  const [range, setRange] = useState({ first: 0, last: Math.min(items.length, 30) });
  const rangeAt = (el: HTMLDivElement, n: number) => windowRange(el.scrollTop, el.clientHeight, n, rowHeight, overscan, headH(el));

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
    if (body.current && hasHead) ro.observe(body.current.previousElementSibling ?? body.current);
    return () => {
      el.removeEventListener('scroll', update);
      ro.disconnect();
    };
  }, [items.length, rowHeight, overscan, hasHead]); // rangeAt reads only rowHeight, overscan and the head

  const wantsRest = !!onRest;
  useEffect(() => {
    const el = ref.current;
    if (!el || !wantsRest) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const say = () => {
      if (document.hidden || !el.clientHeight) return;
      const { first, last } = windowRange(el.scrollTop, el.clientHeight, items.length, rowHeight, 0, headH(el));
      if (last > first) rest.current?.(first, last);
    };
    const wait = () => (clearTimeout(t), (t = setTimeout(say, 500)));
    wait();
    el.addEventListener('scroll', wait, { passive: true });
    return () => (clearTimeout(t), el.removeEventListener('scroll', wait));
  }, [items, rowHeight, wantsRest, hasHead]); // (headH reads only the refs)

  const prev = useRef({ items, anchor });
  useLayoutEffect(() => {
    const was = prev.current;
    prev.current = { items, anchor };
    const el = ref.current;
    if (!el || !itemKey || was.items === items || !(anchor || was.anchor)) return;
    const off = headH(el);
    const top = el.scrollTop - off;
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
    el.scrollTop = off + top + (j - i) * rowHeight;
    // The new range before paint, so the moved view never shows a blank frame.
    const r = rangeAt(el, items.length);
    setRange((cur) => (cur.first === r.first && cur.last === r.last ? cur : r));
  }); // every commit: `prev` must also follow `anchor` turning off without new items

  const { first, last } = range;
  const held = useListDrag(ref, body, items.length, rowHeight, drag);
  // A few songs came or went: the rows glide to their new places (a new order or another list shows at once).
  const seen = useRef({ items, held: false });
  useLayoutEffect(() => {
    const was = seen.current;
    seen.current = { items, held: !!held };
    const n = items.length - was.items.length;
    if (!itemKey || !body.current || was.items === items || !n || Math.abs(n) > 3 || !was.items.length || held || was.held || anchor || reducedMotion()) return;
    const old = new Map(was.items.slice(Math.max(0, first - 4), last + 4).map((x, i) => [itemKey(x), Math.max(0, first - 4) + i]));
    for (const el of body.current.querySelectorAll<HTMLElement>(':scope > [data-i]')) {
      const i = Number(el.dataset.i);
      if (items[i] === undefined || !el.animate) continue;
      const from = old.get(itemKey(items[i]));
      if (from === undefined) el.animate([{ opacity: 0 }, { opacity: 1 }], 220);
      else if (from !== i) el.animate([{ transform: `translateY(${(from - i) * rowHeight}px)` }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2, .8, .2, 1)' });
    }
  });
  // (the row in the hand stays, however far the list has moved under it)
  const rows = items.slice(first, last).map((_, i) => first + i);
  if (held && held.from < items.length && (held.from < first || held.from >= last)) rows.push(held.from);
  return (
    <div ref={ref} className={`overflow-y-auto ${className ?? ''}`} role={hasHead ? undefined : 'list'}>
      {hasHead && <div className="vl-head">{head}</div>}
      <div ref={body} role={hasHead ? 'list' : undefined} style={{ height: items.length * rowHeight, position: 'relative' }}>
        {held && <div className="vl-gap" style={{ top: held.to * rowHeight, height: rowHeight }} aria-hidden />}
        {rows.map((i) => {
          const by = asideBy(i, held, rowHeight);
          return (
            <div key={i} data-i={i} role="listitem" className={held ? (i === held.from ? 'vl-held' : 'vl-aside') : undefined} style={{ position: 'absolute', top: i * rowHeight, left: 0, right: 0, height: rowHeight, ...(held && i !== held.from ? { transform: by ? `translateY(${by}px)` : 'none' } : {}) }}>
              {render(items[i], i)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
