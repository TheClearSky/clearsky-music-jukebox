import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBack } from '@/lib/back';
import { collections } from '@/collections/collections';
import { listOrders, SORT_NAMES, sortSongs, useListOrder, type SortBy } from '@/library/listOrder';
import type { Track } from '@/library/model';
import type { ListDrag } from '@/library/ui/listDrag';
import { moved } from './dragRows';
import { I, toast } from './kit';
import './quick.css';

const SORTS: readonly SortBy[] = ['title', 'artist', 'album', 'new', 'length'];
export type Sorted = { by: SortBy; tracks: readonly Track[]; options: readonly SortBy[]; choose: (by: SortBy) => void; dragOf: (shown: readonly Track[], narrowed: boolean) => ListDrag };

/** The songs of a page in the order chosen for it. `own`: the order it has by itself; `saved`: a saved playlist's id (its
 *  picked order is the playlist itself). */
export function useSorted(id: string, tracks: readonly Track[], own: 'title' | 'list', saved?: string): Sorted {
  const o = useListOrder(id);
  const picked = !!saved || !!o?.order;
  const by: SortBy = o && (o.by !== 'user' || picked) ? o.by : picked ? 'user' : own;
  const sorted = useMemo(() => (saved && by === 'user' ? tracks : by === own ? tracks : sortSongs(tracks, by, o?.order)), [tracks, by, own, saved, o?.order]);
  const options: SortBy[] = [...(picked ? (['user'] as const) : []), ...(own === 'list' && !saved ? (['list'] as const) : []), ...SORTS];
  const dragOf = (shown: readonly Track[], narrowed: boolean): ListDrag => ({
    no: narrowed ? () => toast('Clear the search and filters to move songs') : undefined,
    onMove(from, to) {
      const keys = moved(shown.map((t) => t.trackKey), from, to);
      const before = tracks.map((t) => t.trackKey);
      if (saved) void collections().reorder(saved, keys);
      if (saved) by !== 'user' && void listOrders.sortBy(id, 'user');
      else void listOrders.pick(id, keys);
      if (by === 'user') return;
      toast('Your own order now (sort: User picked)', { label: 'Undo', run: () => (saved && void collections().reorder(saved, before), void listOrders.put(id, o)) });
    },
  });
  return { by, tracks: sorted, options, choose: (x) => void listOrders.sortBy(id, x), dragOf };
}

export function SortKey({ s }: { s: Sorted }) {
  const [open, setOpen] = useState<{ root: HTMLElement; left: number; top: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useBack(!!open, () => setOpen(null));
  useEffect(() => {
    if (!open) return;
    const out = (e: Event) => !menu.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node) && setOpen(null);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return (e.preventDefault(), setOpen(null), btn.current?.focus());
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      const all = [...(menu.current?.querySelectorAll<HTMLElement>('button') ?? [])];
      all[(all.indexOf(document.activeElement as HTMLElement) + step + all.length) % all.length]?.focus();
    };
    menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
    window.addEventListener('pointerdown', out);
    window.addEventListener('scroll', out, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', out);
      window.removeEventListener('scroll', out, true);
      window.removeEventListener('keydown', key);
    };
  }, [open]);
  const toggle = () => {
    const root = btn.current?.closest<HTMLElement>('.px-root');
    if (open || !root || !btn.current) return setOpen(null);
    const rr = root.getBoundingClientRect();
    const r = btn.current.getBoundingClientRect();
    const k = rr.width / root.offsetWidth || 1;
    setOpen({ root, left: Math.max(8, Math.min(root.offsetWidth - 208, (r.left - rr.left) / k)), top: Math.max(8, Math.min((r.bottom - rr.top) / k + 4, root.offsetHeight - 36 * s.options.length - 24)) });
  };
  return (
    <>
      <button ref={btn} type="button" className="px-pill shrink-0" aria-haspopup="menu" aria-expanded={!!open} aria-label={`Sorted by: ${SORT_NAMES[s.by]}`} onClick={toggle}>
        Sort: {SORT_NAMES[s.by]} <I.chevronDown size={14} />
      </button>
      {open &&
        createPortal(
          <div ref={menu} role="menu" aria-label="Sort by" className="px-menu so" style={{ position: 'absolute', right: 'auto', left: open.left, top: open.top, zIndex: 60, transformOrigin: 'top left' }}>
            {s.options.map((x) => (
              <button key={x} type="button" role="menuitemradio" aria-checked={s.by === x} className="px-menu-item" onClick={() => (setOpen(null), s.choose(x), btn.current?.focus())}>
                {SORT_NAMES[x]}
              </button>
            ))}
          </div>,
          open.root,
        )}
    </>
  );
}
