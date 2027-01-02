import * as L from './line';

/**
 * This device's queue, as pure data + functions (no audio, no DOM), so every rule is unit-tested. The rules of the line
 * itself (previous songs, the playing one, future songs) are in line.ts; the remote queue uses the same ones.
 *
 *   items, index        every song of the queue and which one plays; `current` is its id
 *   source, label       the list a play button started it from (its name shows while the queue still is that list)
 *   missing             songs whose file can't be found: jumped over until another start
 *   ended               the queue ran out with repeat off: the last song stays on the bar, Play starts from the top
 *
 * Repeat all plays the whole queue again, songs that were added included. Repeat one stays on after Next, Previous and
 * Play now: the new song then repeats.
 */
export type RepeatMode = 'off' | 'all' | 'one';
/** Where the queue came from: "Update the mix" is offered only for 'filters' and 'playlist' (D1-C). 'radio' (M5): a song
 *  radio, topped up by `extendList`. 'set': an order planned by Auto DJ. */
export type ListOrigin = 'all' | 'filters' | 'playlist' | 'search' | 'artist' | 'radio' | 'set' | 'other';
/** `id`: the library's trackId (folderId\0fileKey). `own`: added by hand and not heard yet; starting another list keeps it. */
export type QueueItem = L.LineItem & { own?: true };
export type { Spot } from './line';

export type QueueState = {
  v: 3;
  items: readonly QueueItem[];
  index: number;
  current: string | null;
  source: string[];
  label: string;
  origin: ListOrigin;
  missing: readonly string[];
  round: number;
  shuffle: boolean;
  repeat: RepeatMode;
  /** Seed for deterministic shuffles (tests, and a reload drawing the same next round). */
  seed: number;
  ended: boolean;
};

export const DEFAULT_LABEL = 'This list';
export const emptyQueue = (): QueueState => ({
  v: 3, items: [], index: -1, current: null, source: [], label: DEFAULT_LABEL, origin: 'other', missing: [], round: 1, shuffle: false, repeat: 'off', seed: 1, ended: false,
});

/* ---------------- shuffling ---------------- */

/** mulberry32: small seeded PRNG. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleIds<T>(ids: readonly T[], seed: number): T[] {
  const out = [...ids];
  const r = rng(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Fisher-Yates over 0..n-1; `first` (if given) is placed at the front. */
export function shuffledOrder(n: number, seed: number, first?: number): number[] {
  const order = shuffleIds(Array.from({ length: n }, (_, i) => i), seed);
  if (first !== undefined && first >= 0 && first < n) {
    order.splice(order.indexOf(first), 1);
    order.unshift(first);
  }
  return order;
}

const uniq = (ids: readonly string[]) => [...new Set(ids)];
const sameOrder = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const roundSeed = (seed: number, round: number) => (Math.imul(seed, 2654435761) + Math.imul(round, 40503) + 1) >>> 0;
export const mixOf = (seed: number): L.Mix => (songs, t) => shuffleIds(songs, seed + t);
const plain = (ids: readonly string[], own?: true): QueueItem[] => ids.map((id, at) => ({ id, at, ...(own ? { own } : {}) }));

/** The state with another line. A song that starts is no longer one that waits to be heard. */
function put(q: QueueState, l: L.Line<QueueItem>, more: Partial<QueueState> = {}): QueueState {
  const now = L.nowOf(l);
  const items = now?.own ? l.items.map((x) => (x === now ? { id: x.id, at: x.at } : x)) : l.items;
  return { ...q, items, index: l.index, current: now?.id ?? null, ...more };
}

/* ---------------- starting a list ---------------- */

export type StartOpts = {
  label?: string;
  origin?: ListOrigin;
  /** Whether something is audibly playing now (D4: a one-song search tap then queues instead). */
  playing?: boolean;
};

