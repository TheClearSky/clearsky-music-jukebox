import { useSyncExternalStore } from 'react';
import type { ListOrigin } from '@/player/queue';

/**
 * M5 temporary playlists (2026-12-12: "make a playlists tab and when such a scenario happens add a temporary
 * playlist which gets auto deleted when user clicks away to something else or it ends ... allow saving a temporary
 * playlist. Have a history of temporary playlists that keeps last 20 temp playlists").
 *
 * A temporary playlist is the list a play action started from a generated list ("More like this" today; search
 * results, describe results and chat lists can create one the same way). It is the CURRENT temporary playlist while
 * the player plays it, and it is identified the way the player names Lists: by the queue's `label` + `origin` (the
 * radio uses the same rule, radio.ts). It ends when the player plays a different List, or the List finishes; then it
 * moves to RECENT (newest first, at most 20). Changing tabs never ends it. Save turns one into a normal playlist
 * (collections store).
 *
 * Songs are kept as trackKeys (like saved playlists), so they survive rescans and moves.
 * Persisted as ONE small record in the library database's `meta` store (key `tempPlaylists`): no new store, no
 * database version change.
 *
 * Pure state functions first (unit-tested), then a store with subscribe over injected read/write, then the app's
 * shared instance.
 */

export const RECENT_MAX = 20;
/** A new temporary playlist waits this long for the player to start its List before it is given up. */
export const PENDING_MS = 15_000;
export const TEMP_META_KEY = 'tempPlaylists';

/** Where a temporary playlist came from (the kicker on its card). Only 'similar' and 'radio' are created today. */
export type TempKind = 'similar' | 'radio' | 'describe' | 'search' | 'chat' | 'other';

export type TempPlaylist = {
  id: string;
  /** Shown name: "More like ‹song›". */
  name: string;
  /** The queue label it plays under (often the same as `name`; the radio's is "Radio · ‹song›"). */
  label: string;
  /** The queue origin it plays under. */
  origin: ListOrigin;
  kind: TempKind;
  /** trackKey of the song it was made from, when there is one. */
  seedKey?: string;
  /** trackKeys, in list order. A radio's list grows as songs join. */
  items: string[];
  createdAt: number;
  /** false from creation until the player first plays its List (see `pendingSince`). */
  bound: boolean;
  pendingSince?: number;
  endedAt?: number;
  /** 'switch': the player moved to another List; 'finished': the List played to its end. */
  endedBy?: 'switch' | 'finished';
  /** Set once saved: the normal playlist it became. */
  savedAs?: { id: string; name: string };
};

export type TempState = { ready: boolean; current: TempPlaylist | null; recent: TempPlaylist[] };
export type NewTemp = { name: string; label?: string; origin?: ListOrigin; kind: TempKind; seedKey?: string; items: readonly string[] };

/** What the player is playing, as reconcile needs it. `keys` is lazy (trackIds -> trackKeys costs a lookup). */
export type PlayingList = { active: boolean; label: string; origin: ListOrigin; ended: boolean; keys: () => readonly string[] };

export const emptyTempState = (): TempState => ({ ready: false, current: null, recent: [] });

const sameItems = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
/** Same list: same queue name, origin and songs in the same order. */
export const sameContent = (a: Pick<TempPlaylist, 'label' | 'origin' | 'items'>, b: Pick<TempPlaylist, 'label' | 'origin' | 'items'>) =>
  a.label === b.label && a.origin === b.origin && sameItems(a.items, b.items);

/** Newest first, no duplicate ids, at most `max`. */
export function pushRecent(recent: readonly TempPlaylist[], p: TempPlaylist, max = RECENT_MAX): TempPlaylist[] {
  return [p, ...recent.filter((x) => x.id !== p.id)].slice(0, max);
}

/** Songs that joined the playing List (radio top-ups) are appended; nothing is ever removed or reordered. */
export function grow(items: string[], keys: readonly string[]): string[] {
  const have = new Set(items);
  const add: string[] = [];
  for (const k of keys) if (!have.has(k)) (have.add(k), add.push(k));
  return add.length ? [...items, ...add] : items;
}

/**
 * The current temporary playlist ends: it moves to the front of Recent. Exceptions: one already saved (it lives on as
 * the saved playlist) and an empty one are simply dropped.
 */
export function endCurrent(s: TempState, now: number, by: 'switch' | 'finished' = 'switch'): TempState {
  const c = s.current;
  if (!c) return s;
  if (c.savedAs || !c.items.length) return { ...s, current: null };
  const ended: TempPlaylist = { ...c, bound: true, pendingSince: undefined, endedAt: now, endedBy: by };
  return { ...s, current: null, recent: pushRecent(s.recent, ended) };
}

/**
 * Start a temporary playlist (it becomes current; the previous current ends). The same list again is not duplicated:
 * an identical current stays as it is, and an identical recent one is brought back. Returns the id to open.
 */
