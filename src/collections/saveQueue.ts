import type { LibraryDb } from '@/library/db';
import { trackId } from '@/library/search';
import type { PlayRow } from '@/player/playLog';
import { restOfQueue, type QueueState } from '@/player/queue';
import type { ListeningSession } from '@/player/session';

/**
 * M11 WP1 "Save queue as playlist" (2026-12-13: "also can we add a way to save the current queue as a playlist? also can
 * we add a checkbox to pick rest of the current queue or everything in this listening session"). Pure parts first (unit
 * tested), then the app's action over the player, the library, the listening log and the collections.
 *
 *   rest     "Rest of the queue": Now and everything after it, in queue order.
 *   session  "Everything this listening session": every song played this session (the listening log, first play
 *            first), then the rest of the queue.
 * A song is its trackKey (M11 WP5): each song once, where it first appears; songs no longer in the library are left out.
 */
export type SaveScope = 'rest' | 'session';

/** The session's songs from its log rows (any order in), each once, in first-played order. */
export function sessionPlayed(rows: Iterable<Pick<PlayRow, 't0' | 'trackKey' | 'session'>>, s: ListeningSession | null): string[] {
  if (!s) return [];
  const mine = [...rows].filter((r) => r.session === s.id && r.t0 >= s.startedAt).sort((a, b) => a.t0 - b.t0);
  return [...new Set(mine.map((r) => r.trackKey))];
}

/** The trackKeys to save, each once, first place wins. `keyOf` maps a queue id to its song; unknown ids are dropped,
 * and so are `played` songs not in `known` (the library now). */
export function queueSaveKeys(scope: SaveScope, o: { queue: QueueState; keyOf: (id: string) => string | undefined; played?: readonly string[]; known?: ReadonlySet<string> }): string[] {
  const rest = restOfQueue(o.queue)
    .map(o.keyOf)
    .filter((k): k is string => !!k);
  const played = scope === 'session' ? (o.played ?? []).filter((k) => !o.known || o.known.has(k)) : [];
  return [...new Set([...played, ...rest])];
}

/** "Queue, 19 Dec" in the browser's own date style; "(2)", "(3)" when that name is taken. */
export function queueSaveName(now: Date, taken: ReadonlySet<string>, locale?: string): string {
  const base = `Queue, ${new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(now)}`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} (${n})`)) return `${base} (${n})`;
}

/** The session's log rows (read from its start time on, by the t0 index). */
export async function readSessionRows(db: LibraryDb, s: ListeningSession | null): Promise<PlayRow[]> {
  if (!s) return [];
  return db.getAllFromIndex('plays', 'byT0', IDBKeyRange.lowerBound(s.startedAt));
}

/** Where the app's action reads from (the browser passes the real stores; tests pass fakes). */
export type SaveQueueDeps = {
  queue(): QueueState;
  tracks(): readonly { trackKey: string; folderId: string; fileKey: string }[];
  session(): ListeningSession | null;
  rows(s: ListeningSession | null): Promise<PlayRow[]>;
  playlistNames(): string[];
  /** The saved playlists: a queue that is saved already is not saved twice. */
  playlists?(): readonly { id: string; name: string; items: readonly string[] }[];
  createPlaylist(name: string, keys: string[]): Promise<{ id: string; name: string }>;
  now(): Date;
};

/** What a save would hold (for the counts beside the choice). */
export async function queueSaveCounts(d: SaveQueueDeps): Promise<{ rest: number; session: number; played: number }> {
  const tracks = d.tracks();
  const keyOf = new Map(tracks.map((t) => [trackId(t), t.trackKey]));
  const known = new Set(tracks.map((t) => t.trackKey));
  const played = sessionPlayed(await d.rows(d.session()), d.session()).filter((k) => known.has(k));
  const o = { queue: d.queue(), keyOf: (id: string) => keyOf.get(id), played, known };
  return { rest: queueSaveKeys('rest', o).length, session: queueSaveKeys('session', o).length, played: played.length };
}

/** Save now under `name` (default "Queue, 19 Dec"). Null when there is nothing to save. Without a name, a playlist with the
 * same songs in the same order is that save already (`already`): a second press makes no copy. */
export async function saveQueueWith(d: SaveQueueDeps, scope: SaveScope, name?: string): Promise<{ id: string; name: string; count: number; already?: true } | null> {
  const tracks = d.tracks();
  const keyOf = new Map(tracks.map((t) => [trackId(t), t.trackKey]));
  const known = new Set(tracks.map((t) => t.trackKey));
  const played = scope === 'session' ? sessionPlayed(await d.rows(d.session()), d.session()) : [];
  const keys = queueSaveKeys(scope, { queue: d.queue(), keyOf: (id) => keyOf.get(id), played, known });
  if (!keys.length) return null;
  const same = name?.trim() ? undefined : d.playlists?.().find((p) => p.items.length === keys.length && p.items.every((k, i) => k === keys[i]));
  if (same) return { id: same.id, name: same.name, count: keys.length, already: true };
  const nm = name?.trim() || queueSaveName(d.now(), new Set(d.playlistNames()));
  const p = await d.createPlaylist(nm, keys);
  return { id: p.id, name: p.name, count: keys.length };
}

/** The app's stores (lazy imports keep this module testable without the browser player). */
export async function appSaveQueueDeps(): Promise<SaveQueueDeps> {
  const [{ player }, { libraryDb, libraryStore }, { listeningSession }, { collections }] = await Promise.all([
    import('@/player/player'),
    import('@/library/store'),
    import('@/player/session'),
    import('./collections'),
  ]);
  return {
    queue: () => player.ownQueue(),
    tracks: () => libraryStore.get().tracks,
    session: () => listeningSession.get(),
    rows: async (s) => readSessionRows(await libraryDb(), s),
    playlistNames: () => collections().get().playlists.map((p) => p.name),
    playlists: () => collections().get().playlists,
    createPlaylist: (name, keys) => collections().createPlaylist(name, keys),
    now: () => new Date(),
  };
}
