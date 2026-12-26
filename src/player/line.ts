/**
 * One line of songs with a pointer: the songs before it, the playing one, the songs after it. This device's own queue
 * (queue.ts) and the remote queue (together/library/sync.ts) are both this, so they follow the same rules.
 *
 *   items[0 .. index-1]   previous songs       items[index]   the playing one (-1: none yet)
 *   items[index+1 ..]     future songs: the ones marked `next` ("Play next") first, then everything else
 *
 * - A song is in the line once: adding one that is there already moves it, also when it was played before.
 * - `at` is its place with shuffle off. Play now and Play next do not change it (they are for this round); adding, and a
 *   drag with shuffle off, do.
 * - A new round is the whole line again, songs that were added included.
 * Pure: no player, no screen; every function gives a new line and leaves the old one alone.
 */
export type LineItem = { id: string; at: number; /** Waits in Play next. */ next?: true };
export type Line<I extends LineItem> = { items: readonly I[]; index: number };
/** Where dragged songs go: right behind `after` (null: right behind the playing one), in Play next or not. */
export type Spot = { after: string | null; next: boolean };

const flag = <I extends LineItem>(x: I, on: boolean): I => {
  if (!!x.next === on) return x;
  const { next: _, ...rest } = x;
  return (on ? { ...rest, next: true } : rest) as I;
};
/** Places as whole numbers again (0, 1, 2 …), the order unchanged. */
export function ranks<I extends LineItem>(items: readonly I[]): I[] {
  const at = new Map([...items].sort((a, b) => a.at - b.at).map((x, k) => [x.id, k]));
  return items.map((x) => (x.at === at.get(x.id) ? x : { ...x, at: at.get(x.id)! }));
}
const byPlace = <I extends LineItem>(items: readonly I[]): I[] => [...items].sort((a, b) => a.at - b.at);
const once = <I extends LineItem>(items: readonly I[]): I[] => {
  const seen = new Set<string>();
  return items.filter((x) => !seen.has(x.id) && seen.add(x.id));
};

export const nowOf = <I extends LineItem>(l: Line<I>): I | undefined => l.items[l.index];
export const waits = <I extends LineItem>(l: Line<I>): readonly I[] => l.items.slice(l.index + 1);
/** How many songs wait in Play next. */
export function nextLen<I extends LineItem>(l: Line<I>): number {
  let n = 0;
  while (l.items[l.index + 1 + n]?.next) n++;
  return n;
}
/** `prev`, the playing song and what waits, put together again. */
const join = <I extends LineItem>(prev: readonly I[], now: I | undefined, next: readonly I[], rest: readonly I[]): Line<I> => ({
  items: ranks([...prev.map((x) => flag(x, false)), ...(now ? [flag(now, false)] : []), ...next.map((x) => flag(x, true)), ...rest.map((x) => flag(x, false))]),
  index: now ? prev.length : prev.length - 1,
});
function parts<I extends LineItem>(l: Line<I>, without: ReadonlySet<string> = new Set()) {
  const n = nextLen(l);
  const out = (x: I) => !without.has(x.id);
  const w = waits(l);
  return { prev: l.items.slice(0, Math.max(0, l.index)).filter(out), now: nowOf(l), next: w.slice(0, n).filter(out), rest: w.slice(n).filter(out) };
}

/** A new line of these songs, in this order, with the pointer on `i`. */
export function lineOf<I extends LineItem>(items: readonly I[], i: number): Line<I> {
  const list = once(items).map((x, at) => flag(at === x.at ? x : { ...x, at }, false));
  return { items: list, index: Math.min(i, list.length - 1) };
}

/** Songs into Play next (behind what waits there) or to the very end. The playing song stays where it is. */
export function add<I extends LineItem>(l: Line<I>, songs: readonly I[], where: 'next' | 'end'): Line<I> {
  const now = nowOf(l);
  const come = once(songs).filter((x) => x.id !== now?.id);
  if (!come.length) return l;
  const old = new Map(l.items.map((x) => [x.id, x]));
  const p = parts(l, new Set(come.map((x) => x.id)));
  if (where === 'end') {
    const top = Math.max(-1, ...l.items.map((x) => x.at));
    return join(p.prev, p.now, p.next, [...p.rest, ...come.map((x, k) => ({ ...x, at: top + 1 + k }))]);
  }
  const from = (p.next.at(-1) ?? now)?.at ?? -1;
  return join(p.prev, p.now, [...p.next, ...come.map((x, k) => ({ ...x, at: old.get(x.id)?.at ?? from + (k + 1) / (come.length + 1) }))], p.rest);
}

/** One waiting song into Play next, behind the others there; one that is there already goes to the top. */
export function promote<I extends LineItem>(l: Line<I>, id: string): Line<I> {
  const x = l.items.find((y) => y.id === id);
  if (!x || x === nowOf(l)) return l;
  if (!x.next) return add(l, [x], 'next');
  const p = parts(l, new Set([id]));
  return join(p.prev, p.now, [x, ...p.next], p.rest);
}

/** This song plays now, right behind the one that did; everything else stays where it is. */
export function playNow<I extends LineItem>(l: Line<I>, song: I): Line<I> {
  const now = nowOf(l);
  if (song.id === now?.id) return l;
  const old = l.items.find((x) => x.id === song.id);
  const p = parts(l, new Set([song.id]));
  return join(now ? [...p.prev, now] : p.prev, { ...song, at: old?.at ?? (now?.at ?? -1) + 0.5 }, p.next, p.rest);
}