export function startTemp(s: TempState, p: TempPlaylist, now: number): { state: TempState; id: string } {
  if (s.current && sameContent(s.current, p) && !s.current.savedAs) return { state: s, id: s.current.id };
  const again = s.recent.find((r) => sameContent(r, p) && !r.savedAs);
  const next: TempPlaylist = again ? { ...again, name: p.name, bound: false, pendingSince: now, endedAt: undefined, endedBy: undefined } : { ...p, bound: false, pendingSince: now };
  const base = endCurrent(s, now);
  return { state: { ...base, current: next, recent: base.recent.filter((r) => r.id !== next.id) }, id: next.id };
}

/** Make a recent one current again (the user plays it from its page). Unknown id or already current: unchanged. */
export function reopenTemp(s: TempState, id: string, now: number): TempState {
  if (s.current?.id === id) return s;
  const r = s.recent.find((x) => x.id === id);
  if (!r || r.savedAs) return s;
  const base = endCurrent(s, now);
  return { ...base, current: { ...r, bound: false, pendingSince: now, endedAt: undefined, endedBy: undefined }, recent: base.recent.filter((x) => x.id !== id) };
}

/**
 * Follow the player. Nothing loaded (boot, a cleared queue) says nothing. A new playlist binds when the player shows
 * its List and is given up after PENDING_MS without it. A bound one ends when the List changes or finishes, and
 * otherwise picks up songs that joined. "Play again" on a List that just finished brings its playlist back.
 */
export function reconcile(s: TempState, q: PlayingList, now: number): TempState {
  if (!q.active) return s;
  const c = s.current;
  if (!c) {
    const last = s.recent[0];
    if (last && last.endedBy === 'finished' && !q.ended && q.label === last.label && q.origin === last.origin) {
      return { ...s, current: { ...last, bound: true, endedAt: undefined, endedBy: undefined, items: grow(last.items, q.keys()) }, recent: s.recent.slice(1) };
    }
    return s;
  }
  const match = q.label === c.label && q.origin === c.origin;
  if (!c.bound) {
    if (match && !q.ended) return { ...s, current: { ...c, bound: true, pendingSince: undefined, items: grow(c.items, q.keys()) } };
    return now - (c.pendingSince ?? c.createdAt) > PENDING_MS ? endCurrent(s, now) : s;
  }
  if (!match) return endCurrent(s, now, 'switch');
  if (q.ended) return endCurrent(s, now, 'finished');
  const items = grow(c.items, q.keys());
  return items === c.items ? s : { ...s, current: { ...c, items } };
}

export function removeRecent(s: TempState, id: string): TempState {
  return s.recent.some((r) => r.id === id) ? { ...s, recent: s.recent.filter((r) => r.id !== id) } : s;
}

/** After saving: the current one stays current (marked saved, so the queue link still finds it); a recent one leaves
 * Recent (it is a normal playlist now). */
export function markSaved(s: TempState, id: string, saved: { id: string; name: string }): TempState {
  if (s.current?.id === id) return { ...s, current: { ...s.current, savedAs: saved } };
  return removeRecent(s, id);
}

export function findTemp(s: TempState, id: string): TempPlaylist | null {
  return s.current?.id === id ? s.current : (s.recent.find((r) => r.id === id) ?? null);
}

/** The temporary playlist the player is playing now, if any (bound and current). */
export function playingTemp(s: TempState, q: { active: boolean; label: string; origin: ListOrigin }): TempPlaylist | null {
  const c = s.current;
  return c && c.bound && q.active && c.label === q.label && c.origin === q.origin ? c : null;
}

/* ---------------- persistence ---------------- */

export type PersistedTemps = { v: 1; current: TempPlaylist | null; recent: TempPlaylist[] };
const ORIGINS: readonly ListOrigin[] = ['all', 'filters', 'playlist', 'search', 'artist', 'radio', 'other'];
const KINDS: readonly TempKind[] = ['similar', 'radio', 'describe', 'search', 'chat', 'other'];

function parseOne(raw: unknown): TempPlaylist | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id || typeof r.name !== 'string' || !Array.isArray(r.items)) return null;
  const items = [...new Set(r.items.filter((x): x is string => typeof x === 'string'))];
  const saved = r.savedAs as { id?: unknown; name?: unknown } | undefined;
  return {
    id: r.id,
    name: r.name,
    label: typeof r.label === 'string' && r.label ? r.label : r.name,
    origin: ORIGINS.includes(r.origin as ListOrigin) ? (r.origin as ListOrigin) : 'other',
    kind: KINDS.includes(r.kind as TempKind) ? (r.kind as TempKind) : 'other',
    seedKey: typeof r.seedKey === 'string' ? r.seedKey : undefined,
    items,
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0,
    // A list that was still waiting to start when the page closed counts as started (the queue restores with it).
    bound: true,
    endedAt: typeof r.endedAt === 'number' ? r.endedAt : undefined,
    endedBy: r.endedBy === 'finished' || r.endedBy === 'switch' ? r.endedBy : undefined,
    savedAs: saved && typeof saved.id === 'string' && typeof saved.name === 'string' ? { id: saved.id, name: saved.name } : undefined,
  };
}

