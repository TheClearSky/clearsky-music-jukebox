import { addOutcome, queueRows, type QueueState } from '@/player/queue';
import { REMOTE_MAX_CHARS, FIND_MAX, PAGE_ROWS, TRACK_KEY_MAX, type RemoteRow } from './protocol';

/**
 * M12 WP4: the host's queue as the guest's REMOTE temporary playlist (D1: "We show the pc's playlist as a temp playlist
 * ... progressive load as phone scrolls the list"), and the host's library search for guests (D1b). Pure: the queue
 * state and lookups come in; unit-tested in src/__tests__/m12-remote.test.ts.
 *
 * Rows, in play order: Now · the replays after Previous ("again") · Added (by the host or a guest) · the List.
 * Each song once (D6 C, queueRules.oneCopy): the queue never holds a song twice, so a song's key names one row.
 */

export type SongInfo = { key: string; title: string; artist: string; dur: number };
/** queue item id (trackId) -> the song, or null when the library does not have it any more. */
export type InfoOf = (id: string) => SongInfo | null;

const row = (s: SongInfo, part: RemoteRow['part'], by?: string): RemoteRow => ({
  key: s.key.slice(0, TRACK_KEY_MAX),
  title: s.title.slice(0, 300),
  artist: s.artist.slice(0, 300),
  dur: Math.max(0, Math.min(24 * 3600, Math.round(s.dur))),
  part,
  ...(by ? { by: by.slice(0, 40) } : {}),
});

/** Every row of the remote playlist. `by(id)`: the guest's name on songs a guest added (D5 tag). */
export function remoteRows(q: QueueState, info: InfoOf, by: (id: string) => string | undefined = () => undefined): RemoteRow[] {
  const out: RemoteRow[] = [];
  if (q.current && !q.ended) {
    const s = info(q.current);
    if (s) out.push(row(s, 'now', by(q.current)));
  }
  for (const r of queueRows(q)) {
    if (r.dup) continue;
    const s = info(r.id);
    if (s) out.push(row(s, r.kind === 'forward' ? 'again' : r.kind === 'added' ? 'added' : 'list', by(r.id)));
  }
  return out;
}

export const partCounts = (rows: readonly RemoteRow[]) => ({
  now: rows.some((r) => r.part === 'now') ? 1 : 0,
  again: rows.filter((r) => r.part === 'again').length,
  added: rows.filter((r) => r.part === 'added').length,
  list: rows.filter((r) => r.part === 'list').length,
});

/**
 * Rows from `from`, at most `count`, and no more than fit in `budget` JSON characters (the message's other fields take
 * `overhead`). Always at least one row when there is one (a single row is far below the cap: its fields are capped).
 */
export function pageOf(rows: readonly RemoteRow[], from: number, count = PAGE_ROWS, budget = REMOTE_MAX_CHARS, overhead = 160): RemoteRow[] {
  const out: RemoteRow[] = [];
  let used = overhead;
  for (const r of rows.slice(from, from + Math.min(count, PAGE_ROWS))) {
    const cost = JSON.stringify(r).length + 1;
    if (out.length && used + cost > budget) break;
    used += cost;
    out.push(r);
  }
  return out;
}

/**
 * M13 WP-D open item 6: an edit's keys in parts that each fit ONE jb.edit message. trackKeys can be ~3 000 characters,
 * so a `many` of several long keys used to exceed REMOTE_MAX_CHARS and was refused whole (the schema threw on send).
 * Order is kept; every part holds at least one key (a single key is capped at TRACK_KEY_MAX, far below the budget).
 */
export function splitEditKeys(keys: readonly string[], budget = REMOTE_MAX_CHARS - 200, overhead = 120, maxPer = 200): string[][] {
  const parts: string[][] = [];
  let cur: string[] = [];
  let used = overhead;
  for (const k of keys) {
    const cost = JSON.stringify(k).length + 1;
    if (cur.length && (used + cost > budget || cur.length >= maxPer)) (parts.push(cur), (cur = []), (used = overhead));
    cur.push(k);
    used += cost;
  }
  if (cur.length || !parts.length) parts.push(cur);
  return parts;
}
/** The host's answers to the parts of one split edit, as ONE answer (one toast): through when any part went through,
 *  the counts added up; when every part was refused, the first refusal. */
