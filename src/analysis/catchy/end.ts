import type { SongAnalysis } from '../model';
import type { BarInputs } from './inputs';
import trees from './ends.json';

/**
 * Where a catchy part ends: of the bar lines 8 to 48 s after its start, the one that looks most like the end of a chorus
 * (small decision trees, taught with where the repeated lines of songs with timed lyrics stop). What they look at: how long
 * the part has been going on, in seconds and bars; the section it is in then; and how the 4 bars from there on differ from
 * the 4 before and from the part so far, in each of the numbers of inputs.ts.
 */
export type EndFacts = Pick<SongAnalysis, 'durationSec' | 'sections' | 'energy' | 'curveHz'> & { start: readonly number[] };
const LEAST = 8, MOST = 48;
type Trees = { base: number; names: string[]; trees: number[][][] };
const model = trees as unknown as Trees;

const meanOf = (x: ArrayLike<number>, a: number, b: number) => {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i];
  return b > a ? s / (b - a) : 0;
};

/** The lines to choose from and what the trees see at each (exported for the comparison with the study). */
export function endCues(f: BarInputs, s: EndFacts, from: number): { bar: number; x: number[] }[] {
  const { start, sections: secs, energy, curveHz: hz } = s, n = start.length, cols = model.names.map((k) => f[k]);
  const b0 = start.reduce((b, x, i) => (Math.abs(x - from) < Math.abs(start[b] - from) ? i : b), 0);
  const loud = (t0: number, t1: number) => meanOf(energy, Math.max(0, Math.trunc(t0 * hz)), Math.min(energy.length, Math.max(1, Math.trunc(t1 * hz))));
  const inside = (t: number) => secs.filter((x) => x.start <= t).at(-1) ?? secs[0];
  const out: { bar: number; x: number[] }[] = [], here = inside(from + 3);
  for (let k = 0; k < n; k++) {
    const t = start[k], bars = k - b0;
    if (t < from + LEAST || t > from + MOST) continue;
    const d = Math.min(9, ...secs.map((x) => Math.abs(x.start - t))), then = inside(t + 0.5), k2 = Math.min(k + 4, n), is = (v: boolean) => (v ? 1 : 0);
    const x = [t - from, bars, is(bars % 4 === 0), is(bars % 8 === 0), is(bars % 16 === 0), d, is(d < 1), is(here.group === then.group), is(here.label === then.label), is(then.label === 'verse'), then.loud - here.loud,
      loud(t - 6, t), loud(t, t + 6), loud(t, t + 6) - loud(t - 6, t), loud(t - 1.5, t) - loud(t - 8, t), loud(t, t + 1.5) - loud(t - 8, t), (t - from) / s.durationSec, t / s.durationSec];
    const next = cols.map((c) => meanOf(c, k, k2));
    cols.forEach((c, i) => x.push(next[i] - meanOf(c, Math.max(b0, k - 4), k)));
    cols.forEach((c, i) => x.push(next[i] - meanOf(c, b0, Math.max(b0 + 1, k))));
    out.push({ bar: k, x });
  }
  return out;
}

/** The end of the part that starts at `from`, seconds, on a bar line; null: the song is over before one could come. */
export function endOf(f: BarInputs, s: EndFacts, from: number): number | null {
  let best: number | null = null, top = -Infinity;
  if (!s.sections.length) return null;
  for (const { bar, x } of endCues(f, s, from)) {
    let v = model.base;
    for (const t of model.trees) {
      let n = t[0];
      while (n[0] >= 0) n = t[x[n[0]] <= n[1] ? n[2] : n[3]];
      v += n[4];
    }
    if (v > top) (top = v), (best = s.start[bar]);
  }
  return best;
}
