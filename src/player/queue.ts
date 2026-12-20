/**
 * The play queue, as pure data + functions (no audio, no DOM), so every rule is unit-tested.
 * Spec: `.claude/research/queue-council/council-1.md` (Round 3) with the decisions D1-D5 (`.claude/plans/M3-look.md`).
 *
 *   List (`source`, `label`)  the songs a play button started, in list order, with a name ("All songs", "Peach Prism")
 *   Now (`current`)           the song playing (stays on the bar when the list ends: `ended`)
 *   Added by you (`upNext`)   Play next / Add to queue; always played first, used up as they start
 *   Left (`remaining`)        List songs still to play this round, in play order (the card's "Next from ...")
 *   Played (`history`)        songs heard before Now, newest last; Previous walks it. `forward` holds the songs
 *                             Previous walked back over, so Next replays them before Added by you and Left
 *   `roundPlayed`             List songs started this round (a song plays at most once per round from the List)
 *   Removed (`removed`)       List songs taken out by the user: out for as long as this List plays (D3-B)
 *   Skipped (`skipped`)       List songs jumped over (or missing files): out of this round only
 *
 * Shuffle on/off reorders only Left (D5-A). Repeat all plays every List song (minus Removed) once per round; the next
 * round's order is decided before the wrap (`nextRound`) with a spacing guard, and the card shows it. Repeat one stays
 * on after Next / Previous / a jump (D2-A).
 */
export type RepeatMode = 'off' | 'all' | 'one';
export type QueueItem = { id: string }; // the library's trackId (folderId\0fileKey)
/** Where the List came from: "Update the mix" is offered only for 'filters' and 'playlist' (D1-C). 'radio' (M5): a
 * song radio, topped up by `extendList`. */
export type ListOrigin = 'all' | 'filters' | 'playlist' | 'search' | 'artist' | 'radio' | 'other';

export type QueueState = {
  v: 2;
  source: string[];
  label: string;
  origin: ListOrigin;
  current: string | null;
  remaining: string[];
  upNext: string[];
  history: string[];
  forward: string[];
  roundPlayed: string[];
  removed: string[];
  skipped: string[];
  round: number;
  shuffle: boolean;
  repeat: RepeatMode;
  /** Seed for deterministic shuffles (tests, and a reload drawing the same next round). */
  seed: number;
  /** The list ran out with repeat off: Now stays on the bar, paused at its end; Play starts the List again. */
  ended: boolean;
};

export const DEFAULT_LABEL = 'This list';
const HISTORY_CAP = 300;