/** A new list from its song `i` on. Songs added by hand that were not heard yet stay (Play next in front, others behind). */
function fresh(q: QueueState, order: readonly string[], i: number, source: string[], o: StartOpts, seed: number): QueueState {
  const mine = L.waits(q).filter((x) => x.own && x.id !== order[i]);
  const l = L.add(L.add(L.lineOf(plain(order), i), mine.filter((x) => x.next), 'next'), mine.filter((x) => !x.next), 'end');
  // (its place with shuffle off is its place in the list)
  const at = new Map(source.map((id, k) => [id, k]));
  const items = L.ranks(l.items.map((x) => ({ ...x, at: at.get(x.id) ?? source.length + x.at })));
  return put(q, { items, index: l.index }, { source, label: o.label ?? DEFAULT_LABEL, origin: o.origin ?? 'other', seed, missing: [], round: 1, ended: false });
}

/** The queue came from this list: the same name and the same songs in the same order. */
export const isSameList = (q: QueueState, ids: readonly string[], label = DEFAULT_LABEL) => q.current !== null && q.label === label && sameOrder(q.source, uniq(ids));
/** The same, in whatever order the screen sorts them. */
export function isSameSongs(q: QueueState, ids: readonly string[], label = DEFAULT_LABEL): boolean {
  if (q.current === null || q.label !== label) return false;
  const a = new Set(ids);
  return a.size === q.source.length && q.source.every((x) => a.has(x));
}

/**
 * D4 ("queue after the current song, user can skip to it"): tapping the only song of a one-song search result
 * while a different song is playing puts it in Play next instead of cutting the playing song.
 */
export function isQueueTap(q: QueueState, ids: readonly string[], o: StartOpts = {}): boolean {
  const list = uniq(ids);
  return o.origin === 'search' && list.length === 1 && !!o.playing && q.current !== null && !q.ended && !isSameList(q, list, o.label);
}

/** Play pill (shuffle off: from the top) or Shuffle pill (shuffle on: a random song first). Always a new start. */
export function playAll(q: QueueState, ids: readonly string[], o: StartOpts & { shuffle: boolean }, seed = q.seed + 1): QueueState {
  const source = uniq(ids);
  if (!source.length) return q;
  return fresh({ ...q, shuffle: o.shuffle }, o.shuffle ? shuffleIds(source, seed) : source, 0, source, o, seed);
}

/** Tap song `start` of a list on screen. When the queue came from that list, the pointer goes to the song and the queue
 *  keeps its order (dragged and added songs too); another list starts anew. */
export function playFrom(q: QueueState, ids: readonly string[], start: number, seed = q.seed + 1, o: StartOpts = {}): QueueState {
  const id = ids[start];
  if (id === undefined) return q;
  const source = uniq(ids);
  if (isQueueTap(q, source, o)) return addUpNext(q, [id], true);
  if (isSameList(q, source, o.label)) {
    const here = q.items.some((x) => x.id === id);
    return put(q, here && !q.shuffle ? L.goTo(q, id) : L.playNow(q, { id, at: 0 }), { missing: q.missing.filter((x) => x !== id), ended: false, origin: o.origin ?? q.origin });
  }
  return q.shuffle
    ? fresh(q, [id, ...shuffleIds(source.filter((x) => x !== id), seed)], 0, source, o, seed)
    : fresh(q, source, source.indexOf(id), source, o, seed);
}

/**
 * D1-C "Update the mix": the queue now comes from the shown songs. The playing song goes on. Songs of the old list that
 * are not shown leave, new ones join (at their place, or at random spots when shuffled); added songs stay, and what the
 * user took out stays out.
 */
