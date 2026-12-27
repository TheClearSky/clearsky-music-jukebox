import { useSyncExternalStore } from 'react';
import { onTabs, tellTabs } from '@/lib/tab';
import { libraryDb as db } from './store';
import type { Track } from './model';
import { folderValuesOfFile, type FolderOption } from './copies';
import { VIBES, vibesOf } from './filters';
import { sortByTitle } from './ui/groups';

/**
 * How the Songs page and each playlist are sorted. A drag makes the order "User picked"; once there is one it is what the
 * list opens with, until another sort is chosen there. A saved playlist's picked order is the playlist itself
 * (collections.reorder); the others keep theirs here, as trackKeys, in the library's `meta` store.
 */
export type SortBy = 'user' | 'list' | 'title' | 'artist' | 'album' | 'new' | 'length';
export type GroupBy = 'none' | 'artist' | 'album' | 'folder' | 'vibe';
export type ListOrder = { by: SortBy; group?: GroupBy; order?: string[]; at: number };
export type ListOrders = Readonly<Record<string, ListOrder>>;
export const SORT_NAMES: Record<SortBy, string> = { user: 'User picked', list: 'List order', title: 'Title', artist: 'Artist', album: 'Album', new: 'Newest files', length: 'Length' };
export const GROUP_NAMES: Record<GroupBy, string> = { none: 'None', artist: 'Artist', album: 'Album', folder: 'Folder', vibe: 'Vibe' };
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

/** `at`: the index in `tracks` of the group's first song. */
export type GroupHead = { key: string; name: string; note?: string; at: number; n: number };
/**
 * The songs in groups, each group in the order the songs came in (so the sort holds inside it). A song is in one group:
 * its first artist, its own file's folder, its first vibe. Songs with no album or vibe come last.
 */
export function groupSongs(tracks: readonly Track[], by: GroupBy, ctx: { folders?: readonly FolderOption[]; vibes?: (t: Track) => readonly string[] } = {}): { tracks: readonly Track[]; heads: readonly GroupHead[] } {
  if (by === 'none') return { tracks, heads: [] };
  const LAST = Number.MAX_SAFE_INTEGER;
  const folderAt = new Map(ctx.folders?.map((o, i) => [o.value, { i, name: o.label }]));
  const of = (t: Track): { key: string; name: string; note?: string; rank: number } => {
    if (by === 'artist') return { key: t.artist.toLowerCase(), name: t.artist, rank: 0 };
    if (by === 'album') return t.album ? { key: `${t.album} ${t.albumArtist ?? ''}`.toLowerCase(), name: t.album, note: t.albumArtist ?? undefined, rank: 0 } : { key: '', name: 'No album', rank: LAST };
    if (by === 'folder') {
      const v = folderValuesOfFile(t.folderId, t.fileKey).at(-1) ?? '';
      const f = folderAt.get(v);
      return f ? { key: v, name: f.name, rank: f.i } : { key: '', name: 'Other places', rank: LAST };
    }
    const mine = (ctx.vibes ?? vibesOf)(t);
    const i = VIBES.findIndex((v) => mine.includes(v.id));
    return i < 0 ? { key: '', name: 'No vibe found', rank: LAST } : { key: VIBES[i].id, name: VIBES[i].label, rank: i };
  };
  const groups = new Map<string, ReturnType<typeof of> & { songs: Track[] }>();
  for (const t of tracks) {
    const g = of(t);
    const had = groups.get(g.key);
    if (had) had.songs.push(t);
    else groups.set(g.key, { ...g, songs: [t] });
  }
  const out: Track[] = [];
  const heads = [...groups.values()].sort((a, b) => a.rank - b.rank || collator.compare(a.name, b.name)).map(({ key, name, note, songs }) => {
    const at = out.length;
    for (const t of songs) out.push(t);
    return { key, name, ...(note ? { note } : {}), at, n: songs.length };
  });
  return { tracks: out, heads };
}

export function parseOrders(raw: unknown): ListOrders {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, ListOrder> = {};
  for (const [id, x] of Object.entries(raw as Record<string, Partial<ListOrder>>))
    if (x && typeof x.by === 'string' && x.by in SORT_NAMES) out[id] = { by: x.by, at: Number(x.at) || 0, ...(x.group && x.group !== 'none' && x.group in GROUP_NAMES ? { group: x.group } : {}), ...(Array.isArray(x.order) ? { order: x.order.filter((k): k is string => typeof k === 'string') } : {}) };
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
  /** `by`: the sort the list shows now (a list never sorted by hand has nothing stored). */
  groupBy: (id: string, group: GroupBy, by: SortBy) => change(id, (was) => ({ ...was, by: was?.by ?? by, group, at: Date.now() })),
  pick: (id: string, order: string[]) => change(id, (was) => ({ ...was, by: 'user', order, at: Date.now() })),
  /** Songs that have another key now keep their places. */
  async rekey(keys: ReadonlyMap<string, string>) {
    for (const [id, o] of Object.entries(state)) if (o.order?.some((k) => keys.has(k))) await change(id, (was) => (was ? { ...was, order: [...new Set(was.order?.map((k) => keys.get(k) ?? k))] } : null));
  },
  /** Undo. */
  put: (id: string, was: ListOrder | undefined) => change(id, () => was ?? null),
};
export const useListOrder = (id: string): ListOrder | undefined => useSyncExternalStore(listOrders.subscribe, () => state[id]);
