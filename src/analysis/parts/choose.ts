import { logSoftmax } from './maths';
import { CATCHY, CATCHY_END, HOOK, OUTS } from './net';

/** A catchy part is 8 to 64 s long, best about 27. */
const LEAST = 8, MOST = 64, USUAL = 27;
/** The start and the end are chosen together; a line where somebody is in the middle of a sung line is a bad end. */
export function chooseParts(z: Float32Array, start: readonly number[], singing: (bar: number) => boolean): { from: number; to: number; hook: number } | null {
  const n = start.length, col = (q: number) => Array.from({ length: n }, (_, i) => z[i * OUTS + q]), a = logSoftmax(col(CATCHY)), h = logSoftmax(col(HOOK)), e = col(CATCHY_END).map((x) => x - Math.max(0, x) - Math.log1p(Math.exp(-Math.abs(x)))), bad = start.map((_, i) => (singing(i) ? 1 : 0));
  let top = -Infinity, from = -1, to = -1;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const d = start[j] - start[i];
      if (d < LEAST) continue;
      if (d > MOST) break;
      const s = a[i] + 0.7 * e[j] - bad[j] - 0.6 * Math.abs(Math.log(d / USUAL));
      if (s > top) (top = s), (from = i), (to = j);
    }
  if (from < 0) return null;
  let hook = 0, most = -Infinity;
  for (let i = 0; i < n; i++) {
    let s = 1e-3 * Math.exp(h[i]);
    for (let j = 0; j < n; j++) if (Math.abs(start[i] - start[j]) <= 5) s += Math.exp(h[j]) + 0.5 * Math.exp(a[j]);
    if (s > most) (most = s), (hook = i);
  }
  return { from, to, hook };
}