export function updateMix(q: QueueState, ids: readonly string[], o: StartOpts = {}, seed = q.seed + 1): QueueState {
  const source = uniq(ids);
  const old = new Set(q.source);
  const at = new Map(source.map((id, k) => [id, k]));
  const have = new Set(q.items.map((x) => x.id));
  const l = L.remove(q, q.items.filter((x) => old.has(x.id) && !at.has(x.id)).map((x) => x.id));
  const nowAt = q.current ? (at.get(q.current) ?? -1) : -1;
  const place = (x: QueueItem): QueueItem => ({ ...x, at: at.get(x.id) ?? (x.id === q.current ? -1 : source.length + x.at) });
  const n = l.index + 1 + L.nextLen(l);
  const come: QueueItem[] = source.filter((x) => !old.has(x) && !have.has(x)).map((id) => ({ id, at: at.get(id)! }));
  const above = q.shuffle ? [] : come.filter((x) => x.at < nowAt);
  let rest = l.items.slice(n).map(place);
  if (q.shuffle) {
    const r = rng(seed);
    for (const x of come) rest.splice(Math.floor(r() * (rest.length + 1)), 0, x);
  } else rest = [...rest, ...come.filter((x) => x.at >= nowAt)].sort((a, b) => a.at - b.at);
  return put(q, { items: L.ranks([...above, ...l.items.slice(0, n).map(place), ...rest]), index: l.index + above.length }, { source, label: o.label ?? q.label, origin: o.origin ?? q.origin, seed });
}

/** Play again from a stopped end: what was added since comes first, else the queue from its top. */
export function playAgain(q: QueueState, seed = q.seed + 1): QueueState {
  if (!q.ended) return q;
  if (playable(q, q.items, q.index + 1) >= 0) return next(q, false);
  const items = nextItems({ ...q, seed });
  return items.length ? put(q, { items, index: 0 }, { missing: [], seed, round: 1, ended: false }) : q;
}

/* ---------------- adding ---------------- */

/** Play next (behind what waits there) / Add to queue (the very end). A song that is in the queue moves, also one that
 *  was heard; the playing one stays. */
export function addUpNext(q: QueueState, ids: readonly string[], playNext: boolean): QueueState {
  const l = L.add(q, plain(uniq(ids), true), playNext ? 'next' : 'end');
  return l === q ? q : put(q, l);
}

/** What an add would do, for the toast: songs that moved (already waiting), the playing one (nothing to do), the new. */
export function addOutcome(q: QueueState, ids: readonly string[]): { added: string[]; moved: string[]; playing: string[] } {
  const out = { added: [] as string[], moved: [] as string[], playing: [] as string[] };
  const waiting = new Set(L.waits(q).map((x) => x.id));
  for (const id of uniq(ids)) (id === q.current ? out.playing : waiting.has(id) ? out.moved : out.added).push(id);
  return out;
}

/** On: what waits behind Play next in a new order. Off: back in its own order. The songs stay the same. */
export function setShuffle(q: QueueState, on: boolean, seed = q.seed + 1): QueueState {
  return on === q.shuffle ? q : put(q, L.shuffle(q, on, mixOf(seed)), { shuffle: on, seed });
}
export const setRepeat = (q: QueueState, repeat: RepeatMode): QueueState => ({ ...q, repeat });

/* ---------------- moving on ---------------- */

const nextItems = (q: QueueState) => L.round(q, q.shuffle, mixOf(roundSeed(q.seed, q.round)));
/** The next round's songs in order (Repeat all), decided before it starts so the card can show it. */
export const nextRound = (q: QueueState): string[] => nextItems(q).map((x) => x.id);
/** The first song from `i` on whose file is not known to be missing; -1: none. */
function playable(q: QueueState, items: readonly QueueItem[], i: number): number {
  const gone = new Set(q.missing);
  for (let k = Math.max(0, i); k < items.length; k++) if (!gone.has(items[k].id)) return k;
  return -1;
}

/** Advance. `auto` = the song ended by itself (Repeat one replays only then; a Next press moves on). */
export function next(q: QueueState, auto: boolean): QueueState {
  if (auto && q.repeat === 'one' && q.current && !q.ended) return q;
  const i = playable(q, q.items, q.index + 1);
  if (i >= 0) return put(q, L.step(q, i), { ended: false });
  if (q.ended || !q.items.length) return q;
  if (q.repeat === 'all') {
    const items = nextItems(q);
    const k = playable(q, items, 0);
    if (k >= 0) return put(q, { items, index: k }, { round: q.round + 1 });
  }
  return { ...q, ended: true };
}

