import { clip, logSoftmax, quantileOf } from './maths';
import { CATCHY, CATCHY_END, FINE, HOOK, LINE, OUTS } from './net';
import type { Stretch } from './path';
import { BAR, LONGEST, SHORTEST, type Passages } from './passageNet';

/** The passages worth a closer look, and everything the chooser is told about each. */
export type Candidates = { count: number; /** first bar, and the bar after the last */ from: Int32Array; to: Int32Array; /** seconds */ a: Float64Array; b: Float64Array; cols: Float32Array[] };
export type SongBars = { start: readonly number[]; dur: number; z: Float32Array; /** n x 4, somebody mid-line, 0-3 */ voice4: Float32Array; /** n x 3, dB */ loud: Float64Array; /** n x n */ alike: Float32Array; path: Stretch[] };
const NAMES = 5, FINES = 12, CHORUS = 3, LINES = 34, EDGES = 8;

/** Sums over columns from the song's start, so that the mean of any stretch costs nothing. */
function table(n: number, w: number, at: (i: number, c: number) => number) {
  const s = new Float64Array((n + 1) * w);
  for (let i = 0; i < n; i++) for (let c = 0; c < w; c++) s[(i + 1) * w + c] = s[i * w + c] + at(i, c);
  const sum = (a: number, b: number, c: number) => s[b * w + c] - s[a * w + c];
  return { sum, mean: (a: number, b: number, c: number) => sum(a, b, c) / Math.max(1, b - a), all: s, w };
}

export function candidates({ start, dur, z, voice4, loud, alike: S, path }: SongBars): Candidates {
  const n = start.length, col = (c: number) => Float64Array.from({ length: n }, (_, i) => z[i * OUTS + c]), t0 = [...start, dur];
  const lp = start.map((_, i) => logSoftmax(z, i * OUTS, NAMES)), fine = start.map((_, i) => logSoftmax(z, i * OUTS + FINE, FINES)), line = col(LINE), cs = col(CATCHY), ce = col(CATCHY_END), hk = col(HOOK);
  const p = (i: number, c: number) => Math.exp(lp[i][c]), chorus = (i: number) => (i >= 0 && i < n ? p(i, CHORUS) : 0), v = (i: number) => (voice4[i * 4] + voice4[i * 4 + 1] + voice4[i * 4 + 2] + voice4[i * 4 + 3]) / 12;
  const top = [0, 1, 2].map((c) => quantileOf(start.map((_, i) => loud[i * 3 + c]), 0.9)), name = new Uint8Array(n);
  for (const s of path) name.fill(s.name, s.from, s.to);
  const is = (i: number) => i >= 0 && i < n && name[i] === CHORUS, best = (x: Float64Array, many: number) => Array.from({ length: n }, (_, i) => i).sort((a, b) => x[b] - x[a] || a - b).slice(0, many);
  const A = [...new Set([0, ...best(line, LINES), ...best(cs, EDGES), ...path.map((s) => s.from)])].sort((a, b) => a - b), E = [...new Set([n, ...best(line, LINES), ...best(ce, EDGES), ...path.slice(1).map((s) => s.from)])].sort((a, b) => a - b), I: number[] = [], J: number[] = [];
  for (const i of A) for (const j of E) if (j > i && t0[j] - t0[i] >= SHORTEST && t0[j] - t0[i] <= LONGEST) I.push(i), J.push(j);
  const R = I.length, cols: Float32Array[] = [], add = (f: (i: number, j: number, r: number) => number) => {
    const x = new Float32Array(R);
    for (let r = 0; r < R; r++) {
      const q = f(I[r], J[r], r);
      x[r] = Number.isNaN(q) ? 0 : clip(q, -20, 20);
    }
    cols.push(x);
  };
  type Two = (i: number, j: number) => readonly [number, number];
  type Table = ReturnType<typeof table>;
  const means = (t: Table, which: readonly number[], two: Two) => which.forEach((c) => add((i, j) => t.mean(...two(i, j), c))), upTo = (k: number) => Array.from({ length: k }, (_, i) => i);
  const before = (w: number): Two => (i) => [Math.max(0, i - w), i], after = (w: number): Two => (_, j) => [j, Math.min(n, j + w)], first = (w: number): Two => (i, j) => [i, Math.min(i + w, j)], last = (w: number): Two => (i, j) => [Math.max(j - w, i), j], whole: Two = (i, j) => [i, j];
  const P = table(n, NAMES, p), F = table(n, FINES, (i, c) => Math.exp(fine[i][c])), V = table(n, 1, v), L = table(n, 3, (i, c) => (loud[i * 3 + c] - top[c]) / 10), K = table(n, 1, (i) => 1 / (1 + Math.exp(-hk[i]))), X = table(n, 1, (i) => lp[i][CHORUS]), N = table(n, NAMES, (i, c) => (name[i] === c ? 1 : 0));
  means(P, upTo(NAMES), whole), means(F, upTo(FINES), whole), means(P, upTo(NAMES), before(4)), means(P, upTo(NAMES), after(4));
  means(P, [CHORUS], before(8)), means(P, [CHORUS], after(8)), means(P, [CHORUS], before(16)), means(P, [CHORUS], after(16));
  means(F, [2, 7, 4, 5], before(4)), means(F, [2, 4, 6, 11], after(4)), means(P, upTo(NAMES), first(4)), means(P, upTo(NAMES), last(4));
  // What is at the two lines themselves, and the most of the lines next to them.
  const near = (q: (x: number) => number) => (x: number) => Math.max(q(Math.max(x - 1, 0)), q(Math.min(x + 1, n)));
  const atLine = (x: number) => (x < n ? line[x] : 2), mid = (x: number) => (x > 0 && x < n ? (voice4[x * 4 - 1] / 3 + voice4[x * 4] / 3) / 2 : 0);
  for (const q of [atLine, (x: number) => chorus(x) - chorus(x - 1), (x: number) => (is(x) && !is(x - 1) ? 1 : 0), (x: number) => (is(x - 1) && !is(x) ? 1 : 0), mid]) {
    const m = near(q);
    add((i) => q(i)), add((i) => m(i)), add((_, j) => q(j)), add((_, j) => m(j));
  }
  const s0 = (x: number) => (x < n ? cs[x] : -6), e0 = (x: number) => (x < n ? ce[x] : -2), share = logSoftmax(cs);
  add((i) => s0(i)), add((i) => near(s0)(i)), add((_, j) => e0(j)), add((_, j) => near(e0)(j)), add((i) => share[i]);
  add((i, j) => {
    let m = j > i + 1 ? -Infinity : -6;
    for (let k = i + 1; k < j; k++) if (line[k] > m) m = line[k];
    return m;
  });
  means(N, upTo(NAMES), whole), means(N, [CHORUS], before(4)), means(N, [CHORUS], after(4));
  const long = (i: number, j: number) => Math.log2((t0[j] - t0[i]) / 25);
  add(long), add((i, j) => long(i, j) ** 2), add((i, j) => Math.log2((j - i) / 14)), add((i, j) => ((j - i) % 4 ? 0 : 1)), add((i, j) => ((j - i) % 8 ? 0 : 1)), add((i) => t0[i] / dur), add((_, j) => t0[j] / dur), add((i) => (i ? 0 : 1)), add((_, j) => (j === n ? 1 : 0));
  means(V, [0], whole), means(V, [0], before(4)), means(V, [0], after(4)), means(V, [0], first(2)), means(V, [0], last(2)), means(L, [0, 1, 2], whole);
  for (const [x, y] of [[first(4), before(4)], [after(4), last(4)]]) for (let c = 0; c < 3; c++) add((i, j) => L.mean(...x(i, j), c) - L.mean(...y(i, j), c));
  add((i, j) => K.sum(i, j, 0)), add((i, j) => K.mean(i, j, 0)), add((i) => (i < n ? hk[i] : -6));
  const allChorus = Math.max(P.sum(0, n, CHORUS), 1e-3);
  add((i, j) => X.sum(i, j, 0) / 8), add((i, j) => P.sum(i, j, CHORUS) / allChorus);
  // How well the passage comes again elsewhere (the best other place, the fifth best, the mean of twelve), and its first four bars.
  const dg = Array.from({ length: n }, (_, g) => {
    const s = new Float64Array(n - g + 1);
    for (let a = 0; a + g < n; a++) s[a + 1] = s[a] + S[a * n + a + g];
    return s;
  }), memo = new Map<number, [number, number, number]>();
  const again = (a: number, b: number) => {
    const key = a * (n + 1) + b, had = memo.get(key);
    if (had) return had;
    const w = b - a, q: number[] = [];
    for (let g = Math.max(1, Math.ceil(w * 0.8 - 1e-9)); g < n; g++) {
      if (b + g <= n) q.push((dg[g][b] - dg[g][a]) / w);
      if (a - g >= 0) q.push((dg[g][b - g] - dg[g][a - g]) / w);
    }
    q.sort((x, y) => y - x);
    const k = Math.min(12, q.length), out: [number, number, number] = k ? [q[0], q[Math.min(4, k - 1)], q.slice(0, k).reduce((x, y) => x + y, 0) / k] : [0, 0, 0];
    memo.set(key, out);
    return out;
  };
  for (let c = 0; c < 3; c++) add((i, j) => again(i, j)[c]);
  for (let c = 0; c < 3; c++) add((i, j) => again(i, Math.min(i + 4, j))[c]);
  return { count: R, from: Int32Array.from(I), to: Int32Array.from(J), a: Float64Array.from(I, (i) => t0[i]), b: Float64Array.from(J, (j) => t0[j]), cols };
}

