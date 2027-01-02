import type { Candidates } from './candidates';
import type { NumberFile } from './hearing';
import { makeTimes, type Times } from './times';
let times: Times | null = null;

/** Two ends this near count as the same choice. */
const SAME = 3;
/** Gives every candidate its chance of being the right one (the mean of several very small networks). */
export function chances(net: NumberFile, name: string, cols: Float32Array[]): Float64Array {
  const t = (k: string) => net.get(`${name}.${k}`)!.v, mu = t('mu'), sd = t('sd'), W = cols.length, R = cols[0].length, x = new Float32Array(R * 3 * W), out = new Float64Array(R), lim = (v: number) => (v < -5 ? -5 : v > 5 ? 5 : v);
  if (mu.length !== W) throw new Error(`The chooser wants ${mu.length} columns, not ${W}`);
  cols.forEach((v, c) => {
    const y = Float64Array.from(v, (q) => lim((q - mu[c]) / sd[c]));
    let m = 0, s = 0, top = -Infinity;
    for (const q of y) (m += q / R), (top = Math.max(top, q));
    for (const q of y) s += (q - m) ** 2;
    s = Math.sqrt(s / Math.max(1, R - 1)) + 0.2;
    for (let r = 0; r < R; r++) (x[r * 3 * W + c] = y[r]), (x[r * 3 * W + W + c] = lim(y[r] - top)), (x[r * 3 * W + 2 * W + c] = lim((y[r] - m) / s));
  });
  let many = 0;
  while (net.has(`${name}.${many}.a.w`)) many++;
  for (let m = 0; m < many; m++) {
    const a = t(`${m}.a.w`), ab = t(`${m}.a.b`), b = t(`${m}.b.w`), bb = t(`${m}.b.b`), c = t(`${m}.c.w`), cb = t(`${m}.c.b`), H = ab.length, h = new Float64Array(R * H), g = new Float64Array(H), z = new Float64Array(R), K = 3 * W;
    const first = new Float32Array(R * H);
    (times ??= makeTimes())(x, R, K, a, H, ab, first, 0);
    for (let r = 0; r < R; r++) for (let o = 0; o < H; o++) {
      const s = first[r * H + o];
      if (s > 0) (h[r * H + o] = s), s > g[o] && (g[o] = s);
    }
    let top = -Infinity, sum = 0;
    for (let r = 0; r < R; r++) {
      let u = cb[0];
      for (let o = 0; o < H; o++) {
        let s = bb[o];
        for (let k = 0; k < H; k++) s += h[r * H + k] * b[o * 2 * H + k] + g[k] * b[o * 2 * H + H + k];
        if (s > 0) u += s * c[o];
      }
      z[r] = u;
      if (u > top) top = u;
    }
    for (let r = 0; r < R; r++) sum += z[r] = Math.exp(z[r] - top);
    for (let r = 0; r < R; r++) out[r] += z[r] / sum / many;
  }
  return out;
}

/** How much an end in the middle of a sung line counts against a choice. */
const CUT_OFF = 2.5;
/** "The first time": the earliest choice with at least this much of the best one's chance, over before the next begins (or nearly so). */
const ENOUGH = 0.1, OVER = 4;
/**
 * The choice with the most chance within 3 s of both its ends, and how sure that is. `sung`: how much somebody is mid-line at
 * a time (0 = not): of near choices, the one that lets the singer finish wins.
 */
export function bestOf(c: Candidates, p: Float64Array, sung: (t: number) => number): { from: number; to: number; sure: number; first: { from: number; to: number } } | null {
  let best = -1, most = -Infinity, sure = 0;
  const worth = new Float64Array(c.count);
  for (let r = 0; r < c.count; r++) {
    let s = 0;
    for (let q = 0; q < c.count; q++) if (Math.abs(c.a[r] - c.a[q]) <= SAME && Math.abs(c.b[r] - c.b[q]) <= SAME) s += p[q];
    const v = (worth[r] = Math.log(s + 1e-3 * p[r] + 1e-9) - CUT_OFF * sung(c.b[r]));
    if (v > most) (most = v), (best = r), (sure = s);
  }
  if (best < 0) return null;
  let first = best;
  for (let next = best; next >= 0; ) {
    first = next;
    next = -1;
    for (let r = 0; r < c.count; r++) if (c.b[r] <= c.a[first] + OVER && c.a[r] < c.a[first] && worth[r] >= most + Math.log(ENOUGH) && (next < 0 || worth[r] > worth[next])) next = r;
  }
  return { from: c.from[best], to: c.to[best], sure, first: { from: c.from[first], to: c.to[first] } };
}