/** Something still plays after this song before the queue is through (the next round of Repeat all does not count). */
export const waitsInRound = (q: QueueState): boolean => playable(q, q.items, q.index + 1) >= 0;

/** Previous: after 3 s it restarts the song, else the song before it in the queue plays. */
export function previous(q: QueueState, positionSec: number): { state: QueueState; restart: boolean } {
  const gone = new Set(q.missing);
  let i = q.index - 1;
  while (i >= 0 && gone.has(q.items[i].id)) i--;
  if (positionSec > 3 || i < 0) return { state: q, restart: true };
  return { state: put(q, L.step(q, i), { ended: false }), restart: false };
}

/** This song plays now; everything else in the queue stays. A song that was not in it joins it. */
export function playNow(q: QueueState, id: string): QueueState {
  if (id === q.current && !q.ended) return q;
  return put(q, L.playNow(q, { id, at: 0 }), { missing: q.missing.filter((x) => x !== id), ended: false });
}

/* ---------------- what the card shows ---------------- */

/** What plays after the current song, in order. */
export const upcoming = (q: QueueState, limit = 20): string[] => L.waits(q).slice(0, limit).map((x) => x.id);
/** What plays next for the bar's fan: with Repeat all the next round follows, so the last song never shows "empty". */
export function comingUp(q: QueueState, limit = 20): string[] {
  const rows = upcoming(q, limit);
  return q.ended || q.repeat !== 'all' || rows.length >= limit ? rows : [...rows, ...nextRound(q)].slice(0, limit);
}

export type QueueEnd = { kind: 'stops' } | { kind: 'one' } | { kind: 'loop1' } | { kind: 'round'; round: number; shuffled: boolean; ids: string[] };
export type QueueView = {
  current: string | null;
  ended: boolean;
  /** Played (or jumped over) this round, in order. */
  prev: string[];
  /** Waiting in Play next, and everything behind it. */
  next: string[];
  rest: string[];
  upNextCount: number;
  end: QueueEnd;
};
export function queueView(q: QueueState): QueueView {
  const w = upcoming(q, Infinity);
  const n = L.nextLen(q);
  const end: QueueEnd =
    q.repeat === 'one' && q.current && !q.ended
      ? { kind: 'one' }
      : q.repeat !== 'all' || !q.items.length
        ? { kind: 'stops' }
        : q.items.length === 1
          ? { kind: 'loop1' }
          : { kind: 'round', round: q.round + 1, shuffled: q.shuffle, ids: nextRound(q) };
  return { current: q.current, ended: q.ended, prev: q.items.slice(0, Math.max(0, q.index)).map((x) => x.id), next: w.slice(0, n), rest: w.slice(n), upNextCount: w.length, end };
}

/* ---------------- queue card edits ---------------- */

/** Songs dragged to another spot of what waits. A song that started or left meanwhile: nothing changes. */
export function moveSongs(q: QueueState, ids: readonly string[], spot: L.Spot): QueueState {
  const l = L.move(q, ids, spot, !q.shuffle);
  return l ? put(q, l) : q;
}
export function removeSongs(q: QueueState, ids: readonly string[]): QueueState {
  const l = L.remove(q, ids);
  return l === q ? q : put(q, l);
}
/** The up arrow of a row: into Play next, behind what waits there; a row that is there goes to the top. */
export function promote(q: QueueState, id: string): QueueState {
  const l = L.promote(q, id);
  return l === q ? q : put(q, l);
}
export const clearUpNext = (q: QueueState): QueueState => removeSongs(q, L.waits(q).slice(0, L.nextLen(q)).map((x) => x.id));

/** What waits behind Play next in another order, for this round only: each song keeps its own place (`at`). Songs that `ids`
 *  does not name stay behind them as they were; ids that do not wait there are passed over. */
