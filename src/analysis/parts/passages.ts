import { clip, meansOf, quantileOf, rankOf, unpack } from './maths';
import { along, type Likeness } from './likeness';

/**
 * 30 more numbers per bar, from what the marked songs have in common: where the voice comes in and leaves and where we are
 * in a sung stretch, how often the sung passage comes again and whether a repeat begins here, what its copies are like, the
 * loudness against the bars around, and the 4- and 8-bar grid that fits the song's changes. Names and order: as learned.
 */
export type PassageFacts = { /** n x 3 dB: all, bass, highs. */ loud: ArrayLike<number>; /** n: how much somebody is mid-line. */ voice: ArrayLike<number>; like: Likeness };
export function passageInputs({ loud, voice: v, like }: PassageFacts): Float64Array[] {
  const n = like.n, F: Float64Array[] = [], bars = Array.from({ length: n }, (_, i) => i), col = (f: (i: number) => number) => (F.push(Float64Array.from(bars, (i) => unpack(f(i)))), F[F.length - 1]);
  const l = [0, 1, 2].map((c) => {
    const x = Float64Array.from(bars, (i) => loud[i * 3 + c]), top = quantileOf(x, 0.9);
    return x.map((y) => clip(y - top, -40, 6));
  });
  const vm = meansOf(v), em = meansOf(l[0]);
  // The voice, and the sung stretch we are in (gaps under 3 bars are filled).
  const jump4 = col((i) => vm(i, 0, 4) - vm(i, -4, 0));
  col((i) => (i ? v[i] - v[i - 1] : 0));
  col((i) => vm(i, 0, 8));
  col((i) => vm(i, -8, 0));
  const sung = bars.map((i) => vm(i, -1, 2) > -0.3), runs = (go: (a: number, b: number) => void) => {
    for (let i = 0; i < n; ) {
      let j = i;
      while (j < n && sung[j] === sung[i]) j++;
      go(i, j);
      i = j;
    }
  };
  runs((a, b) => void (!sung[a] && b - a < 3 && a > 0 && b < n && sung.fill(true, a, b)));
  const since = new Float64Array(n), left = new Float64Array(n), len = new Float64Array(n), nth = new Float64Array(n);
  let count = 0;
  runs((a, b) => {
    if (sung[a]) count++;
    for (let i = a; i < b; i++) (since[i] = i - a), (left[i] = b - i), (len[i] = b - a), (nth[i] = count);
  });
  col((i) => (sung[i] ? 1 : 0));
  col((i) => Math.min(since[i], 48) / 16);
  col((i) => Math.min(left[i], 48) / 16);
  col((i) => Math.min(len[i], 64) / 16);
  col((i) => (since[i] + 0.5) / Math.max(len[i], 1));
  col((i) => Math.min(nth[i], 8) / 4);
  const all = Math.max(1, sung.filter(Boolean).length);
  let so = 0;
  col((i) => (sung[i] && so++, so / all));
  // What comes again: 8 bars against 8 bars elsewhere, only the best place within 4 bars counts.
  const R = along(like.both, n, 0, 8, true, 2), P = along(like.both, n, -4, 0, true, 2), far: number[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (Math.abs(i - j) >= 8) far.push(R[i * n + j]);
  const q8 = far.length ? quantileOf(far, 0.8) : 0, q95 = far.length ? quantileOf(far, 0.97) : 0, W = new Float64Array(n * n), Q = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (Math.abs(i - j) >= 8) W[i * n + j] = clip((R[i * n + j] - q8) / (q95 - q8 + 1e-3), 0, 1.5);
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const w = W[i * n + j];
      let top = true;
      for (let d = 1; d < 5 && top; d++) top = !((j >= d && w < W[i * n + j - d]) || (j + d < n && w < W[i * n + j + d]));
      Q[i * n + j] = top ? w : 0;
    }
  const sv = bars.map((i) => clip(vm(i, 0, 8) + 1, 0, 2) / 2), over = (i: number, f: (q: number, j: number) => number) => {
    let s = 0;
    for (let j = 0; j < n; j++) s += f(Q[i * n + j], j);
    return s;
  };
  const cnt = bars.map((i) => over(i, (q) => (q > 0.5 ? 1 : 0))), sungRep = bars.map((i) => over(i, (q, j) => q * sv[j]) * sv[i]), rank = rankOf(sungRep), before = bars.map((i) => over(i, (q, j) => (q > 0.5 && j < i ? 1 : 0)));
  col((i) => Math.min(cnt[i], 8) / 4);
  col((i) => Math.min(sungRep[i], 8) / 4);
  col((i) => rank[i] / Math.max(1, n - 1));
  col((i) => Math.min(before[i], 6) / 3);
  col((i) => (before[i] === 0 && cnt[i] > 0 ? 1 : 0));
  const begin = col((i) => over(i, (q, j) => (q > 0.4 ? clip(R[i * n + j] - P[i * n + j], -0.5, 0.8) : 0)) / Math.max(1, over(i, (q) => (q > 0.4 ? 1 : 0))));
  col((i) => Math.min(over(i, (q, j) => (q > 0.4 && R[i * n + j] - P[i * n + j] > 0.12 ? 1 : 0)), 6) / 3);
  col((i) => (n > 8 && i >= 8 ? R[i * n + i - 8] : 0));
  col((i) => (n > 8 && i + 8 < n ? R[i * n + i + 8] : 0));
  // What its copies are like.
  const w1 = bars.map((i) => over(i, (q) => q + 1e-6)), copy = (f: (j: number) => number) => {
    const x = bars.map(f);
    return (i: number) => over(i, (q, j) => (q + 1e-6) * x[j]) / w1[i];
  };
  const c1 = copy((j) => em(j, 0, 8)), c2 = copy((j) => jump4[j]), c3 = copy((j) => em(j, 0, 4) - em(j, -4, 0)), c4 = copy((j) => j / n);
  col((i) => c1(i) / 5);
  col(c2);
  col((i) => c3(i) / 3);
  col(c4);
  for (const x of l) {
    const m = meansOf(x);
    col((i) => (m(i, 0, 8) - (m(i, -16, 0) + m(i, 8, 24)) / 2) / 4);
  }
  // The grid of 4 and of 8 bars that fits the changes near here.
  const nv = new Float64Array(n), zm = Array.from({ length: 12 }, (_, c) => meansOf(bars.map((i) => like.z[i * 12 + c])));
  for (let i = 2; i < n - 1; i++) {
    let d = 0;
    for (const m of zm) d += (m(i, 0, 4) - m(i, -4, 0)) ** 2;
    nv[i] = Math.sqrt(d) + Math.abs(jump4[i]) + 0.3 * Math.abs(em(i, 0, 4) - em(i, -4, 0)) + 2 * Math.max(0, begin[i]);
  }
  const mid = quantileOf(nv, 0.5), pk = nv.map((x, i) => (x >= (nv[i - 1] ?? 0) && x >= (nv[i + 1] ?? 0) ? Math.max(0, x - mid) : 0));
  for (const p of [4, 8]) {
    const g = pk.map((_, i) => {
      let s = 0;
      for (let d = -40; d <= 40; d += p) if (d && i + d >= 0 && i + d < n) s += Math.exp(-Math.abs(d) / 20) * pk[i + d];
      return s;
    });
    col((i) => {
      let s = 1e-6;
      for (let j = Math.max(0, i - p / 2); j <= Math.min(n - 1, i + p / 2); j++) s += g[j];
      return g[i] / s;
    });
  }
  col((i) => pk[i] / 3);
  return F;
}