/** Anything stored (or nothing, or junk) -> a valid state. */
export function parsePersisted(raw: unknown): Pick<TempState, 'current' | 'recent'> {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const current = parseOne(r.current);
  const seen = new Set(current ? [current.id] : []);
  const recent: TempPlaylist[] = [];
  for (const x of Array.isArray(r.recent) ? r.recent : []) {
    const p = parseOne(x);
    if (p && !seen.has(p.id) && !p.savedAs) (seen.add(p.id), recent.push(p));
  }
  return { current, recent: recent.slice(0, RECENT_MAX) };
}

export const toPersisted = (s: TempState): PersistedTemps => ({ v: 1, current: s.current, recent: s.recent });

/* ---------------- store ---------------- */

export type TempDeps = {
  read: () => Promise<unknown>;
  write: (v: PersistedTemps) => Promise<void>;
  createPlaylist: (name: string, items: string[]) => Promise<{ id: string; name: string }>;
  now?: () => number;
  uid?: () => string;
};

export function createTempPlaylists(deps: TempDeps) {
  const now = deps.now ?? Date.now;
  const uid = deps.uid ?? (() => crypto.randomUUID());
  let state: TempState = emptyTempState();
  const listeners = new Set<() => void>();
  let saving: Promise<void> = Promise.resolve();
  /** Picker boards: shown lists that are never written (and never replaced by the stored ones). */
  let demo = false;
  const set = (next: TempState, persist = true) => {
    if (next === state) return;
    state = next;
    if (persist && state.ready && !demo) {
      const snap = toPersisted(state);
      saving = saving.then(() => deps.write(snap)).catch(() => {});
    }
    for (const l of listeners) l();
  };

  return {
    get: () => state,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    /** Read the stored lists. A playlist started before this finished is kept (it becomes current over the stored one). */
    async load() {
      if (demo) return;
      let stored: Pick<TempState, 'current' | 'recent'> = { current: null, recent: [] };
      try {
        stored = parsePersisted(await deps.read());
      } catch {
        /* unreadable: start empty */
      }
      const early = state.current;
      let next: TempState = { ready: true, ...stored };
      if (early) next = startTemp(next, early, now()).state;
      for (const r of [...state.recent].reverse()) next = { ...next, recent: pushRecent(next.recent, r) };
      set(next);
    },
    /** A play action on a generated list: make (or bring back) its temporary playlist. Returns the id to open. */
    start(input: NewTemp): string {
      const t = now();
      const p: TempPlaylist = {
        id: uid(),
        name: input.name.trim() || 'Temporary playlist',
        label: input.label ?? input.name,
        origin: input.origin ?? 'other',
        kind: input.kind,
        seedKey: input.seedKey,
        items: [...new Set(input.items)],
        createdAt: t,
        bound: false,
      };
      const r = startTemp(state, p, t);
      set(r.state);
      return r.id;
    },
    reopen(id: string) {
      set(reopenTemp(state, id, now()));
    },
    reconcile(q: PlayingList) {
      if (!state.ready) return;
      set(reconcile(state, q, now()));
    },
    remove(id: string) {
      set(removeRecent(state, id));
    },
    /** Save as a normal playlist named `name` (the temp name when blank). */
    async save(id: string, name: string): Promise<{ id: string; name: string } | null> {
      const p = findTemp(state, id);
      if (!p) return null;
      const saved = await deps.createPlaylist(name.trim() || p.name, [...p.items]);
      set(markSaved(state, id, { id: saved.id, name: saved.name }));
      return saved;
    },
    /**
     * Picker boards (m5r4): show these lists without touching the stored ones; nothing is written until a reload. The
     * current one waits for its List without a time limit (a board opens over whatever is playing): it becomes the
     * playing one when its List plays, and then follows the normal rules.
     */
    seedDemo(lists: Pick<TempState, 'current' | 'recent'>) {
      demo = true;
      const current = lists.current ? { ...lists.current, bound: false, pendingSince: Number.MAX_SAFE_INTEGER } : null;
      set({ ready: true, current, recent: lists.recent.slice(0, RECENT_MAX) }, false);
    },
    /** Resolves once every write so far has landed (tests, pagehide). */
    flush: () => saving,
  };
}

export type TempPlaylists = ReturnType<typeof createTempPlaylists>;

let shared: TempPlaylists | null = null;
/** The app's temporary playlists, in the shared library database's `meta` store; saves go to the collections store. */
export function tempPlaylists(): TempPlaylists {
  if (!shared) {
    // Lazy imports keep this module testable without the library store.
    const db = () => import('@/library/store').then((m) => m.libraryDb());
    shared = createTempPlaylists({
      read: async () => (await db()).get('meta', TEMP_META_KEY),
      write: async (v) => void (await (await db()).put('meta', v, TEMP_META_KEY)),
      createPlaylist: async (name, items) => {
        const { collections } = await import('./collections');
        return collections().createPlaylist(name, items);
      },
    });
  }
  return shared;
}

export function useTempPlaylists(): TempState {
  const s = tempPlaylists();
  return useSyncExternalStore(s.subscribe, s.get);
}
