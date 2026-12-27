import type { Manifest } from '../bytes/blocks';
import type { ShareRow, SndRef } from './protocol';
import type { IndexDump } from './sessionIndex';
import type { GovernorDump } from './timeline';

/**
 * M13 WP-G: the little that must survive a RELOAD of a session, in this tab's sessionStorage (gone with the tab), tied to the
 * room code and wiped when the session ends, this member leaves or is removed, or another session starts. Never any
 * song bytes: only index rows, the timeline, and where this device's own shared files are.
 *
 *   mine  every member   the songs this device shared (row, block hashes, which library file, its size + time)
 *   host  the host       the index (every source), its per-guest P10 / P11 answers
 *   tl    the host       the session queue and the timeline (small: written on every change)
 */
const PREFIX = 'clearsky-music-jukebox-session-library-';
export const PERSIST_KEYS = { mine: `${PREFIX}mine-v1`, host: `${PREFIX}host-v1`, tl: `${PREFIX}tl-v1` } as const;

export type FileRef = { folderId: string; fileKey: string };
export type SavedShare = { row: ShareRow; key: string; manifest: Manifest; ref: FileRef | null; mod: number };
export type SavedMine = { snd: SndRef; sound: string; items: SavedShare[] };
export type SavedHost = { /** Songs taken out when the mix was replaced (not shared again by themselves). */ out?: string[]; index: IndexDump; p10: [string, boolean][]; p11: [string, boolean][]; p11Session: boolean | null; p10Rule: { p10: boolean | null; songMaxBytes: number | null; waitingMax: number | null } };
type Slots = { mine: SavedMine; host: SavedHost; tl: GovernorDump };
export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export type Persist = {
  read<K extends keyof Slots>(k: K): Slots[K] | null;
  /** Write soon (at most every `everyMs`); `flush` writes what waits now (pagehide, a hand-over to another tab). */
  /** `small`: what is written when the whole does not fit. */
  write<K extends keyof Slots>(k: K, make: () => Slots[K], small?: () => Slots[K]): void;
  flush(): void;
  /** Delete everything and write nothing more. */
  wipe(): void;
};

const storeOf = (): Store | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
};

export function wipePersisted(store: Store | null = storeOf()) {
  for (const k of Object.values(PERSIST_KEYS)) {
    try {
      store?.removeItem(k);
    } catch {
      // no storage
    }
  }
}

/** A record above this is saved in its small form, when it has one (the storage holds about 5 million characters). */
export const LARGE_CHARS = 1_500_000;
/** `code` = the room this data belongs to (null until known: nothing is written yet, the writes wait). */
export function createPersist(o: { code: () => string | null; store?: Store | null; everyMs?: number; log?: (e: string, d?: Record<string, unknown>) => void }): Persist {
  const store = o.store === undefined ? storeOf() : o.store;
  const every = o.everyMs ?? 300;
  const due = new Map<keyof Slots, { make: () => unknown; small?: () => unknown }>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let dead = false;
  function flush() {
    if (timer) clearTimeout(timer);
    timer = null;
    const code = o.code();
    if (dead || !store || !due.size) return;
    if (!code) return void (timer = setTimeout(flush, every));
    for (const [k, { make, small }] of [...due]) {
      due.delete(k);
      const put = (data: unknown) => store.setItem(PERSIST_KEYS[k], JSON.stringify({ v: 1, code, data }));
      try {
        try {
          const whole = make();
          // (all of them share one small storage: the hashes, which can be made again, leave room for the queue and the list)
          put(small && JSON.stringify(whole).length > LARGE_CHARS ? small() : whole);
        } catch (e) {
          if (!small) throw e;
          put(small());
        }
      } catch (e) {
        // Over the storage quota (thousands of songs) or refused: a reload then starts without it (members re-announce).
        o.log?.('library: not saved for a reload', { what: k, error: e instanceof Error ? e.name : String(e) });
        try {
          store.removeItem(PERSIST_KEYS[k]);
        } catch {
          // ignore
        }
      }
    }
  }
  return {
    read(k) {
      try {
        const raw = store?.getItem(PERSIST_KEYS[k]);
        const p = raw ? (JSON.parse(raw) as { v?: number; code?: string; data?: unknown }) : null;
        return p && p.v === 1 && p.data && p.code === o.code() ? (p.data as Slots[typeof k]) : null;
      } catch {
        return null;
      }
    },
    write(k, make, small) {
      if (dead) return;
      due.set(k, { make, small });
      timer ??= setTimeout(flush, every);
    },
    flush,
    wipe() {
      dead = true;
      if (timer) clearTimeout(timer);
      timer = null;
      due.clear();
      wipePersisted(store);
    },
  };
}