export type EditAckLike = { ok: boolean; reason?: string; need?: string; added?: number; moved?: number; playing?: number };
export function mergeEditAcks<T extends EditAckLike>(acks: readonly T[]): T {
  const ok = acks.filter((a) => a.ok);
  if (!ok.length) return acks[0];
  const sum = (k: 'added' | 'moved' | 'playing') => ok.reduce((n, a) => n + (a[k] ?? 0), 0);
  return { ...ok[0], ok: true, added: sum('added'), moved: sum('moved'), playing: sum('playing') };
}

/**
 * The host's search for a guest: the host's own index (ids in rank order), at most 30 songs, each once (the index
 * holds one copy per song, M11 WP5), marked `queued` when the song is already in the queue (adding it moves it).
 */
export function findRows(ids: readonly string[], info: InfoOf, queued: ReadonlySet<string>, max = FIND_MAX): { songs: RemoteRow[]; more: boolean } {
  const seen = new Set<string>();
  const songs: RemoteRow[] = [];
  let more = false;
  for (const id of ids) {
    const s = info(id);
    if (!s || seen.has(s.key)) continue;
    if (songs.length >= max) {
      more = true;
      break;
    }
    seen.add(s.key);
    songs.push({ ...row(s, 'lib'), ...(queued.has(s.key) ? { queued: true } : {}) });
  }
  // Stay under the message budget too (30 rows of long keys may not fit: fewer rows, `more` set).
  const fitted = pageOf(songs, 0, max, REMOTE_MAX_CHARS - 200, 200);
  return { songs: fitted, more: more || fitted.length < songs.length };
}

/** The queue row (index into queueRows, what the player's edits take) holding the song `key`, or -1. */
export function rowIndexOfKey(q: QueueState, keyOf: (id: string) => string | undefined, key: string): number {
  return queueRows(q).findIndex((r) => !r.dup && keyOf(r.id) === key);
}

/** The guest's songs waiting in Added now (`addedBy`: queue item id -> the member who added it). */
export function waitingOf(q: QueueState, addedBy: ReadonlyMap<string, string>, member: string): number {
  return q.upNext.filter((id) => addedBy.get(id) === member).length;
}

/** How many of `ids` would be new in Added: the cap counts only these (a song already in Added only moves, D6 C). */
export function newInAdded(q: QueueState, ids: readonly string[]): number {
  const inAdded = new Set(q.upNext);
  const one = [...new Set(ids)];
  return addOutcome(q, one).added.length + one.filter((id) => !inAdded.has(id) && (q.remaining.includes(id) || q.forward.includes(id))).length;
}

/** A song's line for the host's toast and request card: “Title”. */
export const songWords = (s: { title: string } | null | undefined) => (s ? `“${s.title}”` : 'a song');
/** What an edit did, in words, for the host's toast (D5: "Ravi added Lagoon · Play next"). */
export function editWords(op: string, songs: readonly { title: string }[], moved: number): string {
  const one = songWords(songs[0]);
  switch (op) {
    case 'add':
      return moved ? `moved ${one} to the end of Added` : `added ${one} · to the end`;
    case 'next':
      return moved ? `moved ${one} up · Play next` : `added ${one} · Play next`;
    case 'now':
      return `played ${one} now`;
    case 'many':
      return `added ${songs.length} songs`;
    case 'remove':
      return `removed ${one}`;
    case 'move':
      return `moved ${one}`;
    case 'replace':
      return `replaced what comes next with ${songs.length} songs`;
    case 'clear':
      return 'cleared what comes next';
    default:
      return 'changed the queue';
  }
}

/* ---------------- the guest's page cache ---------------- */

/** The guest's copy of the remote rows: sparse (pages arrive as it scrolls), one revision at a time. */
export type RowCache = { rev: number; total: number; rows: (RemoteRow | undefined)[] };
export const emptyCache = (): RowCache => ({ rev: -1, total: 0, rows: [] });

/** A new head (jb.q): a new revision starts over from its first rows; the same revision only fills in. */
export function applyHead(c: RowCache, rev: number, total: number, head: readonly RemoteRow[]): RowCache {
  const rows: (RemoteRow | undefined)[] = c.rev === rev ? [...c.rows] : [];
  rows.length = Math.min(Math.max(rows.length, head.length), total);
  head.forEach((r, i) => (rows[i] = r));
  return { rev, total, rows };
}
/** A page (jb.rows) of the current revision fills its rows; a page of another revision is dropped. */
export function applyPage(c: RowCache, rev: number, from: number, total: number, rows: readonly RemoteRow[]): RowCache {
  if (rev !== c.rev) return c;
  const out = [...c.rows];
  rows.forEach((r, i) => {
    if (from + i < total) out[from + i] = r;
  });
  return { rev, total, rows: out };
}
/** The first row index not loaded yet, from `from` on (where the next page starts), or -1 when all are there. */
export function firstMissing(c: RowCache, from = 0): number {
  for (let i = from; i < c.total; i++) if (!c.rows[i]) return i;
  return -1;
}
/** Rows loaded so far, in order, up to the first gap (what a scrolling list can show). */
export function loadedRun(c: RowCache): RemoteRow[] {
  const out: RemoteRow[] = [];
  for (let i = 0; i < c.total; i++) {
    const r = c.rows[i];
    if (!r) break;
    out.push(r);
  }
  return out;
}