/** The pointer goes to a song of the line; the order stays. What waits in Play next still comes next. */
export function goTo<I extends LineItem>(l: Line<I>, id: string): Line<I> {
  const n = nextLen(l);
  const next = waits(l).slice(0, n).filter((x) => x.id !== id);
  const keep = new Set(next.map((x) => x.id));
  let rest = l.items.filter((x) => !keep.has(x.id));
  const it = rest.find((x) => x.id === id);
  if (it?.next) {
    // (it was moved up to Play next: its own place counts, so what follows is what the list shows after it)
    rest = rest.filter((x) => x !== it);
    const k = rest.findIndex((x) => x.at > it.at);
    rest.splice(k < 0 ? rest.length : k, 0, it);
  }
  const i = rest.findIndex((x) => x.id === id);
  return i < 0 ? l : join(rest.slice(0, i), rest[i], next, rest.slice(i + 1));
}
/** The pointer one song on or back. Going back, a song keeps its turn before the ones in Play next. */
export function step<I extends LineItem>(l: Line<I>, to: number): Line<I> {
  if (to < -1 || to >= l.items.length || to === l.index) return l;
  const inNext = to < l.index && nextLen(l) > 0;
  return { items: l.items.map((x, i) => flag(x, i > to && (!!x.next || (inNext && i <= l.index)))), index: to };
}

export function remove<I extends LineItem>(l: Line<I>, ids: readonly string[]): Line<I> {
  const now = nowOf(l);
  const out = new Set(ids.filter((x) => x !== now?.id));
  if (!l.items.some((x) => out.has(x.id))) return l;
  const p = parts(l, out);
  return join(p.prev, p.now, p.next, p.rest);
}

/** Waiting songs dragged to another spot, in the order they wait. `inOrder`: shuffle is off, so the new order is the
 *  one the next rounds keep. Null: the songs, or the one they should go behind, do not wait (any more). */
export function move<I extends LineItem>(l: Line<I>, ids: readonly string[], spot: Spot, inOrder: boolean): Line<I> | null {
  const want = new Set(ids);
  const mine = waits(l).filter((x) => want.has(x.id));
  if (!mine.length || (spot.after !== null && want.has(spot.after))) return null;
  const p = parts(l, new Set(mine.map((x) => x.id)));
  const all = [...p.next, ...p.rest];
  const k = spot.after === null ? 0 : all.findIndex((x) => x.id === spot.after) + 1;
  if (spot.after !== null && !k) return null;
  // (between two songs of Play next is Play next; behind a song that is not in it is not)
  const next = k < p.next.length || (k === p.next.length && spot.next);
  if (next) return join(p.prev, p.now, [...p.next.slice(0, k), ...mine, ...p.next.slice(k)], p.rest);
  const r = k - p.next.length;
  const behind = p.rest[r];
  const top = Math.max(-1, ...l.items.map((x) => x.at));
  const placed = !inOrder ? mine : mine.map((x, i) => ({ ...x, at: behind ? behind.at - 1 + (i + 1) / (mine.length + 1) : top + 1 + i }));
  return join(p.prev, p.now, p.next, [...p.rest.slice(0, r), ...placed, ...p.rest.slice(r)]);
}

const same = (a: readonly LineItem[], b: readonly LineItem[]) => a.length === b.length && a.every((x, i) => x.id === b[i].id);
/** `mix(songs, try)` = a random order of them. */
export type Mix = <T>(songs: readonly T[], attempt: number) => T[];
export const mixer = (random: () => number): Mix => (songs) => {
  const out = [...songs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

/** Shuffle on: what waits behind Play next in a new order. Off: back in its own order. */
export function shuffle<I extends LineItem>(l: Line<I>, on: boolean, mix: Mix): Line<I> {
  const from = l.index + 1 + nextLen(l);
  const rest = l.items.slice(from);
  if (rest.length < 2) return l;
  let order = on ? mix(rest, 0) : byPlace(rest);
  for (let t = 1; on && t < 32 && rest.length > 2 && same(order, rest); t++) order = mix(rest, t);
  return { items: [...l.items.slice(0, from), ...order], index: l.index };
}

/** Spacing where two rounds meet: the last k songs of one are not among the first k of the next. */
export const spacingK = (n: number) => Math.max(1, Math.min(Math.floor(n / 3), 10));
/** The next round: the whole line, in its own order, or shuffled with the spacing above and never the same order twice. */
export function round<I extends LineItem>(l: Line<I>, shuffled: boolean, mix: Mix): I[] {
  const songs = l.items.map((x) => flag(x, false));
  if (!shuffled || songs.length < 2) return byPlace(songs);
  const k = spacingK(songs.length);
  const tail = new Set(songs.slice(-k).map((x) => x.id));
  const spaced = (order: readonly I[]) => {
    const head: I[] = [];
    const rest: I[] = [];
    for (const x of order) (head.length < k && !tail.has(x.id) ? head : rest).push(x);
    return [...head, ...rest];
  };
  // (from the order of the places, so that the same draw gives the same round wherever the pointer is)
  const base = byPlace(songs);
  let order = spaced(mix(base, 0));
  for (let t = 1; t < 32 && songs.length > 2 && same(order, songs); t++) order = spaced(mix(base, t));
  return songs.length > 2 && same(order, songs) ? [order[1], order[0], ...order.slice(2)] : order;
}
