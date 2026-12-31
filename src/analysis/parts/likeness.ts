import type { BarFeatures } from '../structure';
import { unpack } from './maths';

/** How alike every two bars are: harmony (up to two semitones apart: a key change) and colour of the sound. n x n each. */
export type Likeness = { n: number; harmony: Float32Array; colour: Float32Array; both: Float32Array; /** Colour numbers centred on the song, n x 12. */ z: Float64Array };

/** A damaged file can hold numbers that are none: they count as nothing. */
const sound = (x: ArrayLike<number>) => (Array.prototype.every.call(x, Number.isFinite) ? x : Float64Array.from(x, unpack));

export function likeness(given: Pick<BarFeatures, 'chroma' | 'timbre'>, n: number): Likeness {
  const bf = { chroma: sound(given.chroma), timbre: sound(given.timbre) };
  const c = new Float64Array(n * 48), z = new Float64Array(n * 12), u = new Float64Array(n * 12);
  for (let q = 0; q < 12; q++) {
    let m = 0, v = 0;
    for (let i = 0; i < n; i++) m += bf.timbre[i * 12 + q] / n;
    for (let i = 0; i < n; i++) v += (bf.timbre[i * 12 + q] - m) ** 2 / n;
    for (let i = 0; i < n; i++) z[i * 12 + q] = (bf.timbre[i * 12 + q] - m) / (Math.sqrt(v) + 1e-3);
  }
  for (let i = 0; i < n; i++) {
    let a = 0, b = 0;
    for (let q = 0; q < 48; q++) a += bf.chroma[i * 48 + q] ** 2;
    for (let q = 0; q < 12; q++) b += z[i * 12 + q] ** 2;
    (a = Math.sqrt(a) + 1e-6), (b = Math.sqrt(b) + 1e-6);
    for (let q = 0; q < 48; q++) c[i * 48 + q] = bf.chroma[i * 48 + q] / a;
    for (let q = 0; q < 12; q++) u[i * 12 + q] = z[i * 12 + q] / b;
  }
  const harmony = new Float32Array(n * n), colour = new Float32Array(n * n), both = new Float32Array(n * n);
  for (let i = 0; i < n; i++)
    for (let j = i; j < n; j++) {
      let best = -Infinity, t = 0;
      for (let r = -2; r <= 2; r++) {
        let d = 0;
        for (let q = 0; q < 48; q += 12)
          for (let k = 0, m = r > 0 ? 12 - r : -r; k < 12; k++) {
            d += c[i * 48 + q + k] * c[j * 48 + q + m];
            if (++m === 12) m = 0;
          }
        if (d > best) best = d;
      }
      for (let k = 0; k < 12; k++) t += u[i * 12 + k] * u[j * 12 + k];
      harmony[i * n + j] = harmony[j * n + i] = best;
      colour[i * n + j] = colour[j * n + i] = t;
      both[i * n + j] = both[j * n + i] = 0.6 * best + 0.4 * t;
    }
  return { n, harmony, colour, both, z };
}

/** The mean along the diagonal over bars +from .. +to-1. `share`: only what is there counts; else what is missing counts as 0. */
export function along(x: ArrayLike<number>, n: number, from: number, to: number, share: boolean, least = 1): Float32Array {
  const y = new Float32Array(n * n);
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      let s = 0, k = 0;
      for (let d = from; d < to; d++) {
        const a = i + d, b = j + d;
        if (a < 0 || b < 0 || a >= n || b >= n) continue;
        (s += x[a * n + b]), k++;
      }
      y[i * n + j] = share ? (k >= least ? s / Math.max(1, k) : 0) : s / (to - from);
    }
  return y;
}
