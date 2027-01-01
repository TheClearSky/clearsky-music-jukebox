import type { Candidates } from './candidates';

/** What timed lyrics say about a song: how alike its lines are, which come again, which hold a word of the title. */
export type TimedLine = { t: number; text: string };
const words = (s: string) => s.toLowerCase().normalize('NFKD').match(/[\p{L}\p{N}]+/gu) ?? [];
function threes(s: string): Set<string> {
  const w = Array.from(` ${words(s).join(' ')} `), out = new Set<string>();
  for (let i = 0; i + 3 <= w.length; i++) out.add(w[i] + w[i + 1] + w[i + 2]);
  return out;
}
/** Fewer lines than this say nothing about a song's shape. */
const LEAST_LINES = 6;
export const enoughLines = (lines: readonly TimedLine[]) => lines.filter((x) => words(x.text).length).length >= LEAST_LINES;
/** Lines this alike are the same words. */
const SAME = 0.55;
export type Lyrics = { m: number; t: number[]; /** m x m, and with nothing for a line against itself */ S: Float64Array; off: Float64Array; title: number[]; times: number[]; best: number[] };
export function readLyrics(given: readonly TimedLine[], title: string): Lyrics | null {
  const L = given.filter((x) => words(x.text).length).map((x) => ({ t: x.t, s: threes(x.text), w: new Set(words(x.text)) })).sort((a, b) => a.t - b.t), m = L.length;
  if (m < LEAST_LINES) return null;
  const S = new Float64Array(m * m), off = new Float64Array(m * m);
  for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) {
    let both = 0;
    for (const x of L[i].s) if (L[j].s.has(x)) both++;
    S[i * m + j] = both / Math.max(1, L[i].s.size + L[j].s.size - both);
    if (i !== j) off[i * m + j] = S[i * m + j];
  }
  const name = [...new Set(words(title.split(/[([|]| - /)[0]).filter((w) => w.length > 2))], row = (i: number) => off.subarray(i * m, i * m + m);
  return { m, t: L.map((x) => x.t), S, off, title: L.map((x) => name.filter((w) => x.w.has(w)).length / Math.max(1, name.length)), times: L.map((_, i) => row(i).filter((x) => x > SAME).length), best: L.map((_, i) => Math.max(...row(i))) };
}

/** Per bar: n x 7, and how alike the words of every two bars are, n x n. */
export function lyricsPerBar(y: Lyrics, start: readonly number[], dur: number): { f: Float32Array; like: Float32Array } {
  const n = start.length, { m, t } = y, f = new Float32Array(n * 7), own = new Int32Array(n).fill(-1), like = new Float32Array(n * n);
  for (let i = 0; i < n; i++) {
    const a = start[i], b = start[i + 1] ?? dur;
    let sum = 0, most = 0, j = 0;
    for (let k = 0; k < m; k++) {
      const v = Math.max(0, Math.min(b, Math.min(t[k + 1] ?? t[k] + 5, t[k] + 7)) - Math.max(a, t[k] - 0.3));
      sum += v;
      if (v > most) (most = v), (j = k);
    }
    f[i * 7] = 1;
    if (!most) continue;
    own[i] = j;
    let earlier = 0;
    for (let k = 0; k < j; k++) earlier = Math.max(earlier, y.off[j * m + k]);
    f.set([Math.min(1, sum / (b - a)), y.best[j], Math.min(4, y.times[j]) / 4, y.title[j], t.some((q) => a - 0.4 <= q && q < b - 0.4) ? 1 : 0, earlier], i * 7 + 1);
  }
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (own[i] >= 0 && own[j] >= 0) like[i * n + j] = y.S[own[i] * m + own[j]];
  return { f, like };
}

/** What the words say about each candidate passage: 18 columns (all 0 but the first when nobody sings in it). */
export function lyricsOf(c: Candidates, { m, t, off, title, times, best }: Lyrics): Float32Array[] {
  const out = Array.from({ length: 18 }, () => new Float32Array(c.count)), all = title.reduce((a, b) => a + b, 0), lineAt = (s: number) => {
    const k = t.findIndex((x) => x >= s);
    return k < 0 ? m : k;
  };
  for (let r = 0; r < c.count; r++) {
    const i0 = lineAt(c.a[r] - 1), i1 = lineAt(c.b[r] - 1), k = i1 - i0, v = new Float64Array(18);
    v[0] = 1;
    if (k > 0) {
      for (let i = i0; i < i1; i++) {
        let out = 0, own = 0;
        for (let j = 0; j < m; j++) if (j < i0 || j >= i1) out = Math.max(out, off[i * m + j]); else own = Math.max(own, off[i * m + j]);
        (v[1] += out / k), (v[2] += (out > SAME ? 1 : 0) / k), (v[3] += best[i] / k), (v[4] += Math.min(times[i], 6) / k / 4), (v[5] += title[i] / k), (v[16] += own / k);
      }
      (v[6] = (v[5] * k) / Math.max(all, 0.5)), (v[7] = best[i0]), (v[8] = Math.min(times[i0], 6) / 4), (v[9] = best[i1 - 1]);
      (v[10] = i1 < m ? best[i1] : -1), (v[11] = i0 ? best[i0 - 1] : -1), (v[12] = i1 < m ? Math.min(times[i1], 6) / 4 : 0), (v[13] = i0 ? Math.min(times[i0 - 1], 6) / 4 : 0);
      // Is the line after the end also the one that follows the same words elsewhere (the run goes on)? And the one before the start?
      for (let q = 0; q < m; q++) {
        if (q >= i0 && q < i1) continue;
        if (i1 < m && q < m - 1 && off[(i1 - 1) * m + q] > SAME) v[14] = Math.max(v[14], off[i1 * m + q + 1]);
        if (i0 && q > 0 && off[i0 * m + q] > SAME) v[15] = Math.max(v[15], off[(i0 - 1) * m + q - 1]);
      }
      v[17] = (k / Math.max(c.b[r] - c.a[r], 1)) * 4;
    }
    v.forEach((x, q) => (out[q][r] = x));
  }
  return out;
}
