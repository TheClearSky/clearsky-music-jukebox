import { along, type Likeness } from './likeness';
import { clip, logSoftmax } from './maths';
import { LINE, OUTS } from './net';

/** The broad names: edge (intro, outro, talk), instrumental, lead-up (pre-chorus, build), chorus (also drop), verse (also bridge). */
export const BROAD = ['edge', 'instrumental', 'leadup', 'chorus', 'verse'] as const;
/** What sections are usually like: how long (bars, seconds) and which follows which. Sums over many songs. */
export type Habits = { set: Record<'cut' | 'wb' | 'wsm' | 'wpk' | 'gb' | 'gs' | 'tr' | 'a', number>; bars: number[][]; secs: number[][]; follow: number[][] };
export type Stretch = { from: number; to: number; name: number };
const LONG = 48;
const slot = (s: number) => clip(Math.floor(Math.log2(Math.max(s, 1)) * 9), 0, 63);

/** Passages that sound alike share what is said about them. `z`: the network's answer, n x OUTS; gives n x 6 (names, line). */
export function shareEvidence(z: Float32Array, like: Likeness): Float64Array {
  const n = like.n, S = along(like.both, n, -3, 5, true), base = new Float64Array(n * 6), out = new Float64Array(n * 6);
  for (let i = 0; i < n; i++) (base.set(logSoftmax(z, i * OUTS, 5), i * 6), (base[i * 6 + 5] = z[i * OUTS + LINE]));
  for (let i = 0; i < n; i++) {
    const g = new Float64Array(n);
    let sum = 0;
    for (let j = 0; j < n; j++) sum += g[j] = Math.exp(clip(((Math.abs(i - j) < 4 ? -1 : S[i * n + j]) - 0.8) / 0.03, -30, 8));
    for (let q = 0; q < 6; q++) {
      let s = 0;
      for (let j = 0; j < n; j++) s += g[j] * base[j * 6 + q];
      out[i * 6 + q] = base[i * 6 + q] + ((q < 5 ? 0.8 : 0.4) * (s - sum * base[i * 6 + q])) / (1 + sum);
    }
  }
  return out;
}

/** The most likely way through the song: sections with a name each, weighing every bar, every line and the habits. */
export function bestPath(v: Float64Array, start: readonly number[], h: Habits): Stretch[] {
  const n = start.length, p = h.set, gaps = start.slice(1).map((t, i) => t - start[i]).sort((a, b) => a - b), k = gaps.length;
  const e = [...start, start[n - 1] + (k ? (k % 2 ? gaps[k >> 1] : (gaps[k / 2 - 1] + gaps[k / 2]) / 2) : 2)], most = n > LONG * 5 ? LONG * 2 : LONG;
  const C = new Float64Array((n + 1) * 5), V = new Float64Array((n + 1) * 5), U = new Float64Array((n + 1) * 5), len = new Int32Array((n + 1) * 5), prev = new Int32Array((n + 1) * 5), line = new Float64Array(n);
  const at = (i: number) => (i < 0 || i >= n ? -9 : v[i * 6 + 5]), pb = (i: number) => (i < 0 || i >= n ? 0 : 1 / (1 + Math.exp(-at(i))));
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 5; c++) C[i * 5 + 5 + c] = C[i * 5 + c] + v[i * 6 + c] * p.a;
    const w = clip(pb(i - 1) + pb(i) + pb(i + 1), 0.01, 0.99);
    line[i] = p.wb * (at(i) - p.cut) + p.wsm * Math.log(w / (1 - w)) + p.wpk * clip(at(i) - Math.max(at(i - 1), at(i + 1)), -2, 2);
  }
  for (let i = 1; i <= n; i++) {
    for (let c = 0; c < 5; c++) {
      let best = -Infinity;
      for (let l = 1; l <= Math.min(i, most); l++) {
        const s = i - l, x = C[i * 5 + c] - C[s * 5 + c] + p.gb * h.bars[c][Math.min(l, LONG)] + p.gs * h.secs[c][slot(e[i] - e[s])] + (s ? U[s * 5 + c] : 0);
        if (x > best) (best = x), (len[i * 5 + c] = l);
      }
      V[i * 5 + c] = best;
    }
    if (i < n)
      for (let c = 0; c < 5; c++) {
        let best = -Infinity;
        for (let a = 0; a < 5; a++) {
          const x = V[i * 5 + a] + p.tr * h.follow[a][c];
          if (x > best) (best = x), (prev[i * 5 + c] = a);
        }
        U[i * 5 + c] = best + line[i];
      }
  }
  let c = 0;
  for (let a = 1; a < 5; a++) if (V[n * 5 + a] > V[n * 5 + c]) c = a;
  const out: Stretch[] = [];
  for (let i = n; i > 0; ) {
    const from = i - len[i * 5 + c];
    out.push({ from, to: i, name: c });
    if (from) c = prev[from * 5 + c];
    i = from;
  }
  return out.reverse();
}