export function reorderUpcoming(q: QueueState, ids: readonly string[]): QueueState {
  const n = q.index + 1 + L.nextLen(q), rest = q.items.slice(n);
  const by = new Map(rest.map((x) => [x.id, x]));
  const first = uniq(ids).flatMap((id) => by.get(id) ?? []), named = new Set(first);
  const order = [...first, ...rest.filter((x) => !named.has(x))];
  return order.every((x, i) => x === rest[i]) ? q : { ...q, items: [...q.items.slice(0, n), ...order] };
}

/** Undo of an edit: the queue is what it was `before`, with the songs that started since counted as played. */
export function undoEdit(q: QueueState, before: QueueState): QueueState {
  if (q.source !== before.source) return q; // (another list was started: that one stays)
  if (q.current === before.current) return { ...before, ended: q.ended, shuffle: q.shuffle, repeat: q.repeat };
  const waited = new Set(L.waits(before).map((x) => x.id));
  const mine = new Map(before.items.map((x) => [x.id, x]));
  const since = q.items.slice(0, q.index + 1).filter((x, i) => waited.has(x.id) || !mine.has(x.id) || i === q.index).map((x) => mine.get(x.id) ?? x);
  const went = new Set(since.map((x) => x.id));
  const bare = (x: QueueItem): QueueItem => ({ id: x.id, at: x.at });
  const head = [...before.items.slice(0, before.index + 1).filter((x) => !went.has(x.id)), ...since].map(bare);
  const items = [...head, ...L.waits(before).filter((x) => !went.has(x.id))];
  return put(q, { items, index: head.length - 1 });
}

/** "Clear queue": only the playing song stays, and it plays to its end. Nothing to clear: unchanged. */
export function clearQueue(q: QueueState): QueueState {
  const now = L.nowOf(q);
  if (q.items.length <= (now ? 1 : 0)) return q;
  return put(q, { items: now ? [now] : [], index: now ? 0 : -1 }, { source: [], origin: 'other', missing: [], round: 1 });
}

/** M11 WP1 "Rest of the queue": the playing song and everything after it. */
export const restOfQueue = (q: QueueState): string[] => q.items.slice(Math.max(0, q.index)).map((x) => x.id);

/** M5 song radio: more songs at the end. Songs the list had before are not added again (some were taken out). */
export function extendList(q: QueueState, ids: readonly string[]): QueueState {
  const have = new Set([...q.source, ...q.items.map((x) => x.id)]);
  const come = uniq(ids).filter((x) => !have.has(x));
  return come.length ? put(q, L.add(q, plain(come), 'end'), { source: [...q.source, ...come] }) : q;
}

/** M8 chat "replace the queue": the playing song goes on and `ids` come after it, as a new list named `label`. */
export function replaceUpcoming(q: QueueState, ids: readonly string[], o: StartOpts = {}): QueueState {
  if (!q.current) return q;
  const source = uniq([q.current, ...ids]);
  return put(q, L.lineOf(plain(source), 0), { source, label: o.label ?? DEFAULT_LABEL, origin: o.origin ?? 'other', missing: [], round: 1, ended: false });
}

/** A song whose file can't be found: jumped over until another start. When it is the playing one, the queue moves on;
 *  with nothing left to play it ends there. */
export function skipMissing(q: QueueState, id: string): QueueState {
  const base = { ...q, missing: uniq([...q.missing, id]) };
  return q.current === id ? next({ ...base, ended: false }, false) : base;
}

/** Every song id the queue holds, with other ids (a folder that was linked again). */
export function mapIds(q: QueueState, to: (id: string) => string): QueueState {
  const seen = new Set<string>();
  const now = q.current === null ? null : to(q.current);
  const items = q.items.map((x) => ({ ...x, id: to(x.id) })).filter((x, i) => (x.id !== now || i === q.index) && !seen.has(x.id) && seen.add(x.id));
  return { ...q, items, index: now === null ? -1 : items.findIndex((x) => x.id === now), current: now, source: uniq(q.source.map(to)), missing: uniq(q.missing.map(to)) };
}

