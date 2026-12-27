import { useSyncExternalStore } from 'react';
import { onTabs, tellTabs } from '@/lib/tab';
import type { SongInfo } from '@/library/missing';

/**
 * The queues that were (2026-12-27: "when i leave a remote session, i lose my queue, can there be a queue history in
 * playlist section"): the last ones, newest first. A queue comes in when another one takes its place, when it is
 * cleared, and, for the remote mix, while the session runs (so also after a crash). The songs are kept by what is known
 * of them, so the ones only the other devices had are listed too.
 * One small record in the library database's `meta` store; every change is made on what is stored, so tabs share it.
 */
export const HISTORY_MAX = 20;
export const HISTORY_SONGS = 2000;
const KEY = 'queueHistory';

export type OldSong = SongInfo & { k: string };
export type OldQueue = { id: string; name: string; kind: 'local' | 'remote'; /** When it was last heard (epoch ms). */ at: number; /** The song it was at. */ i: number; songs: OldSong[] };

const setOf = (q: Pick<OldQueue, 'songs'>) => new Set(q.songs.map((s) => s.k));
/** The same songs, in any order. */
export function sameSongs(a: Pick<OldQueue, 'songs'>, b: Pick<OldQueue, 'songs'>): boolean {
  const [x, y] = [setOf(a), setOf(b)];
  return x.size === y.size && [...x].every((k) => y.has(k));
}
/** Newest first. The same queue again (its id, or its songs) takes the old one's place and keeps its name. */
export function pushQueue(list: readonly OldQueue[], q: OldQueue, max = HISTORY_MAX): OldQueue[] {
  if (!q.songs.length) return [...list];
  const over = Math.max(0, Math.min(q.i, q.songs.length - HISTORY_SONGS));
  const cut = q.songs.length > HISTORY_SONGS ? { ...q, songs: q.songs.slice(over, over + HISTORY_SONGS), i: q.i - over } : q;
  const same = list.find((x) => x.id === q.id) ?? list.find((x) => sameSongs(x, cut));
  const mine = same ? { ...cut, id: same.id, ...(same.id === q.id ? {} : { name: same.name, kind: same.kind }) } : cut;
  return [mine, ...list.filter((x) => x.id !== mine.id && !(x.kind === mine.kind && sameSongs(x, mine)))].slice(0, max);
}
export function dropSongs(list: readonly OldQueue[], id: string, keys: readonly string[]): OldQueue[] {
  const out = new Set(keys);
  return list.flatMap((q) => {
    if (q.id !== id) return [q];
    const songs = q.songs.filter((s) => !out.has(s.k));
    return songs.length ? [{ ...q, songs, i: Math.min(songs.length - 1, q.songs.slice(0, Math.max(0, q.i)).filter((s) => !out.has(s.k)).length) }] : [];
  });
}
export function parseHistory(raw: unknown): OldQueue[] {
  const list = raw && typeof raw === 'object' ? (raw as { list?: unknown }).list : null;
  if (!Array.isArray(list)) return [];
  return list.flatMap((x: Partial<OldQueue> | null) => {
    if (!x || typeof x.id !== 'string' || typeof x.name !== 'string' || !Array.isArray(x.songs)) return [];
    const songs = x.songs.filter((s) => s && typeof s.k === 'string' && typeof s.t === 'string' && typeof s.a === 'string');
    return songs.length ? [{ id: x.id, name: x.name, kind: x.kind === 'remote' ? ('remote' as const) : ('local' as const), at: Number(x.at) || 0, i: Math.max(0, Math.min(songs.length - 1, Number(x.i) || 0)), songs }] : [];
  });
}

export type HistoryDeps = { /** Change what is stored in one step. */ update: (change: (stored: unknown) => unknown) => Promise<void>; read: () => Promise<unknown>; changed?: () => void };
export function createQueueHistory(d: HistoryDeps) {
  let state: { ready: boolean; list: OldQueue[] } = { ready: false, list: [] };
  const listeners = new Set<() => void>();
  let saving: Promise<void> = Promise.resolve();
  const show = (list: OldQueue[], ready = true) => {
    state = { ready, list };
    for (const l of listeners) l();
  };
  const change = (f: (list: OldQueue[]) => OldQueue[]) => {
    show(f(state.list), state.ready);
    saving = saving.then(() => d.update((raw) => ({ v: 1, list: f(parseHistory(raw)) }))).then(() => d.changed?.()).catch(() => {});
    return saving;
  };
  const load = async () => {
    await saving;
    show(parseHistory(await d.read().catch(() => null)));
  };
  return {
    get: () => state,
    subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
    load,
    push: (q: OldQueue) => change((l) => pushQueue(l, q)),
    remove: (id: string) => change((l) => l.filter((q) => q.id !== id)),
    clear: () => change(() => []),
    removeSongs: (id: string, keys: readonly string[]) => change((l) => dropSongs(l, id, keys)),
    /** Undo of the three above. */
    restore: (was: readonly OldQueue[]) => change((l) => [...was, ...l.filter((q) => !was.some((w) => w.id === q.id))].sort((a, b) => b.at - a.at).slice(0, HISTORY_MAX)),
    rekey: (keys: ReadonlyMap<string, string>) => change((l) => l.map((q) => (q.songs.some((s) => keys.has(s.k)) ? { ...q, songs: q.songs.map((s) => ({ ...s, k: keys.get(s.k) ?? s.k })) } : q))),
    flush: () => saving,
  };
}
export type QueueHistory = ReturnType<typeof createQueueHistory>;

let shared: QueueHistory | null = null;
export function queueHistory(): QueueHistory {
  if (!shared) {
    const db = () => import('@/library/store').then((m) => m.libraryDb());
    shared = createQueueHistory({
      read: async () => (await db()).get('meta', KEY),
      update: async (change) => {
        const tx = (await db()).transaction('meta', 'readwrite');
        await tx.store.put(change(await tx.store.get(KEY)), KEY);
        await tx.done;
      },
      changed: () => tellTabs('queues'),
    });
    onTabs('queues', () => void shared!.load());
  }
  return shared;
}
export function useQueueHistory() {
  const h = queueHistory();
  return useSyncExternalStore(h.subscribe, h.get);
}
