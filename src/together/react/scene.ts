import type { Seen } from './limits';
import type { Kind } from './protocol';

/** Which stamps are on the screen (pure; layer.ts draws them). */

/** One person's presses this close together are one stamp with a number. */
export const SAME_MS = 1200;
/** This many people with one stamp in BIG_MS: one large stamp for all of them, at most one in BIG_EVERY_MS. */
export const BIG_PEOPLE = 3;
export const BIG_MS = 1500;
export const BIG_EVERY_MS = 2000;

export type Stamp = { id: number; k: Kind; from: string; name: string; me: boolean; n: number; /** Large: who is in it. */ big: Set<string> | null; born: number; last: number };
export type Change = { add?: Stamp; grow?: Stamp; /** Leave now: part of a large one, or too many. */ gone: number[] };

/** Which stamps there are. The drawing says when one has left by itself (`left`). */
export function createScene(max: () => number) {
  let id = 0, lastBig = -Infinity;
  const here = new Map<number, Stamp>();
  let lately: (Seen & { t: number })[] = [];
  return {
    add(s: Seen, now: number): Change {
      lately = [...lately.filter((x) => now - x.t < BIG_MS), { ...s, t: now }];
      const same = lately.filter((x) => x.k === s.k), people = new Set(same.map((x) => x.from));
      const grow = (x: Stamp): Change => ((x.n += s.c), (x.last = now), x.big?.add(s.from), { grow: x, gone: [] });
      const big = [...here.values()].find((x) => x.big && x.k === s.k && now - x.last < BIG_MS);
      if (big) return grow(big);
      const makeBig = people.size >= BIG_PEOPLE && now - lastBig >= BIG_EVERY_MS;
      const mine = [...here.values()].filter((x) => !x.big && x.k === s.k && now - x.last < BIG_MS);
      if (!makeBig) {
        const one = mine.find((x) => x.from === s.from && now - x.last < SAME_MS);
        if (one) return grow(one);
      }
      const add: Stamp = { id: ++id, k: s.k, from: s.from, name: s.name, me: s.me, n: makeBig ? same.reduce((n, x) => n + x.c, 0) : s.c, big: makeBig ? people : null, born: now, last: now };
      if (makeBig) lastBig = now;
      const gone = makeBig ? mine.map((x) => x.id) : [];
      for (const g of gone) here.delete(g);
      here.set(add.id, add);
      for (const x of here.keys()) {
        if (here.size <= max()) break;
        here.delete(x);
        gone.push(x);
      }
      return { add, gone };
    },
    left: (x: number) => void here.delete(x),
    size: () => here.size,
  };
}

/** What a screen reader hears: "Maya and 2 others: heart, flame". */
export function spoken(l: readonly Seen[], word: (k: Kind) => string): string {
  const who = new Map(l.map((x) => [x.from, x.name])), n = who.size - 1;
  return l.length ? `${[...who.values()][0]}${n ? ` and ${n} ${n === 1 ? 'other' : 'others'}` : ''}: ${[...new Set(l.map((x) => word(x.k).toLowerCase()))].join(', ')}` : '';
}