/** What a family of networks says about each candidate: nine more columns. */
export function saidOf(c: Candidates, { n, bar, pair }: Passages): Float32Array[] {
  let top = -Infinity, all = 0;
  for (const x of pair) if (x > top) top = x;
  const p = Float64Array.from(pair, (x) => Math.exp(x - top)), W = n + 1, box = new Float64Array(W * W), from = new Float64Array(n), to = new Float64Array(n), inside = new Float64Array(n + 1);
  for (const x of p) all += x;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x = p[i * n + j] / all;
      (from[i] += x), (to[j] += x);
      box[(i + 1) * W + j + 1] = x + box[i * W + j + 1] + box[(i + 1) * W + j] - box[i * W + j];
    }
    inside[i + 1] = inside[i] + 1 / (1 + Math.exp(-bar[i * BAR + 3]));
  }
  const out = Array.from({ length: 9 }, () => new Float32Array(c.count));
  for (let r = 0; r < c.count; r++) {
    const i = c.from[r], j = c.to[r] - 1, a0 = Math.max(i - 1, 0), a1 = Math.min(i + 2, n), b0 = Math.max(j - 1, 0), b1 = Math.min(j + 2, n), x = pair[i * n + j], sum = inside[j + 1] - inside[i];
    [Number.isFinite(x) ? x - top : -20, Math.log(Math.max(0, box[a1 * W + b1] - box[a0 * W + b1] - box[a1 * W + b0] + box[a0 * W + b0]) + 1e-5), Math.log(from[i] + 1e-5), Math.log(to[j] + 1e-5), bar[i * BAR], bar[j * BAR + 1], bar[i * BAR + 2], sum / (j + 1 - i), sum / inside[n]].forEach((v, q) => (out[q][r] = clip(v, -20, 20)));
  }
  return out;
}
