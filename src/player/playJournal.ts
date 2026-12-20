/**
 * Play-log journal (M14 leftovers, 2026-12-19). A song heard just before a reload or a closed tab could miss the
 * listening log: the page-close checkpoint was an IndexedDB write, which is asynchronous, so the page could be gone
 * before it landed (M11 WP1 "Known, not changed"). localStorage writes are synchronous, so this small journal is
 * written on `visibilitychange` to hidden and on `pagehide` (the open play's checkpoint) and when a play ends (the
 * finished row, until its IndexedDB write has landed). The next load replays it into IndexedDB (player.ts
 * `recoverCheckpoint`), once per play: a play is known by its start time + song.
 *
 * Pure apart from the storage it is handed (tests pass a Map-backed one).
 */
import { tabKey } from '@/lib/tab';
import type { PlayRow } from './playLog';

/** One switch: `on: false` = the old behaviour (the async IndexedDB checkpoint only). */
export const journalRules = { on: true };

export const JOURNAL_KEY = 'clearsky-music-jukebox-play-journal-v1';
/** Each tab writes its own journal (two tabs play at the same time, and each knows only its own plays). */
const ownKey = () => tabKey(JOURNAL_KEY);
/** Every journal stored here: [key, the tab it belongs to] ('' = from before tabs had ids). */
export function journalKeys(): [string, string][] {
  if (typeof localStorage === 'undefined') return [];
  if (ownKey() === JOURNAL_KEY) return [[JOURNAL_KEY, '']];
  return Object.keys(localStorage).filter((k) => k === JOURNAL_KEY || k.startsWith(`${JOURNAL_KEY}:`)).map((k) => [k, k.slice(JOURNAL_KEY.length + 1)]);
}
/** Finished rows kept at most (a run of failed IndexedDB writes cannot grow the journal without end). */
const MAX_ENDED = 50;

export type Journal = { open: PlayRow[]; ended: PlayRow[] };
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'> & { removeItem?: (k: string) => void };

/** A play's identity: its start (ms) and its song. */
export const playId = (r: Pick<PlayRow, 't0' | 'trackKey'>) => `${r.t0}|${r.trackKey}`;

const store = (): Storage | null => (typeof localStorage === 'undefined' ? null : localStorage);

export function readJournal(s: Storage | null = store(), key = ownKey()): Journal {
  try {
    const raw = s?.getItem(key);
    if (!raw) return { open: [], ended: [] };
    const j = JSON.parse(raw) as Partial<Journal>;
    const ok = (r: unknown): r is PlayRow => !!r && typeof r === 'object' && typeof (r as PlayRow).t0 === 'number' && typeof (r as PlayRow).trackKey === 'string';
    return { open: Array.isArray(j.open) ? j.open.filter(ok) : [], ended: Array.isArray(j.ended) ? j.ended.filter(ok) : [] };
  } catch {
    return { open: [], ended: [] };
  }
}

function write(j: Journal, s: Storage | null, key = ownKey()) {
  if (!s) return;
  try {
    if (!j.open.length && !j.ended.length) {
      if (s.removeItem) s.removeItem(key);
      else s.setItem(key, '');
      return;
    }
    s.setItem(key, JSON.stringify(j));
  } catch {
    /* storage full or blocked: the IndexedDB checkpoint still runs */
  }
}

const without = (rows: PlayRow[], id: string) => rows.filter((r) => playId(r) !== id);

/** The open play's checkpoint (page going hidden or away): replaces this play's earlier one. */
export function journalCheckpoint(row: PlayRow, s: Storage | null = store()) {
  if (!journalRules.on) return;
  const j = readJournal(s);
  write({ open: [...without(j.open, playId(row)), row], ended: j.ended }, s);
}

/** The play ended: its finished row replaces the checkpoint until the IndexedDB write lands. */
export function journalEnded(row: PlayRow, s: Storage | null = store()) {
  if (!journalRules.on) return;
  const j = readJournal(s);
  const id = playId(row);
  write({ open: without(j.open, id), ended: [...without(j.ended, id), row].slice(-MAX_ENDED) }, s);
}

/** The play is in IndexedDB (or needs no row): forget it. */
export function journalDone(row: Pick<PlayRow, 't0' | 'trackKey'>, s: Storage | null = store(), key = ownKey()) {
  const j = readJournal(s, key);
  const id = playId(row);
  if (!j.open.some((r) => playId(r) === id) && !j.ended.some((r) => playId(r) === id)) return;
  write({ open: without(j.open, id), ended: without(j.ended, id) }, s, key);
}

/**
 * The rows to log on the next load, one per play: a finished row beats any checkpoint of the same play; between
 * checkpoints (the journal's and IndexedDB's `currentPlay`) the one that heard more wins (the 15 s IndexedDB one can be
 * newer while a hidden page kept playing). Only rows the log keeps: something heard, or played to the end.
 */
export function rowsToRecover(j: Journal, idbCheckpoint?: PlayRow | null): PlayRow[] {
  const by = new Map<string, PlayRow>();
  for (const r of [...j.open, ...(idbCheckpoint ? [idbCheckpoint] : [])]) {
    const prev = by.get(playId(r));
    if (!prev || r.heard > prev.heard) by.set(playId(r), r);
  }
  for (const r of j.ended) by.set(playId(r), r);
  return [...by.values()].filter((r) => r.heard > 0 || r.end === 'completed').sort((a, b) => a.t0 - b.t0);
}