/* ---------------- the host's Undo of a guest change (D5) ---------------- */

/** Two queues hold the same songs in the same places. */
export const sameQueue = (a: QueueState, b: QueueState) =>
  a.current === b.current && a.upNext.join('\n') === b.upNext.join('\n') && a.remaining.join('\n') === b.remaining.join('\n') && a.forward.join('\n') === b.forward.join('\n');

export type UndoPlan =
  | { kind: 'restore-play' }
  | { kind: 'restore-queue' }
  | { kind: 'up-next'; upNext: string[] }
  /** The queue as it is now with this change taken back (`undone`: the moved songs that went back). */
  | { kind: 'queue'; queue: QueueState; undone: string[] }
  | { kind: 'cannot' };

/**
 * Small fixes (M14 leftovers item 10, 2026-12-19). putBackMoves: the host's Undo of a guest's MOVE works after the queue
 * moved on too (a reorder, or D6 C's "already waiting, so it moves" on Play next / Add / several), for List rows as well
 * as Added by you. false = the old rule (only while nothing changed since; an add then takes out only its new songs).
 */
export const guestUndoRules = {
  putBackMoves: true,
  /**
   * M12 follow-ups (2026-12-19): the host's Undo of a guest's REMOVE works after the queue moved on too: the song goes
   * back to its old part (Left: out of Removed as well), after the nearest earlier song still there (or first), unless it
   * is waiting or playing already (one copy) or has played since. false = the old rule (only while nothing changed).
   */
  putBackRemoves: true,
};

type Part = 'forward' | 'upNext' | 'remaining';
/**
 * A song a guest's change moved: the part it was in (`from`) and the part the change put it in (`to`; 'gone' = the
 * change removed it); `prev` = the songs before it in `from`, nearest first (its place is found again after the nearest
 * of them still there). `heard` (removes only): how often it was in Played + Now before (more since = it has played).
 */
export type MovedSong = { id: string; from: Part; to: Part | 'gone'; prev: string[]; heard?: number };

const PARTS: readonly Part[] = ['forward', 'upNext', 'remaining'];
const partOfRow = (k: 'forward' | 'added' | 'left'): Part => (k === 'forward' ? 'forward' : k === 'added' ? 'upNext' : 'remaining');

/** A reorder (jb.edit move) of the k-th upcoming row, recorded on the queue BEFORE it (queue.ts moveUpcoming). */
export function movedByReorder(before: QueueState, k: number, by: number): MovedSong[] {
  const r = queueRows(before)[k];
  if (!r || !by) return [];
  const part = partOfRow(r.kind);
  return [{ id: r.id, from: part, to: part, prev: before[part].slice(0, r.i).reverse() }];
}

const heardCount = (q: QueueState, id: string) => q.history.filter((x) => x === id).length + (q.current === id ? 1 : 0);

/** A Remove (jb.edit remove) of the k-th upcoming row, recorded on the queue BEFORE it (queue.ts removeUpcoming). */
export function movedByRemove(before: QueueState, k: number): MovedSong[] {
  const r = queueRows(before)[k];
  if (!r) return [];
  const part = partOfRow(r.kind);
  return [{ id: r.id, from: part, to: 'gone', prev: before[part].slice(0, r.i).reverse(), heard: heardCount(before, r.id) }];
}

/**
 * D6 C (queueRules.oneCopy): Play next / Add / several on songs already waiting MOVE them to Added by you
 * (queue.ts addUpNext takes them out of the replays, Added by you and Left). Recorded on the queue BEFORE, in play order.
 */
export function movedByAdd(before: QueueState, moved: readonly string[]): MovedSong[] {
  const set = new Set(moved);
  const out: MovedSong[] = [];
  const seen = new Set<string>();
  for (const part of PARTS)
    before[part].forEach((id, i) => {
      if (!set.has(id) || seen.has(id)) return;
      seen.add(id);
      out.push({ id, from: part, to: 'upNext', prev: before[part].slice(0, i).reverse() });
    });
  return out;
}

