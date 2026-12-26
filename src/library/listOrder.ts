import { useSyncExternalStore } from 'react';
import { onTabs, tellTabs } from '@/lib/tab';
import { libraryDb as db } from './store';
import type { Track } from './model';
import { sortByTitle } from './ui/groups';

/**
 * How the Songs page and each playlist are sorted. A drag makes the order "User picked"; once there is one it is what the
 * list opens with, until another sort is chosen there. A saved playlist's picked order is the playlist itself
 * (collections.reorder); the others keep theirs here, as trackKeys, in the library's `meta` store.
 */
export type SortBy = 'user' | 'list' | 'title' | 'artist' | 'album' | 'new' | 'length';
export type ListOrder = { by: SortBy; order?: string[]; at: number };
export type ListOrders = Readonly<Record<string, ListOrder>>;
export const SORT_NAMES: Record<SortBy, string> = { user: 'User picked', list: 'List order', title: 'Title', artist: 'Artist', album: 'Album', new: 'Newest files', length: 'Length' };
const KEY = 'listOrders';
const KEEP = 80;

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
/** Songs a picked order does not know (added since) come after it, in the order given. */
export function sortSongs(tracks: readonly Track[], by: SortBy, order: readonly string[] = []): readonly Track[] {
  if (by === 'list') return tracks;
  if (by === 'user') {
    if (!order.length) return tracks;
    const at = new Map(order.map((k, i) => [k, i]));
    return tracks.map((t, i) => ({ t, k: at.get(t.trackKey) ?? order.length + i })).sort((a, b) => a.k - b.k).map((x) => x.t);
  }
  const az = sortByTitle(tracks);
  if (by === 'title') return az;
  // (sorting keeps equal ones in place: within an artist, a day or a length they stay A to Z)
  const cmp: Record<'artist' | 'album' | 'new' | 'length', (a: Track, b: Track) => number> = {
    artist: (a, b) => collator.compare(a.artist, b.artist),
    album: (a, b) => (a.album ? 0 : 1) - (b.album ? 0 : 1) || collator.compare(a.album ?? '', b.album ?? '') || (a.discNo ?? 0) - (b.discNo ?? 0) || (a.trackNo ?? 0) - (b.trackNo ?? 0),
    new: (a, b) => b.lastModified - a.lastModified,
    length: (a, b) => a.durationMs - b.durationMs,
  };
  return az.sort(cmp[by]);
}

export function parseOrders(raw: unknown): ListOrders {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, ListOrder> = {};
  for (const [id, x] of Object.entries(raw as Record<string, Partial<ListOrder>>))
    if (x && typeof x.by === 'string' && x.by in SORT_NAMES) out[id] = { by: x.by, at: Number(x.at) || 0, ...(Array.isArray(x.order) ? { order: x.order.filter((k): k is string => typeof k === 'string') } : {}) };
  return out;
}

let state: ListOrders = {};
const listeners = new Set<() => void>();
const set = (s: ListOrders) => ((state = s), listeners.forEach((l) => l()));
async function read() {
  set(parseOrders(await (await db()).get('meta', KEY)));
}
async function change(id: string, make: (was: ListOrder | undefined) => ListOrder | null) {
  const apply = (s: ListOrders): ListOrders => {
    const { [id]: was, ...rest } = s;
    const next = make(was);
    const all = Object.entries(next ? { ...rest, [id]: next } : rest).sort((a, b) => b[1].at - a[1].at);
    return Object.fromEntries(all.slice(0, KEEP));
  };
  set(apply(state));
  const tx = (await db()).transaction('meta', 'readwrite');
  await tx.store.put(apply(parseOrders(await tx.store.get(KEY))), KEY); // (another tab may have changed another list)
  await tx.done;
  tellTabs('listOrders');
}
let linked = false;
export const listOrders = {
  get: () => state,
  subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  async load() {
    if (!linked) ((linked = true), onTabs('listOrders', () => void read()));
    await read().catch(() => {}); // (no storage: every list opens in its own order)
  },
  sortBy: (id: string, by: SortBy) => change(id, (was) => ({ ...was, by, at: Date.now() })),
  pick: (id: string, order: string[]) => change(id, () => ({ by: 'user', order, at: Date.now() })),
  /** Undo. */
  put: (id: string, was: ListOrder | undefined) => change(id, () => was ?? null),
};
export const useListOrder = (id: string): ListOrder | undefined => useSyncExternalStore(listOrders.subscribe, () => state[id]);
