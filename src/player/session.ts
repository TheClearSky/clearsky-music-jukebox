import { useSyncExternalStore } from 'react';
import { onOtherTabWrite } from '@/lib/tab';

/**
 * The listening session (M11 WP1 + M11a). Every play row in the log carries the session it was heard in
 * (`PlayRow.session`); "Everything this listening session" (Save queue as playlist) reads the log by it.
 *
 * M11a (2026-12-19: "session should be persistent across reload no matter what gap. give a start new session option or a
 * clear queue that does the same thing"): the session is stored (localStorage, so the player can read it at once, before
 * any await) and survives reloads and any gap. It ends only by "Start new session" or "Clear queue" (`startNew`).
 *
 * Switch: `sessionRules.mode = 'gap'` = the rule as it was before (a new session on every page load, and after a gap of
 * more than `gapMs` between one song ending and the next starting). One switch.
 */
export type SessionMode = 'persistent' | 'gap';
/** `clearStartsNew`: "Clear queue" also starts a new session (M11a: "a clear queue that does the same thing"); false =
 * Clear queue only clears. */
export const sessionRules: { mode: SessionMode; gapMs: number; clearStartsNew: boolean } = { mode: 'persistent', gapMs: 10 * 60_000, clearStartsNew: true };

/** `id` goes into every play row; `startedAt` (epoch ms) bounds the log read; `lastEnd` = when the last song stopped
 * (the old gap rule only). */
export type ListeningSession = { v: 1; id: number; startedAt: number; lastEnd: number };

export const SESSION_KEY = 'clearsky-music-jukebox-session-v1';

/** A new session. Its id is its start time (unique across reloads; always after the one before). */
export const freshSession = (now: number, prev?: ListeningSession | null): ListeningSession => ({ v: 1, id: Math.max(Math.round(now), (prev?.id ?? 0) + 1), startedAt: now, lastEnd: 0 });

/**
 * The session a play starting at `now` belongs to (pure). persistent: the stored one (a new one only when there is none).
 * gap (the old rule): a new one for the first play on this page, and after a gap of more than `gapMs` since `lastEnd`.
 */
export function sessionForPlay(prev: ListeningSession | null, now: number, o: { mode: SessionMode; gapMs: number; firstOnPage: boolean }): ListeningSession {
  if (!prev) return freshSession(now);
  if (o.mode === 'persistent') return prev;
  if (o.firstOnPage || (prev.lastEnd > 0 && now - prev.lastEnd > o.gapMs)) return freshSession(now, prev);
  return prev;
}

function parse(raw: string | null): ListeningSession | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Partial<ListeningSession>;
    if (typeof s.id !== 'number' || typeof s.startedAt !== 'number' || !Number.isFinite(s.id) || !Number.isFinite(s.startedAt)) return null;
    return { v: 1, id: s.id, startedAt: s.startedAt, lastEnd: typeof s.lastEnd === 'number' && Number.isFinite(s.lastEnd) ? s.lastEnd : 0 };
  } catch {
    return null;
  }
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** Over a storage + clock so tests can simulate a reload (a new store over the same storage) and a gap (the clock). */
export function createListeningSession(storage: Store | null, now: () => number = () => Date.now(), rules = sessionRules) {
  let cur: ListeningSession | null = parse(storage?.getItem(SESSION_KEY) ?? null);
  let firstOnPage = true;
  const listeners = new Set<() => void>();
  const write = (s: ListeningSession | null) => {
    cur = s;
    try {
      if (s) storage?.setItem(SESSION_KEY, JSON.stringify(s));
    } catch {
      // storage full / blocked: the session still holds for this page
    }
    for (const l of listeners) l();
  };
  return {
    get: () => cur,
    /** Another tab wrote it ("Start new session" there holds here too). */
    reread() {
      const s = parse(storage?.getItem(SESSION_KEY) ?? null);
      if (s) (cur = s), listeners.forEach((l) => l());
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    /** A song starts playing: the session id for its log row (creates or moves on per `sessionRules`). */
    forPlay(): number {
      const next = sessionForPlay(cur, now(), { mode: rules.mode, gapMs: rules.gapMs, firstOnPage });
      firstOnPage = false;
      if (next !== cur) write(next);
      return next.id;
    },
    /** A song stopped (the old gap rule measures from here). */
    ended() {
      if (cur) write({ ...cur, lastEnd: now() });
    },
    /** "Start new session" / "Clear queue": returns the session before, for Undo. */
    startNew(): ListeningSession | null {
      const before = cur;
      write(freshSession(now(), cur));
      firstOnPage = false;
      return before;
    },
    /** Undo of `startNew`: the session before comes back (null: there was none, the new one stays). */
    restore(before: ListeningSession | null) {
      if (before) write(before);
    },
  };
}
export type ListeningSessionStore = ReturnType<typeof createListeningSession>;

/** The app's listening session (this browser). */
export const listeningSession = createListeningSession(typeof localStorage === 'undefined' ? null : localStorage);
onOtherTabWrite(SESSION_KEY, listeningSession.reread);
export const useListeningSession = () => useSyncExternalStore(listeningSession.subscribe, listeningSession.get);
