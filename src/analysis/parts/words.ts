/**
 * What timed lyrics say per bar, when the song has them: is a line sung, do its words come again elsewhere, how often, does it
 * hold a word of the title, does a line start here, was it sung before; and how alike the words of every two bars are.
 */
export type TimedLine = { t: number; text: string };
export type WordInputs = { /** n x 7 */ f: Float32Array; /** n x n */ like: Float32Array };
const words = (s: string) => s.toLowerCase().normalize('NFKD').match(/[\p{L}\p{N}]+/gu) ?? [];
function threes(s: string): Set<string> {
  const w = Array.from(` ${words(s).join(' ')} `), out = new Set<string>();
  for (let i = 0; i + 3 <= w.length; i++) out.add(w[i] + w[i + 1] + w[i + 2]);
  return out;
}
/** Fewer lines than this say nothing about a song's shape. */
export const LEAST_LINES = 8;
export const enoughLines = (lines: readonly TimedLine[]) => lines.filter((x) => words(x.text).length).length >= LEAST_LINES;
export function wordInputs(lines: readonly TimedLine[], title: string, start: readonly number[], dur: number): WordInputs | null {
  if (!enoughLines(lines)) return null;
  const L = lines.filter((x) => words(x.text).length).map((x) => ({ t: x.t, s: threes(x.text), w: new Set(words(x.text)) })), m = L.length, n = start.length;
  const S = new Float64Array(m * m);
  for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) {
    let both = 0;
    for (const x of L[i].s) if (L[j].s.has(x)) both++;
    S[i * m + j] = both / Math.max(1, L[i].s.size + L[j].s.size - both);
  }
  const name = new Set(words(title.split(/[([|]| - /)[0]).filter((w) => w.length > 2)), off = (i: number, j: number) => (i === j ? 0 : S[i * m + j]);
  const f = new Float32Array(n * 7), own = new Int32Array(n).fill(-1), like = new Float32Array(n * n);
  for (let i = 0; i < n; i++) {
    const a = start[i], b = start[i + 1] ?? dur;
    let sum = 0, best = 0, j = 0;
    L.forEach((x, k) => {
      const v = Math.max(0, Math.min(b, Math.min(L[k + 1]?.t ?? x.t + 5, x.t + 7)) - Math.max(a, x.t - 0.3));
      sum += v;
      if (v > best) (best = v), (j = k);
    });
    f[i * 7] = 1;
    if (!best) continue;
    own[i] = j;
    let top = 0, times = 0, earlier = 0, hit = 0;
    for (let k = 0; k < m; k++) (top = Math.max(top, off(j, k))), off(j, k) > 0.6 && times++, k < j && (earlier = Math.max(earlier, off(j, k)));
    for (const w of name) if (L[j].w.has(w)) hit++;
    f.set([Math.min(1, sum / (b - a)), top, Math.min(4, times) / 4, hit / Math.max(1, name.size), L.some((x) => a - 0.4 <= x.t && x.t < b - 0.4) ? 1 : 0, earlier], i * 7 + 1);
  }
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (own[i] >= 0 && own[j] >= 0) like[i * n + j] = S[own[i] * m + own[j]];
  return { f, like };
}
