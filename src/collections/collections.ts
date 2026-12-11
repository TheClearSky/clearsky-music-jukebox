import { useSyncExternalStore } from 'react';
import type { LibraryDb, Playlist } from '@/library/db';

/**
 * Liked songs and playlists, keyed by trackKey. Every change is also appended to `events` (for stats / Wrapped).
 * Created over a database getter so tests can use their own fake-indexeddb database.
 */
export type CollectionsState = { ready: boolean; likes: ReadonlySet<string>; playlists: Playlist[] };

export function createCollections(getDb: () => Promise<LibraryDb>, now: () => number = Date.now) {
  let state: CollectionsState = { ready: false, likes: new Set(), playlists: [] };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<CollectionsState>) => {
    state = { ...state, ...patch };
    for (const l of listeners) l();
  };
  const sorted = (lists: Playlist[]) => [...lists].sort((a, b) => b.updatedAt - a.updatedAt);
  const event = async (type: string, a?: string, b?: string) => (await getDb()).add('events', { t: now(), type, a, b });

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
      const [likes, playlists] = await Promise.all([d.getAllKeys('likes'), d.getAll('playlists')]);
      set({ ready: true, likes: new Set(likes), playlists: sorted(playlists) });
    },
    async toggleLike(trackKey: string): Promise<boolean> {
      const d = await getDb();
      const liked = !state.likes.has(trackKey);
      if (liked) await d.put('likes', { trackKey, at: now() });
      else await d.delete('likes', trackKey);
      await event(liked ? 'like' : 'unlike', trackKey);
      const likes = new Set(state.likes);
      if (liked) likes.add(trackKey);
      else likes.delete(trackKey);
      set({ likes });
      return liked;
    },
    async createPlaylist(name: string, items: string[] = []): Promise<Playlist> {
      const t = now();
      const p: Playlist = { id: crypto.randomUUID(), name: name.trim() || 'New playlist', createdAt: t, updatedAt: t, items: [...items] };
      await (await getDb()).put('playlists', p);
      await event('playlist-create', p.id, p.name);
      set({ playlists: sorted([...state.playlists, p]) });
      return p;
    },
    async addToPlaylist(id: string, trackKeys: string[]) {
      await update(id, (p) => ({ ...p, items: [...p.items, ...trackKeys] }));
      for (const k of trackKeys) await event('playlist-add', id, k);
    },
    async removeFromPlaylist(id: string, index: number) {
      const removed = state.playlists.find((p) => p.id === id)?.items[index];
      await update(id, (p) => ({ ...p, items: p.items.filter((_, i) => i !== index) }));
      await event('playlist-remove', id, removed);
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

  async function update(id: string, fn: (p: Playlist) => Playlist) {
    const d = await getDb();
    const p = await d.get('playlists', id);
    if (!p) return;
    const next = { ...fn(p), updatedAt: now() };
    await d.put('playlists', next);
    set({ playlists: sorted(state.playlists.map((x) => (x.id === id ? next : x))) });
  }
  return api;
}

export type Collections = ReturnType<typeof createCollections>;

let shared: Collections | null = null;
/** The app's collections, on the shared library database. */
export function collections(): Collections {
  if (!shared) {
    // Lazy import keeps this module testable without the library store.
    shared = createCollections(() => import('@/library/store').then((m) => m.libraryDb()));
  }
  return shared;
}
export function useCollections(): CollectionsState {
  const c = collections();
  return useSyncExternalStore(c.subscribe, c.get);
}