/* ---------------- saved state ---------------- */

export const ORIGINS: readonly ListOrigin[] = ['all', 'filters', 'playlist', 'search', 'artist', 'radio', 'set', 'other'];
const strs = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []);

/** Load a saved queue of any version; anything malformed becomes an empty queue. The older versions kept what was heard,
 *  what waits and the list apart: they are put in one line, and the rest of the list goes before the playing song. */
export function migrateQueue(raw: unknown): QueueState {
  const e = emptyQueue();
  if (!raw || typeof raw !== 'object') return e;
  const r = raw as Record<string, unknown>;
  const source = uniq(strs(r.source));
  const base: QueueState = {
    ...e, source, shuffle: r.shuffle === true, repeat: r.repeat === 'all' || r.repeat === 'one' ? r.repeat : 'off',
    seed: typeof r.seed === 'number' && Number.isFinite(r.seed) ? r.seed : 1,
    label: typeof r.label === 'string' && r.label ? r.label : r.v === 1 || r.v === undefined ? (source.length ? 'Your last list' : DEFAULT_LABEL) : DEFAULT_LABEL,
    origin: ORIGINS.includes(r.origin as ListOrigin) ? (r.origin as ListOrigin) : 'other',
    round: typeof r.round === 'number' && r.round >= 1 ? Math.floor(r.round) : 1,
  };
  if (r.v === 3) {
    const seen = new Set<string>();
    const items: QueueItem[] = [];
    let index = -1;
    (Array.isArray(r.items) ? (r.items as Record<string, unknown>[]) : []).forEach((x, i) => {
      if (!x || typeof x.id !== 'string' || seen.has(x.id)) return;
      seen.add(x.id);
      if (i === r.index) index = items.length;
      items.push({ id: x.id, at: typeof x.at === 'number' && Number.isFinite(x.at) ? x.at : i, ...(x.next === true ? { next: true as const } : {}), ...(x.own === true ? { own: true as const } : {}) });
    });
    return put(base, { items, index }, { missing: strs(r.missing), ended: r.ended === true && index >= 0 });
  }
  const now = typeof r.current === 'string' ? r.current : null;
  let waits: string[];
  let heard = strs(r.history);
  const hand = strs(r.upNext);
  const last = strs(r.last);
  if (r.v === 2) waits = [...strs(r.forward), ...strs(r.remaining)];
  else {
    const order = Array.isArray(r.order) ? r.order.filter((n): n is number => Number.isInteger(n) && n >= 0 && n < source.length) : source.map((_, i) => i);
    const ids = uniq(order.map((i) => source[i]));
    const pos = typeof r.pos === 'number' && Number.isInteger(r.pos) ? r.pos : -1;
    heard = pos >= 0 ? ids.slice(0, pos + (r.currentFromUpNext === true ? 1 : 0)) : [];
    waits = now ? ids.slice(pos + 1) : [];
  }
  const behind = uniq([...hand, ...waits.filter((x) => !last.includes(x)), ...last]).filter((x) => x !== now);
  const out = new Set([...behind, ...(now ? [now] : []), ...strs(r.removed)]);
  const before = uniq([...heard].reverse()).reverse().filter((x) => !out.has(x));
  const had = new Set([...before, ...out]);
  const prev = now ? [...source.filter((x) => !had.has(x)), ...before] : [];
  const at = new Map(source.map((id, i) => [id, i]));
  const line = [...prev, ...(now ? [now] : []), ...behind];
  const items = line.map((id, i): QueueItem => ({ id, at: at.get(id) ?? source.length + i, ...(hand.includes(id) && id !== now ? { next: true, own: true } : last.includes(id) && id !== now ? { own: true } : {}) }));
  return put(base, { items, index: now ? prev.length : -1 }, { ended: r.ended === true && now !== null });
}
