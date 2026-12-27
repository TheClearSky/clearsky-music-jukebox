import { useSyncExternalStore } from 'react';
import type { LibraryDb, Playlist } from '@/library/db';
import { keepStorage } from '@/lib/keepStorage';
import { onTabs, tellTabs } from '@/lib/tab';
import { uniqKeys } from '@/library/copies';
import type { InfoMap, SongInfo } from '@/library/missing';
import { isSessionKey } from '@/player/sessionTrack';

/**
 * Liked songs and playlists, keyed by trackKey. Every change is also appended to `events` (for stats / Wrapped).
 * Created over a database getter so tests can use their own fake-indexeddb database.
 */
export type CollectionsState = { ready: boolean; likes: ReadonlySet<string>; playlists: Playlist[] };

/**
 * M11 WP5 (2026-12-13: "a song should appear at max once in a playlist or list"): a playlist holds each song (trackKey)
 * once. A stored playlist that already holds a song twice (made before this rule) shows it once: `state.playlists` is
 * read through `once`, and the stored record is NOT rewritten for it; it changes only when the user edits that list.
 */
export const once = (p: Playlist): Playlist => {
  const items = uniqKeys(p.items);
  return items.length === p.items.length ? p : { ...p, items };
};

export type Describe = (trackKey: string) => SongInfo | undefined;
export function createCollections(getDb: () => Promise<LibraryDb>, now: () => number = Date.now, /** After every stored change (the other tabs read again). */ changed: () => void = () => {}, /** What the library knows of a song: written down with the list, for when the song is gone. */ describe: Describe = () => undefined) {
  const noted = (keys: readonly string[], had: InfoMap = {}, given: InfoMap = {}): InfoMap => {
    const out: InfoMap = { ...had };
    for (const k of keys) {
      const x = describe(k) ?? given[k];
      if (x) out[k] = x;
    }
    return out;
  };
  let state: CollectionsState = { ready: false, likes: new Set(), playlists: [] };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<CollectionsState>) => {
    state = { ...state, ...patch };
    for (const l of listeners) l();
  };
  const sorted = (lists: Playlist[]) => [...lists].sort((a, b) => b.updatedAt - a.updatedAt);
  const event = async (type: string, a?: string, b?: string) => {
    changed();
    return (await getDb()).add('events', { t: now(), type, a, b });
  };

  const api = {
    get: () => state,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    async load() {
      const d = await getDb();
      let was: CollectionsState, likes: string[], playlists: Playlist[];
      // (changed here while it was read: read again, or that change would be missing on screen)
      do {
        was = state;
        [likes, playlists] = await Promise.all([d.getAllKeys('likes'), d.getAll('playlists')]);
      } while (was !== state);
      set({ ready: true, likes: new Set(likes), playlists: sorted(playlists.map(once)) });
    },
    async toggleLike(trackKey: string): Promise<boolean> {
      const d = await getDb();
      const liked = !state.likes.has(trackKey);
      // M13 WP-D (Q6 A): a session song (another device's file) is liked into this listener's own likes, marked.
      const inSession = isSessionKey(trackKey);
      if (liked) keepStorage();
      if (liked) await d.put('likes', { trackKey, at: now(), ...(inSession ? { inSession: true as const } : {}) });
      else await d.delete('likes', trackKey);
      await event(liked ? 'like' : 'unlike', trackKey, inSession ? 'session' : undefined);
      const likes = new Set(state.likes);
      if (liked) likes.add(trackKey);
      else likes.delete(trackKey);
      set({ likes });
      return liked;
    },
    async createPlaylist(name: string, items: readonly string[] = [], info?: InfoMap): Promise<Playlist> {
      const t = now();
      const p: Playlist = { id: crypto.randomUUID(), name: name.trim() || 'New playlist', createdAt: t, updatedAt: t, items: uniqKeys(items), info: noted(items, {}, info) };
      keepStorage();
      await (await getDb()).put('playlists', p);
      await event('playlist-create', p.id, p.name);
      set({ playlists: sorted([...state.playlists, p]) });
      return p;
    },
    /** Adds the songs not in it yet (each once); returns the ones added (already there = left where they are). */
    async addToPlaylist(id: string, trackKeys: readonly string[], info?: InfoMap): Promise<string[]> {
      const p = state.playlists.find((x) => x.id === id);
      const have = new Set(p?.items ?? []);
      const add = uniqKeys(trackKeys).filter((k) => !have.has(k));
      if (!add.length) return [];
      await update(id, (rec) => {
        const stored = new Set(rec.items);
        return { ...rec, items: [...rec.items, ...add.filter((k) => !stored.has(k))], info: noted(add, rec.info, info) };
      });
      for (const k of add) await event('playlist-add', id, k);
      return add;
    },
    /** `index` counts the list as shown (each song once); the song leaves the playlist (every stored copy of it). */
    async removeFromPlaylist(id: string, index: number) {
      const removed = state.playlists.find((p) => p.id === id)?.items[index];
      if (removed === undefined) return;
      await update(id, (p) => ({ ...p, items: p.items.filter((k) => k !== removed) }));
      await event('playlist-remove', id, removed);
    },
    /** Takes a song out by its key; returns the list before, for `setItems` (Undo). */
    async removeKey(id: string, trackKey: string): Promise<string[] | null> {
      const before = state.playlists.find((p) => p.id === id)?.items;
      if (!before?.includes(trackKey)) return null;
      await update(id, (p) => ({ ...p, items: p.items.filter((k) => k !== trackKey) }));
      await event('playlist-remove', id, trackKey);
      return before;
    },
    /** Undo of `removeKey`: the song goes back to its place (songs added meanwhile stay). */
    async putBack(id: string, trackKey: string, before: readonly string[]) {
      await update(id, (p) => {
        if (p.items.includes(trackKey)) return p;
        const after = before.slice(before.indexOf(trackKey) + 1).find((k) => p.items.includes(k));
        const at = after ? p.items.indexOf(after) : p.items.length;
        return { ...p, items: [...p.items.slice(0, at), trackKey, ...p.items.slice(at)] };
      });
      await event('playlist-add', id, trackKey);
    },
    /** Takes several songs out at once; returns the list before, for `putAllBack` (Undo). */
    async removeKeys(id: string, trackKeys: readonly string[]): Promise<string[] | null> {
      const before = state.playlists.find((p) => p.id === id)?.items;
      const out = new Set(trackKeys);
      if (!before?.some((k) => out.has(k))) return null;
      await update(id, (p) => ({ ...p, items: p.items.filter((k) => !out.has(k)) }));
      for (const k of before) if (out.has(k)) await event('playlist-remove', id, k);
      return before;
    },
    /** Undo of `removeKeys`: the list as it was, and what was added meanwhile behind it. */
    async putAllBack(id: string, before: readonly string[]) {
      const was = new Set(before);
      await update(id, (p) => ({ ...p, items: [...before, ...p.items.filter((k) => !was.has(k))] }));
      changed();
    },
    /** A song came in under another key than the lists know (its own tags say it a little differently). */
    async rekey(keys: ReadonlyMap<string, string>) {
      const to = new Map([...keys].filter(([a, b]) => a !== b));
      if (!to.size) return;
      for (const p of [...state.playlists]) if (p.items.some((k) => to.has(k))) await update(p.id, (x) => ({ ...x, items: uniqKeys(x.items.map((k) => to.get(k) ?? k)), info: noted([...to.values()], x.info) }), true);
      changed();
    },
    /** Once the library is there: write down what it knows of the songs of lists made before this was kept. */
    async learn() {
      for (const p of [...state.playlists]) if (p.items.some((k) => !p.info?.[k] && describe(k))) await update(p.id, (x) => ({ ...x, info: noted(x.items, x.info) }), true);
    },
    /** The songs in another order (dragged, or an Undo). Songs that came or went meanwhile: as they are now. */
    async reorder(id: string, keys: readonly string[]) {
      await update(id, (p) => {
        const mine = new Set(p.items);
        const order = uniqKeys(keys).filter((k) => mine.has(k));
        const told = new Set(order);
        return { ...p, items: [...order, ...uniqKeys(p.items).filter((k) => !told.has(k))] };
      });
      changed();
    },
    /** Undo of `deletePlaylist`. */
    async restorePlaylist(p: Playlist) {
      await (await getDb()).put('playlists', p);
      await event('playlist-create', p.id, p.name);
      if (!state.playlists.some((x) => x.id === p.id)) set({ playlists: sorted([...state.playlists, p]) });
    },
    async renamePlaylist(id: string, name: string) {
      await update(id, (p) => ({ ...p, name: name.trim() || p.name }));
      await event('playlist-rename', id, name);
    },
    /** Deleting a playlist is the user's own explicit action; the event log keeps a record of it. */
    async deletePlaylist(id: string) {
      await (await getDb()).delete('playlists', id);
      await event('playlist-delete', id);
      set({ playlists: state.playlists.filter((p) => p.id !== id) });
    },
  };

  /** `quiet`: not a change of the user's (the list keeps its place). */
  async function update(id: string, fn: (p: Playlist) => Playlist, quiet = false) {
    const d = await getDb();
    const p = await d.get('playlists', id);
    if (!p) return;
    const next = { ...fn(p), ...(quiet ? {} : { updatedAt: now() }) };
    await d.put('playlists', next);
    set({ playlists: sorted(state.playlists.map((x) => (x.id === id ? once(next) : x))) });
  }
  return api;
}

export type Collections = ReturnType<typeof createCollections>;

let shared: Collections | null = null;
let describeSong: Describe = () => undefined;
/** (set at boot: this module stays free of the library store) */
export const describeSongsWith = (f: Describe) => void (describeSong = f);
/** The app's collections, on the shared library database. */
export function collections(): Collections {
  if (!shared) {
    // Lazy import keeps this module testable without the library store.
    shared = createCollections(() => import('@/library/store').then((m) => m.libraryDb()), Date.now, () => tellTabs('lists'), (k) => describeSong(k));
    onTabs('lists', () => void shared!.load());
  }
  return shared;
}
export function useCollections(): CollectionsState {
  const c = collections();
  return useSyncExternalStore(c.subscribe, c.get);
}
