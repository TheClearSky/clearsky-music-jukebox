import { pop, useBoth } from '@/ui/motion';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBack } from '@/lib/back';
import { collections } from '@/collections/collections';
import { GROUP_NAMES, listOrders, SORT_NAMES, sortSongs, useListOrder, type GroupBy, type SortBy } from '@/library/listOrder';
import type { Track } from '@/library/model';
import type { ListDrag } from '@/library/ui/listDrag';
import { askFirst } from '@/together/ui/AskDialog';
import { moved } from './dragRows';
import { I, toast } from './kit';
import './quick.css';

const SORTS: readonly SortBy[] = ['title', 'artist', 'album', 'new', 'length'];
const GROUPS: readonly GroupBy[] = ['none', 'artist', 'album', 'folder', 'vibe'];
export type Sorted = { by: SortBy; group: GroupBy; groupBy: (g: GroupBy) => void; tracks: readonly Track[]; options: readonly SortBy[]; choose: (by: SortBy) => void; dragOf: (shown: readonly Track[], narrowed: boolean, grouped: boolean) => ListDrag };

/** A new order of the shown songs, with the ones that are not shown behind the same neighbour as before. */
export function weave(all: readonly string[], shown: readonly string[]): string[] {
  const here = new Set(shown);
  const behind = new Map<string | null, string[]>();
  let last: string | null = null;
  for (const k of all) here.has(k) ? (last = k) : behind.set(last, [...(behind.get(last) ?? []), k]);
  return [...(behind.get(null) ?? []), ...shown.flatMap((k) => [k, ...(behind.get(k) ?? [])])];
}

/** The songs of a page in the order chosen for it. `own`: the order it has by itself; `saved`: a saved playlist's id (its
 *  picked order is the playlist itself). */
export function useSorted(id: string, tracks: readonly Track[], own: 'title' | 'list', saved?: string, /** With the songs that are hidden: they keep their places. */ every: readonly Track[] = tracks): Sorted {
  const o = useListOrder(id);
  const picked = !!saved || !!o?.order;
  const by: SortBy = o && (o.by !== 'user' || picked) ? o.by : picked ? 'user' : own;
  const sorted = useMemo(() => (saved && by === 'user' ? tracks : by === own ? tracks : sortSongs(tracks, by, o?.order)), [tracks, by, own, saved, o?.order]);
  const options: SortBy[] = [...(picked ? (['user'] as const) : []), ...(own === 'list' && !saved ? (['list'] as const) : []), ...SORTS];
  const dragOf = (shown: readonly Track[], narrowed: boolean, grouped: boolean): ListDrag => ({
    no: narrowed ? () => toast('Clear the search and filters to move songs') : grouped ? () => toast('Set Group to None to move songs') : undefined,
    onMove(from, to) {
      const inOrder = every.length === tracks.length || by === own || (saved && by === 'user') ? every : sortSongs(every, by, o?.order);
      const keys = weave(inOrder.map((t) => t.trackKey), moved(shown.map((t) => t.trackKey), from, to));
      const before = every.map((t) => t.trackKey);
      const keep = () => {
        if (saved) void collections().reorder(saved, keys);
        if (saved) by !== 'user' && void listOrders.sortBy(id, 'user');
        else void listOrders.pick(id, keys);
        if (by === 'user') return;
        toast('Your own order now (sort: User picked)', { label: 'Undo', run: () => (saved && void collections().reorder(saved, before), void listOrders.put(id, o)) });
      };
      if (by === 'user' || !picked) return keep();
      // (2026-12-27: "when i drag something and im not on user picked already, it overrides by user picked, show me a modal")
      askFirst({
        title: 'Replace your own order?',
        text: <p>You see these songs by {SORT_NAMES[by]}. Moving one here saves this order as User picked, and the order you made before is lost.</p>,
        actions: [
          { label: 'Keep my order', main: true, run: () => {} },
          { label: 'Replace it with this one', run: keep },
        ],
      });
    },
  });
  return { by, group: o?.group ?? 'none', groupBy: (g) => void listOrders.groupBy(id, g, by), tracks: sorted, options, choose: (x) => void listOrders.sortBy(id, x), dragOf };
}

/** Two keys: what orders the songs, and what they are grouped by. */
export function SortKey({ s }: { s: Sorted }) {
  return (
    <>
      <PickKey word="Sort" label="Sorted by" menuLabel="Sort by" at={s.by} options={s.options} names={SORT_NAMES} choose={s.choose} />
      <PickKey word="Group" label="Grouped by" menuLabel="Group by" at={s.group} options={GROUPS} names={GROUP_NAMES} choose={s.groupBy} />
    </>
  );
}

function PickKey<K extends string>({ word, label, menuLabel, at, options, names, choose }: { word: string; label: string; menuLabel: string; at: K; options: readonly K[]; names: Record<K, string>; choose: (k: K) => void }) {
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
  const menuRef = useBoth(menu, pop);
  const toggle = () => {
    const root = btn.current?.closest<HTMLElement>('.px-root');
    if (open || !root || !btn.current) return setOpen(null);
    const rr = root.getBoundingClientRect();
    const r = btn.current.getBoundingClientRect();
    const k = rr.width / root.offsetWidth || 1;
    setOpen({ root, left: Math.max(8, Math.min(root.offsetWidth - 208, (r.left - rr.left) / k)), top: Math.max(8, Math.min((r.bottom - rr.top) / k + 4, root.offsetHeight - 36 * options.length - 24)) });
  };
  return (
    <>
      <button ref={btn} type="button" className="px-pill shrink-0" aria-haspopup="menu" aria-expanded={!!open} aria-label={`${label}: ${names[at]}`} onClick={toggle}>
        {word}: {names[at]} <I.chevronDown size={14} />
      </button>
      {open &&
        createPortal(
          <div ref={menuRef} role="menu" aria-label={menuLabel} className="px-menu so" style={{ position: 'absolute', right: 'auto', left: open.left, top: open.top, zIndex: 60, transformOrigin: 'top left' }}>
            {options.map((x) => (
              <button key={x} type="button" role="menuitemradio" aria-checked={at === x} className="px-menu-item" onClick={() => (setOpen(null), choose(x), btn.current?.focus())}>
                {names[x]}
              </button>
            ))}
          </div>,
          open.root,
        )}
    </>
  );
}