export const emptyQueue = (): QueueState => ({
  v: 2, source: [], label: DEFAULT_LABEL, origin: 'other', current: null, remaining: [], upNext: [], history: [], forward: [],
  roundPlayed: [], removed: [], skipped: [], round: 1, shuffle: false, repeat: 'off', seed: 1, ended: false,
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

const sameOrder = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const uniq = (ids: readonly string[]) => [...new Set(ids)];
const without = (ids: readonly string[], drop: ReadonlySet<string> | string) =>
  typeof drop === 'string' ? ids.filter((x) => x !== drop) : ids.filter((x) => !drop.has(x));
/** Drop the first copy of `id` (Added by you may hold a song twice on purpose). */
function dropFirst(ids: readonly string[], id: string): string[] {
  const i = ids.indexOf(id);
  return i < 0 ? [...ids] : [...ids.slice(0, i), ...ids.slice(i + 1)];
}
const pushHistory = (h: readonly string[], ...ids: (string | null)[]) => {
  const out = [...h, ...ids.filter((x): x is string => x !== null)];
  return out.length > HISTORY_CAP ? out.slice(-HISTORY_CAP) : out;
};
function sortByList(ids: readonly string[], source: readonly string[]): string[] {
  const at = new Map(source.map((id, i) => [id, i]));
  return [...ids].sort((a, b) => (at.get(a) ?? 1e9) - (at.get(b) ?? 1e9));
}
/** A new random order of `ids`; with 3+ songs it always differs from `before` (C1). */
function reshuffle(ids: readonly string[], seed: number, before: readonly string[] = ids): { order: string[]; seed: number } {
  for (let t = 0; t < 32; t++) {
    const order = shuffleIds(ids, seed + t);
    if (ids.length < 3 || !sameOrder(order, before)) return { order, seed: seed + t };
  }
  return { order: [...before.slice(1), before[0]], seed };
}
const roundSeed = (seed: number, round: number) => (Math.imul(seed, 2654435761) + Math.imul(round, 40503) + 1) >>> 0;

/* ---------------- rounds ---------------- */

/** The songs one round plays: every List song minus Removed (D3-B). */
export const roundSongs = (q: QueueState) => without(q.source, new Set(q.removed));

/** Spacing at the join: k = max(1, min(floor(n / 3), 10)). */
export const spacingK = (n: number) => Math.max(1, Math.min(Math.floor(n / 3), 10));

/**
 * The next round's order (D2), decided before the wrap so the card can show it. Deterministic from the seed, the round
 * number, the round's songs and the ending round's tail: walking with Previous/Next never redraws it.
 * Shuffled: none of the last k songs of the ending round is among the first k of the next, and with 3+ songs the order
 * differs from the ending round's. In order: list order from the top.
 */
export function nextRound(q: QueueState): string[] {
  const set = roundSongs(q);
  if (!q.shuffle || set.length < 2) return set;
  const k = spacingK(set.length);
  const ending = endingRound(q);
  const inSet = new Set(set);
  // The song heard just before the wrap (it may be a replay or an Added copy of a song already played this round):
  // it must never open the next round, or it plays twice in a row.
  const last = lastBeforeWrap(q);
  const tailIds = ending.slice(-k);
  if (last !== null && inSet.has(last) && !tailIds.includes(last)) {
    tailIds.push(last);
    // Keep enough songs outside the tail to fill the head (only bites for 2 songs: the last heard one wins).
    while (tailIds.length > 1 && set.filter((x) => !tailIds.includes(x)).length < k) tailIds.shift();
  }
  const tail = new Set(tailIds);
  const guard = (order: string[]) => {
    const head: string[] = [];
    const rest: string[] = [];
    for (const id of order) (head.length < k && !tail.has(id) ? head : rest).push(id);
    return [...head, ...rest];
  };
  const seed = roundSeed(q.seed, q.round);
  let order = guard(shuffleIds(set, seed));
  for (let t = 1; t < 32 && set.length >= 3 && sameOrder(order, ending); t++) order = guard(shuffleIds(set, seed + t));
  // Never the ending round again (C1/D2): with 3+ songs the first k songs and the last k never overlap, so swapping
  // the first two keeps the spacing guard.
  if (set.length >= 3 && sameOrder(order, ending)) order = [order[1], order[0], ...order.slice(2)];
  return order;
}

/**
 * The ending round as it will stand at the wrap: `roundPlayed`, then the List songs Added by you will start (each
 * counts once, E5), then Left. The preview is drawn from this, so playing Added songs never redraws it (I4).
 */
function endingRound(q: QueueState): string[] {
  const src = new Set(q.source);
  const out = [...q.roundPlayed];
  const seen = new Set(out);
  for (const id of [...q.upNext, ...q.remaining]) {
    if (src.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** The last song that plays before the wrap: the end of (Now, replays, Added by you, Left). Stable while Next walks. */
function lastBeforeWrap(q: QueueState): string | null {
  const rows = queueRows(q).filter((r) => !r.dup);
  return rows.length ? rows[rows.length - 1].id : q.current;
}

/** Count a song as started: a List song not yet played this round joins `roundPlayed` and leaves Left (I2, E5). */
function started(q: QueueState, id: string): QueueState {
  if (!q.source.includes(id) || q.roundPlayed.includes(id)) return { ...q, current: id };
  return { ...q, current: id, roundPlayed: [...q.roundPlayed, id], remaining: without(q.remaining, id) };
}

/* ---------------- starting a List ---------------- */

export type StartOpts = {
  label?: string;
  origin?: ListOrigin;
  /** Whether something is audibly playing now (D4: a one-song search tap then queues instead). */
  playing?: boolean;
};

/** A new List: Played, Removed and Skipped start empty; Added by you, shuffle and repeat are kept. */
function freshList(q: QueueState, source: string[], o: StartOpts, seed: number): QueueState {
  return {
    ...q, source, label: o.label ?? DEFAULT_LABEL, origin: o.origin ?? 'other', seed,
    history: [], forward: [], roundPlayed: [], removed: [], skipped: [], round: 1, ended: false,
  };
}

/** "The same list": the same label and the same song ids in the same order as the playing List (B3). */
export const isSameList = (q: QueueState, ids: readonly string[], label = DEFAULT_LABEL) =>
  q.current !== null && q.label === label && sameOrder(q.source, uniq(ids));

/**
 * D4 ("queue after the current song, user can skip to it"): tapping the only song of a one-song search result
 * while a different song is playing puts it FIRST in Added by you instead of cutting the playing song.
 */
export function isQueueTap(q: QueueState, ids: readonly string[], o: StartOpts = {}): boolean {
  const list = uniq(ids);
  return o.origin === 'search' && list.length === 1 && !!o.playing && q.current !== null && !q.ended && !isSameList(q, list, o.label);
}

/** Play pill (B1, shuffle off: from the top) or Shuffle pill (B2, shuffle on: a random song first). Always a new start. */
export function playAll(q: QueueState, ids: readonly string[], o: StartOpts & { shuffle: boolean }, seed = q.seed + 1): QueueState {
  const source = uniq(ids);
  if (!source.length) return q;
  const order = o.shuffle ? shuffleIds(source, seed) : source;
  const base = freshList({ ...q, shuffle: o.shuffle }, source, o, seed);
  return { ...base, current: order[0], remaining: order.slice(1), roundPlayed: [order[0]] };
}

/** Tap song `start` of a list on screen (B3, plus D4). */
export function playFrom(q: QueueState, ids: readonly string[], start: number, seed = q.seed + 1, o: StartOpts = {}): QueueState {
  const id = ids[start];
  if (id === undefined) return q;
  const source = uniq(ids);
  const label = o.label ?? DEFAULT_LABEL;
  if (isQueueTap(q, source, o)) return id === q.current ? q : addUpNext(q, [id], true);
  if (isSameList(q, source, label)) {
    const history = pushHistory(q.history, q.current);
    if (q.shuffle) {
      // Same list, shuffled: S plays now, the rest of Left keeps its order (Mira S15).
      return started({ ...q, history, forward: [], ended: false, origin: o.origin ?? q.origin }, id);
    }
    // Same list, in order: a new start at S that keeps Played (so Previous still works) and Removed.
    const removed = new Set(q.removed);
    const after = source.slice(source.indexOf(id) + 1).filter((x) => !removed.has(x));
    return { ...q, history, forward: [], current: id, remaining: after, roundPlayed: [id], skipped: [], round: 1, ended: false, seed };
  }
  const base = freshList(q, source, { ...o, label }, seed);
  const remaining = q.shuffle ? shuffleIds(without(source, id), seed) : source.slice(source.indexOf(id) + 1);
  return { ...base, current: id, remaining, roundPlayed: [id] };
}

/**
 * D1-C "Update the mix": List = the shown songs with the new label. Now keeps playing, Played and the round are kept.
 * Left = (Left that still matches) + new songs not played this round: at random spots when shuffled, at their list
 * position when in order (only after Now; earlier ones wait for the next round). Removed/Skipped are kept for songs
 * still in the List. The next round is redrawn under the spacing guard by `nextRound`.
 */
export function updateMix(q: QueueState, ids: readonly string[], o: StartOpts = {}, seed = q.seed + 1): QueueState {
  const source = uniq(ids);
  const inNew = new Set(source);
  const oldSrc = new Set(q.source);
  const played = new Set(q.roundPlayed);
  const removed = q.removed.filter((x) => inNew.has(x));
  const fresh = source.filter((x) => !oldSrc.has(x) && !played.has(x) && x !== q.current);
  let remaining: string[];
  if (q.shuffle) {
    remaining = q.remaining.filter((x) => inNew.has(x));
    const r = rng(seed);
    for (const id of fresh) remaining.splice(Math.floor(r() * (remaining.length + 1)), 0, id);
  } else {
    const keep = new Set(q.remaining.filter((x) => inNew.has(x)));
    const freshSet = new Set(fresh);
    const nowAt = q.current ? source.indexOf(q.current) : -1;
    remaining = source.filter((x, i) => keep.has(x) || (freshSet.has(x) && (nowAt < 0 || i > nowAt)));
  }
  return {
    ...q, source, label: o.label ?? q.label, origin: o.origin ?? q.origin, remaining, removed, skipped: q.skipped.filter((x) => inNew.has(x)), seed,
  };
}

/** Play again from a stopped end (D1 of the spec): Added by you first, else the List as round 1. Removed is kept. */
export function playAgain(q: QueueState, seed = q.seed + 1): QueueState {
  if (!q.ended) return q;
  if (q.upNext.length || q.forward.length) return next(q, false);
  const set = roundSongs(q);
  // M11a: after "Clear queue" the List is empty and Now ended: Play plays Now again (a new object, so it reloads).
  if (!set.length) return !q.source.length && q.current ? { ...q, ended: false } : q;
  // Shuffled: a new order under the same spacing guard as a wrap, so the song that just ended never opens it.
  const order = q.shuffle ? nextRound({ ...q, seed }) : set;
  return {
    ...q, history: pushHistory(q.history, q.current), forward: [], current: order[0], remaining: order.slice(1), roundPlayed: [order[0]],
    skipped: [], round: 1, ended: false, seed,
  };
}

/* ---------------- toggles ---------------- */

/**
 * One copy in the queue (M11 WP5 + ANSWERS-2026-12-19 D6 C, 2026-12-19: one copy for everyone, the user's own adds
 * included; it overrides the earlier default "the queue is not covered" and J3's deliberate double add).
 * `oneCopy: false` = the queue as it was before (a second add is a second copy; a List song also in Added by you shows
 * dimmed). One switch.
 */
export const queueRules = { oneCopy: true };

/**
 * Play next (`playNext`: top of Added by you) / Add to queue (end of Added by you).
 * One copy (default): a song already waiting MOVES instead of gaining a copy (D6 dry run: "find the key -> remove it
 * there -> insert at Added by you"). It leaves where it was (Added by you, Left, or the replays after Previous) and
 * goes to the top or the end of Added by you. Leaving Left this way is G4's promote: out of Left for this round only
 * (not Removed). The playing song (Now) is already in the queue: adding it changes nothing, unless the list has ended.
 */
export function addUpNext(q: QueueState, ids: string[], playNext: boolean, oneCopy = queueRules.oneCopy): QueueState {
  if (!oneCopy) return { ...q, upNext: playNext ? [...ids, ...q.upNext] : [...q.upNext, ...ids] };
  const add = uniq(ids).filter((x) => q.ended || x !== q.current);
  if (!add.length) return q;
  const drop = new Set(add);
  const upNext = without(q.upNext, drop);
  return { ...q, upNext: playNext ? [...add, ...upNext] : [...upNext, ...add], remaining: without(q.remaining, drop), forward: without(q.forward, drop) };
}

/** What an add would do, for the toast: songs that moved (already waiting), the playing one (nothing to do), the new. */
export function addOutcome(q: QueueState, ids: readonly string[], oneCopy = queueRules.oneCopy): { added: string[]; moved: string[]; playing: string[] } {
  const out = { added: [] as string[], moved: [] as string[], playing: [] as string[] };
  const waiting = new Set([...q.upNext, ...q.remaining, ...q.forward]);
  for (const id of uniq(ids)) {
    if (oneCopy && !q.ended && id === q.current) out.playing.push(id);
    else if (oneCopy && waiting.has(id)) out.moved.push(id);
    else out.added.push(id);
  }
  return out;
}

/** C1-C6: On = a new random order of Left (different from the one shown when 3+); Off = Left in list order. Never
 * changes which songs are in Left, Now, Added by you, Played, Removed or the round. */
export function setShuffle(q: QueueState, on: boolean, seed = q.seed + 1): QueueState {
  if (on === q.shuffle) return q;
  if (q.ended || q.remaining.length < 2) return { ...q, shuffle: on, seed };
  if (on) {
    const r = reshuffle(q.remaining, seed);
    return { ...q, shuffle: true, seed: r.seed, remaining: r.order };
  }
  return { ...q, shuffle: false, seed, remaining: sortByList(q.remaining, q.source) };
}

export const setRepeat = (q: QueueState, repeat: RepeatMode): QueueState => ({ ...q, repeat });

/* ---------------- moving ---------------- */

/**
 * Advance. `auto` = the song ended by itself (Repeat one replays only then; a Next press moves on and Repeat one
 * stays on, D2-A). Order: songs walked back over, Added by you, Left, then the next round (Repeat all) or the end.
 * At the end `ended` is set and Now stays (RP-6).
 */
export function next(q: QueueState, auto: boolean): QueueState {
  if (auto && q.repeat === 'one' && q.current && !q.ended) return q;
  if (q.ended && !q.forward.length && !q.upNext.length) return q;
  const base: QueueState = { ...q, history: pushHistory(q.history, q.current), ended: false };
  if (q.forward.length) return { ...base, current: q.forward[0], forward: q.forward.slice(1) };
  if (q.upNext.length) return started({ ...base, upNext: q.upNext.slice(1) }, q.upNext[0]);
  if (q.remaining.length) return started(base, q.remaining[0]);
  if (q.repeat === 'all') {
    const order = nextRound(q);
    if (order.length) return { ...base, round: q.round + 1, current: order[0], remaining: order.slice(1), roundPlayed: [order[0]], skipped: [] };
  }
  return { ...q, ended: true };
}

/**
 * Previous (F): after 3 s it restarts the song. Within 3 s it goes back through what was heard (Next then walks
 * forward again, then continues with Added by you and Left exactly as they were). With nothing heard yet and shuffle
 * off, the List song above Now plays and Now goes back to the head of Left (F4). Otherwise it restarts.
 */
export function previous(q: QueueState, positionSec: number): { state: QueueState; restart: boolean } {
  if (positionSec > 3 || !q.current) return { state: q, restart: true };
  if (q.history.length) {
    const back = q.history[q.history.length - 1];
    return { state: { ...q, history: q.history.slice(0, -1), forward: [q.current, ...q.forward], current: back, ended: false }, restart: false };
  }
  const at = q.source.indexOf(q.current);
  if (!q.shuffle && at > 0) {
    const removed = new Set(q.removed);
    const above = q.source.slice(0, at).reverse().find((x) => !removed.has(x));
    if (above) {
      const cur = q.current;
      return {
        state: {
          // A removed Now (G3 on the playing song) does not come back to Left (D3-B).
          ...q, current: above, remaining: [...(removed.has(cur) ? [] : [cur]), ...without(q.remaining, new Set([above, cur]))], ended: false,
          forward: without(q.forward, above),
          roundPlayed: [above, ...q.roundPlayed.filter((x) => x !== cur && x !== above)], skipped: without(q.skipped, cur),
        },
        restart: false,
      };
    }
  }
  return { state: q, restart: true };
}

/* ---------------- what the card shows ---------------- */

export type RowKind = 'forward' | 'added' | 'left';
/** One upcoming row. `dup`: a Left song that is also waiting in Added by you (shown dimmed; it won't play twice). */
export type QueueRow = { kind: RowKind; id: string; i: number; dup: boolean };

/**
 * Every upcoming row, in card order: songs to replay (after Previous), Added by you, Left. Edits index this list.
 * One copy (queueRules): a Left song that is also in Added by you (a new List started while it waited there) is left
 * out, so the card shows each song once; it plays once from Added by you. With the switch off it shows dimmed (`dup`).
 */
export function queueRows(q: QueueState, oneCopy = queueRules.oneCopy): QueueRow[] {
  const added = new Set(q.upNext);
  const rows: QueueRow[] = [
    ...q.forward.map((id, i) => ({ kind: 'forward' as const, id, i, dup: false })),
    ...q.upNext.map((id, i) => ({ kind: 'added' as const, id, i, dup: false })),
    ...q.remaining.map((id, i) => ({ kind: 'left' as const, id, i, dup: added.has(id) })),
  ];
  return oneCopy ? rows.filter((r) => !r.dup) : rows;
}

/** What plays after Now, in order (dimmed duplicates left out), without changing the queue. */
export function upcoming(q: QueueState, limit = 20): string[] {
  return queueRows(q)
    .filter((r) => !r.dup)
    .slice(0, limit)
    .map((r) => r.id);
}

/**
 * What plays next for the bar's fan: the card's rows, then (Repeat all) the next round, so the last song of a round
 * never shows an empty queue while a whole round is about to play (I4).
 */
export function comingUp(q: QueueState, limit = 20): string[] {
  const rows = upcoming(q, limit);
  if (q.ended || q.repeat !== 'all' || rows.length >= limit) return rows;
  return [...rows, ...nextRound(q)].slice(0, limit);
}

export type QueueEnd =
  | { kind: 'stops' }
  | { kind: 'one' }
  | { kind: 'loop1' }
  | { kind: 'round'; round: number; shuffled: boolean; ids: string[] };

export type QueueView = {
  label: string;
  origin: ListOrigin;
  current: string | null;
  ended: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  round: number;
  forward: QueueRow[];
  added: QueueRow[];
  left: QueueRow[];
  /** Songs in one round (the List minus Removed). */
  listSize: number;
  /** Rows that will play before the end line (duplicates not counted). */
  upNextCount: number;
  removed: string[];
  end: QueueEnd;
};

/** The queue card's model (H6): sections, counts and the end line. */
export function queueView(q: QueueState): QueueView {
  const rows = queueRows(q);
  const listSize = roundSongs(q).length;
  const end: QueueEnd =
    q.repeat === 'one' && q.current && !q.ended
      ? { kind: 'one' }
      : q.repeat === 'all' && listSize > 0
        ? listSize === 1
          ? { kind: 'loop1' }
          : { kind: 'round', round: q.round + 1, shuffled: q.shuffle, ids: nextRound(q) }
        : { kind: 'stops' };
  return {
    label: q.label, origin: q.origin, current: q.current, ended: q.ended, shuffle: q.shuffle, repeat: q.repeat, round: q.round,
    forward: rows.filter((r) => r.kind === 'forward'), added: rows.filter((r) => r.kind === 'added'), left: rows.filter((r) => r.kind === 'left'),
    listSize, upNextCount: rows.filter((r) => !r.dup).length, removed: q.removed, end,
  };
}

/* ---------------- queue card edits (G) ---------------- */

/** Remove the k-th row: an Added row is gone; a Left row goes to Removed (D3-B); a replay row is dropped. */
export function removeUpcoming(q: QueueState, k: number): QueueState {
  const r = queueRows(q)[k];
  if (!r) return q;
  if (r.kind === 'forward') return { ...q, forward: q.forward.filter((_, i) => i !== r.i) };
  if (r.kind === 'added') return { ...q, upNext: q.upNext.filter((_, i) => i !== r.i) };
  return { ...q, remaining: q.remaining.filter((_, i) => i !== r.i), removed: uniq([...q.removed, r.id]) };
}

/** G3: remove a next-round preview row (index into `nextRound(q)`): the same as removing a Left row. */
export function removeFromNextRound(q: QueueState, i: number): QueueState {
  const id = nextRound(q)[i];
  if (id === undefined) return q;
  return { ...q, remaining: without(q.remaining, id), removed: uniq([...q.removed, id]) };
}

/**
 * Bring back removed songs (all when `ids` is omitted). A song not yet played this round returns to Left: at its list
 * position when in order (unless it sits above where this round started), at a random spot when shuffled. Otherwise
 * it is back from the next round.
 */
export function bringBack(q: QueueState, ids?: readonly string[], seed = q.seed + 1): QueueState {
  const back = (ids ?? q.removed).filter((x) => q.removed.includes(x));
  if (!back.length) return q;
  const removed = q.removed.filter((x) => !back.includes(x));
  // Played or Skipped this round: back from the next round (a skipped song is out of this round, G6).
  const played = new Set([...q.roundPlayed, ...q.skipped]);
  const at = new Map(q.source.map((id, i) => [id, i]));
  const startAt = q.roundPlayed.length ? (at.get(q.roundPlayed[0]) ?? -1) : -1;
  let remaining = [...q.remaining];
  const r = rng(seed);
  for (const id of back) {
    if (played.has(id) || id === q.current || remaining.includes(id)) continue;
    if (q.shuffle) remaining.splice(Math.floor(r() * (remaining.length + 1)), 0, id);
    else if ((at.get(id) ?? -1) > startAt) {
      const p = remaining.findIndex((x) => (at.get(x) ?? 1e9) > (at.get(id) ?? 0));
      remaining = p < 0 ? [...remaining, id] : [...remaining.slice(0, p), id, ...remaining.slice(p)];
    }
  }
  return { ...q, removed, remaining, seed };
}

/** G4: move the k-th row to the top of Added by you. A Left row leaves Left for this round only (not Removed). */
export function promoteUpcoming(q: QueueState, k: number): QueueState {
  const r = queueRows(q)[k];
  if (!r || k === 0 || r.kind === 'forward') return q;
  if (r.kind === 'added') return { ...q, upNext: [r.id, ...q.upNext.filter((_, i) => i !== r.i)] };
  // A dimmed Left row (also Added by you): move its Added copy to the top; never a second copy (J4).
  return { ...q, remaining: q.remaining.filter((_, i) => i !== r.i), upNext: [r.id, ...dropFirst(q.upNext, r.id)] };
}

/**
 * M12 WP4 (P8 reorder, a guest's "move up / down"): move the k-th row `by` places inside its own part (replays, Added
 * by you, or Left), clamped at the part's ends. Nothing else changes (no song joins or leaves any part).
 */
export function moveUpcoming(q: QueueState, k: number, by: number): QueueState {
  const r = queueRows(q)[k];
  if (!r || !by) return q;
  const field = r.kind === 'forward' ? 'forward' : r.kind === 'added' ? 'upNext' : 'remaining';
  const list = [...q[field]];
  const to = Math.max(0, Math.min(list.length - 1, r.i + by));
  if (to === r.i) return q;
  list.splice(r.i, 1);
  list.splice(to, 0, r.id);
  return { ...q, [field]: list };
}

/**
 * Jump to the k-th row (G5, G6). An Added row plays now and every other Added row stays. A Left row plays now and the
 * Left rows above it go to Skipped (out of this round; `unskip` undoes it); Added rows are kept and play next.
 */
export function jumpToUpcoming(q: QueueState, k: number): QueueState {
  const r = queueRows(q)[k];
  if (!r) return q;
  const history = pushHistory(q.history, q.current);
  if (r.kind === 'forward') {
    return { ...q, history: pushHistory(history, ...q.forward.slice(0, r.i)), current: r.id, forward: q.forward.slice(r.i + 1), ended: false };
  }
  if (r.kind === 'added') return started({ ...q, history, upNext: q.upNext.filter((_, i) => i !== r.i), ended: false }, r.id);
  const jumped = q.remaining.slice(0, r.i);
  return started({ ...q, history, remaining: q.remaining.slice(r.i), skipped: uniq([...q.skipped, ...jumped]), ended: false }, r.id);
}

/** Undo a jump: the skipped songs go back to the head of Left, in the order given. */
export function unskip(q: QueueState, ids: readonly string[]): QueueState {
  // A song removed since the jump stays Removed (D3-B): Undo of the jump must not bring it back.
  const back = ids.filter((x) => q.skipped.includes(x) && !q.removed.includes(x) && !q.roundPlayed.includes(x) && x !== q.current && !q.remaining.includes(x));
  if (!back.length) return q;
  return { ...q, skipped: q.skipped.filter((x) => !back.includes(x)), remaining: [...back, ...q.remaining] };
}

export const clearUpNext = (q: QueueState): QueueState => ({ ...q, upNext: [] });

/**
 * M11a "Clear queue" (2026-12-19: "give a start new session option or a clear queue that does the same thing"): the
 * playing song keeps playing (Now and Played stay); everything after it goes: Added by you, the replays after Previous,
 * and the List (so the next round, Removed and Skipped go too). When Now ends the queue ends; Play then plays Now again.
 * The List's name is kept ("Playing from" still says where the song came from); a radio stops topping up (origin
 * 'other'). Nothing to clear: unchanged. Undo = put the state before back (the player does that).
 */
export function clearQueue(q: QueueState): QueueState {
  if (!q.source.length && !q.upNext.length && !q.forward.length && !q.remaining.length) return q;
  return { ...q, source: [], origin: 'other', remaining: [], upNext: [], forward: [], roundPlayed: [], removed: [], skipped: [], round: 1 };
}

/** M11 WP1 "Rest of the queue": Now, then every upcoming row in card order (replays, Added by you, Left), each once. */
export function restOfQueue(q: QueueState): string[] {
  return uniq([...(q.current ? [q.current] : []), ...queueRows(q).filter((r) => !r.dup).map((r) => r.id)]);
}

/**
 * M5 song radio: add songs to the END of the List and of Left. Nothing else changes: Now, Added by you, Played, the
 * order of Left, Removed and Skipped stay exactly as they are. Songs already in the List (or taken out by the user)
 * are not added again. A list that already ended stays ended (the radio tops up before that).
 */
export function extendList(q: QueueState, ids: readonly string[]): QueueState {
  const have = new Set(q.source);
  const add = uniq(ids).filter((x) => !have.has(x));
  if (!add.length) return q;
  return { ...q, source: [...q.source, ...add], remaining: q.ended ? q.remaining : [...q.remaining, ...add] };
}

/**
 * M8 chat "replace the queue": the playing song keeps playing and everything after it becomes `ids`, as a new List
 * named `label` (Now first, so Previous and the round still make sense). Added by you, the replays after Previous,
 * Removed and Skipped are cleared; Played (history) is kept. Shuffle on: `ids` play in the order given (the caller
 * already chose it). Nothing playing: unchanged (the caller starts a List instead).
 */
export function replaceUpcoming(q: QueueState, ids: readonly string[], o: StartOpts = {}): QueueState {
  if (!q.current) return q;
  const rest = uniq(ids).filter((x) => x !== q.current);
  return {
    ...q, source: [q.current, ...rest], label: o.label ?? DEFAULT_LABEL, origin: o.origin ?? 'other', remaining: rest, upNext: [], forward: [],
    roundPlayed: [q.current], removed: [], skipped: [], round: 1, ended: false,
  };
}

/**
 * A song whose file can't be found (I3, I4): it goes to Skipped (never Removed) and out of Added by you; if it is Now,
 * the queue moves on without counting it as heard. When nothing is left, `ended` is set with the missing song as Now.
 */
export function skipMissing(q: QueueState, id: string): QueueState {
  const base: QueueState = {
    ...q, skipped: q.source.includes(id) ? uniq([...q.skipped, id]) : q.skipped, remaining: without(q.remaining, id),
    upNext: q.current === id ? q.upNext : dropFirst(q.upNext, id), forward: without(q.forward, id),
  };
  if (q.current !== id) return base;
  const n = next({ ...base, current: null, ended: false }, false);
  return n.current ? n : { ...base, ended: true };
}

/* ---------------- saved state ---------------- */

const ORIGINS: readonly ListOrigin[] = ['all', 'filters', 'playlist', 'search', 'artist', 'radio', 'other'];
const strs = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []);

/**
 * Load a saved queue of any version. v1 (`order` + `pos` + `currentFromUpNext`) becomes Left = the songs after the
 * cursor and Played = the songs before it; anything malformed falls back to an empty queue.
 */
export function migrateQueue(raw: unknown): QueueState {
  const e = emptyQueue();
  if (!raw || typeof raw !== 'object') return e;
  const r = raw as Record<string, unknown>;
  const repeat: RepeatMode = r.repeat === 'all' || r.repeat === 'one' ? r.repeat : 'off';
  const shuffle = r.shuffle === true;
  const seed = typeof r.seed === 'number' && Number.isFinite(r.seed) ? r.seed : 1;
  const current = typeof r.current === 'string' ? r.current : null;
  const source = uniq(strs(r.source));
  if (r.v === 2) {
    return {
      ...e, source, current, shuffle, repeat, seed,
      label: typeof r.label === 'string' && r.label ? r.label : DEFAULT_LABEL,
      origin: ORIGINS.includes(r.origin as ListOrigin) ? (r.origin as ListOrigin) : 'other',
      remaining: strs(r.remaining), upNext: strs(r.upNext), history: strs(r.history).slice(-HISTORY_CAP), forward: strs(r.forward),
      roundPlayed: strs(r.roundPlayed), removed: strs(r.removed), skipped: strs(r.skipped),
      round: typeof r.round === 'number' && r.round >= 1 ? Math.floor(r.round) : 1, ended: r.ended === true && current !== null,
    };
  }
  // v1
  const order = Array.isArray(r.order) ? r.order.filter((n): n is number => Number.isInteger(n) && n >= 0 && n < source.length) : source.map((_, i) => i);
  const ids = uniq(order.map((i) => source[i]));
  const pos = typeof r.pos === 'number' && Number.isInteger(r.pos) ? r.pos : -1;
  const fromUp = r.currentFromUpNext === true;
  const heard = pos >= 0 ? ids.slice(0, Math.min(pos + (fromUp ? 1 : 0), ids.length)) : [];
  const remaining = without(ids.slice(Math.max(pos + 1, 0)), current ?? '');
  return {
    ...e, source, current, shuffle, repeat, seed, label: source.length ? 'Your last list' : DEFAULT_LABEL,
    remaining: current ? remaining : [], upNext: strs(r.upNext), history: heard.slice(-HISTORY_CAP),
    roundPlayed: current && source.includes(current) && !heard.includes(current) ? [...heard, current] : heard,
  };
}
