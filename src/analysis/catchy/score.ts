import type { BarInputs } from './inputs';
import trees from './trees.json';

/**
 * The catchy-part scorer: small decision trees that say, bar by bar, how much it looks like the place people wait for.
 * Two scorers: `all` for any song, `indian` for Indian songs. Each is the mean of two heads, one taught with where the
 * hook is sung, one with where people replay songs most.
 */
type Head = { base: number; trees: number[][][] };
type Scorer = { ly: Head; rp: Head };
const names = trees.names as string[];
export type ScorerName = 'all' | 'indian';

function head(h: Head, x: Float32Array): number {
  let s = h.base;
  // A node is [input (-1 = the end), limit, where to go up to the limit, where to go above it, value].
  for (const t of h.trees) {
    let n = t[0];
    while (n[0] >= 0) n = t[x[n[0]] <= n[1] ? n[2] : n[3]];
    s += n[4];
  }
  return s;
}
export function scoreBars(f: BarInputs, which: ScorerName): Float64Array {
  const m = trees[which] as unknown as Scorer, n = f[names[0]].length, x = new Float32Array(names.length);
  return Float64Array.from({ length: n }, (_, i) => {
    names.forEach((k, c) => (x[c] = f[k][i]));
    return 0.5 * head(m.ly, x) + 0.5 * head(m.rp, x);
  });
}

/** The best bar, and the best one at least 20 s from it. */
export function bestTwo(start: ArrayLike<number>, score: ArrayLike<number>, gap = 20): number[] {
  const out: number[] = [];
  for (const i of Array.from({ length: score.length }, (_, k) => k).sort((a, b) => score[b] - score[a] || a - b)) {
    if (out.every((t) => Math.abs(t - start[i]) >= gap)) out.push(start[i]);
    if (out.length === 2) break;
  }
  return out;
}