/**
 * Take moves back on the queue as it is NOW: each moved song still where the change put it leaves that spot and goes
 * back to its old part, after the nearest song that was before it and is still there (or first). A song moved out of
 * Left goes back to Left only if it can still play this round (it left Left "for this round only": still in the List,
 * not played, skipped or removed this round, not playing, not back in Left already after a wrap); otherwise taking it out
 * of Added by you is the whole undo (as if it never moved). A song that has played, or was moved or removed since, is
 * left alone. Returns null when nothing could be taken back.
 *
 * A removed song (`to: 'gone'`, putBackRemoves) comes back the same way, unless it is waiting or playing already (one
 * copy: queueRules.oneCopy) or has played since. Out of Left it also leaves Removed; if it has played or been skipped
 * this round it stays out of Left (back from the next round, as bringBack does); not in the List any more = left alone.
 */
export function undoMoves(cur: QueueState, moves: readonly MovedSong[]): { queue: QueueState; undone: string[] } | null {
  const parts: Record<Part, string[]> = { forward: [...cur.forward], upNext: [...cur.upNext], remaining: [...cur.remaining] };
  let removed = cur.removed;
  const undone: string[] = [];
  for (const m of moves) {
    if (m.to === 'gone') {
      if (!guestUndoRules.putBackRemoves) continue;
      const busy = PARTS.some((p) => parts[p].includes(m.id)) || (m.id === cur.current && !cur.ended);
      if (busy || heardCount(cur, m.id) > (m.heard ?? 0)) continue;
      if (m.from === 'remaining') {
        if (!cur.source.includes(m.id) || !removed.includes(m.id)) continue;
        removed = removed.filter((x) => x !== m.id);
        undone.push(m.id);
        if (cur.roundPlayed.includes(m.id) || cur.skipped.includes(m.id)) continue; // back from the next round
      } else undone.push(m.id);
      const back = parts[m.from];
      const anchor = m.prev.find((p) => back.includes(p));
      back.splice(anchor === undefined ? 0 : back.indexOf(anchor) + 1, 0, m.id);
      continue;
    }
    const at = parts[m.to].indexOf(m.id);
    if (at < 0) continue;
    parts[m.to].splice(at, 1);
    undone.push(m.id);
    const back = parts[m.from];
    if (m.from === 'remaining' && m.to !== 'remaining') {
      const out = !cur.source.includes(m.id) || cur.removed.includes(m.id) || cur.roundPlayed.includes(m.id) || cur.skipped.includes(m.id) || (m.id === cur.current && !cur.ended);
      if (out || back.includes(m.id)) continue;
    } else if (back.includes(m.id)) continue;
    const anchor = m.prev.find((p) => back.includes(p));
    back.splice(anchor === undefined ? 0 : back.indexOf(anchor) + 1, 0, m.id);
  }
  return undone.length ? { queue: { ...cur, ...parts, removed }, undone } : null;
}

/**
 * What the toast's Undo does, given the queue right after the guest's change (`after`) and now (`cur`):
 *  - Play now: back to the song before at its place, while the guest's song is still the one playing.
 *  - Anything else, nothing changed since: the queue exactly as before (the playing song is not touched).
 *  - The queue moved on since: an add takes out the songs it brought in, and (putBackMoves) the songs it MOVED go back
 *    where they were (`moves`, undoMoves); a reorder too; a remove puts its song back (putBackRemoves).
 *  - Otherwise it cannot be undone safely (the host is told).
 */
export function planUndo(op: string, after: QueueState, cur: QueueState, added: readonly string[], moves: readonly MovedSong[] = []): UndoPlan {
  if (op === 'now') return cur.current === after.current ? { kind: 'restore-play' } : { kind: 'cannot' };
  if (sameQueue(cur, after)) return { kind: 'restore-queue' };
  const isAdd = op === 'add' || op === 'next' || op === 'many';
  const gone = new Set(isAdd ? added : []);
  const putBack = op === 'remove' ? guestUndoRules.putBackRemoves : guestUndoRules.putBackMoves && (isAdd || op === 'move');
  if (putBack && moves.length) {
    const base = gone.size ? { ...cur, upNext: cur.upNext.filter((id) => !gone.has(id)) } : cur;
    const r = undoMoves(base, moves);
    if (r) return { kind: 'queue', queue: r.queue, undone: r.undone };
  }
  if (isAdd && added.length) return { kind: 'up-next', upNext: cur.upNext.filter((id) => !gone.has(id)) };
  return { kind: 'cannot' };
}
