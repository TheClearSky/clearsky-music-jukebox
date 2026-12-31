/** Small number helpers shared by the parts of the song model. */
export const clip = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);
export const unpack = (v: number) => (Number.isFinite(v) ? v : 0);
/** The value `q` of the way through the sorted list, between two values when it falls there. */
export function quantileOf(x: ArrayLike<number>, q: number): number {
  const s = Float64Array.from(x).sort();
  if (!s.length) return 0;
  const p = q * (s.length - 1), i = Math.floor(p);
  return s[i] + (p - i) * ((s[i + 1] ?? s[i]) - s[i]);
}
/** Rank of every value inside the list, 0 = the least. */
export function rankOf(x: ArrayLike<number>): number[] {
  const r = new Array<number>(x.length);
  Array.from({ length: x.length }, (_, i) => i).sort((a, b) => x[a] - x[b] || a - b).forEach((i, k) => (r[i] = k));
  return r;
}
/** A function that gives the mean of x over bars i+a .. i+b-1, cut at the ends (nothing there: 0). */
export function meansOf(x: ArrayLike<number>) {
  const n = x.length, c = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) c[i + 1] = c[i] + x[i];
  return (i: number, a: number, b: number) => {
    const p = clip(i + a, 0, n), q = clip(i + b, 0, n);
    return q > p ? (c[q] - c[p]) / (q - p) : 0;
  };
}
export const logSoftmax = (z: ArrayLike<number>, from = 0, n = z.length): number[] => {
  let top = -Infinity, s = 0;
  for (let i = 0; i < n; i++) top = Math.max(top, z[from + i]);
  for (let i = 0; i < n; i++) s += Math.exp(z[from + i] - top);
  return Array.from({ length: n }, (_, i) => z[from + i] - top - Math.log(s));
};
