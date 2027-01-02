/**
 * The transform of the offline song analyser (M9): the power spectrum of one real frame. Real input is packed into half as
 * many complex numbers, four at a time (Stockham, so no bit reversal), 64 bit inside. native/core/src/fft.rs does the same.
 */
export type Fft = { n: number; power(frame: Float32Array, out: Float32Array): void };

export function makeFft(n: number): Fft {
  if (n < 4 || n & (n - 1)) throw new Error(`FFT size must be a power of two, got ${n}`);
  const M = n / 2, tw: Float64Array[] = [], ends = new Float64Array(n + 2);
  for (let m = M; m >= 4; m >>= 2) {
    const q = m / 4, t = new Float64Array(q * 6);
    for (let p = 0; p < q; p++) for (let k = 1; k <= 3; k++) (t[p * 6 + k * 2 - 2] = Math.cos((2 * Math.PI * p * k) / m)), (t[p * 6 + k * 2 - 1] = -Math.sin((2 * Math.PI * p * k) / m));
    tw.push(t);
  }
  for (let k = 0; k <= M; k++) (ends[2 * k] = Math.cos((2 * Math.PI * k) / n)), (ends[2 * k + 1] = -Math.sin((2 * Math.PI * k) / n));
  let ar = new Float64Array(M), ai = new Float64Array(M), br = new Float64Array(M), bi = new Float64Array(M);
  return {
    n,
    /** `out` gets n/2 + 1 bins of |X|^2. */
    power(frame, out) {
      for (let i = 0; i < M; i++) (ar[i] = frame[2 * i]), (ai[i] = frame[2 * i + 1]);
      let m = M, s = 1;
      for (let stage = 0; m >= 4; m >>= 2, s <<= 2, stage++) {
        const t = tw[stage], q = m >> 2, j = q * s;
        for (let p = 0; p < q; p++) {
          const o = p * 6, r1 = t[o], i1 = t[o + 1], r2 = t[o + 2], i2 = t[o + 3], r3 = t[o + 4], i3 = t[o + 5];
          for (let a = p * s, end = a + s, y = 4 * p * s; a < end; a++, y++) {
            const b = a + j, c = b + j, d = c + j;
            const ur = ar[a] + ar[c], ui = ai[a] + ai[c], vr = ar[a] - ar[c], vi = ai[a] - ai[c], xr = ar[b] + ar[d], xi = ai[b] + ai[d], yr = ar[b] - ar[d], yi = ai[b] - ai[d];
            (br[y] = ur + xr), (bi[y] = ui + xi);
            const e1 = vr + yi, f1 = vi - yr, e2 = ur - xr, f2 = ui - xi, e3 = vr - yi, f3 = vi + yr, y1 = y + s, y2 = y1 + s, y3 = y2 + s;
            (br[y1] = e1 * r1 - f1 * i1), (bi[y1] = e1 * i1 + f1 * r1);
            (br[y2] = e2 * r2 - f2 * i2), (bi[y2] = e2 * i2 + f2 * r2);
            (br[y3] = e3 * r3 - f3 * i3), (bi[y3] = e3 * i3 + f3 * r3);
          }
        }
        [ar, br, ai, bi] = [br, ar, bi, ai];
      }
      if (m === 2) {
        for (let a = 0; a < s; a++) (br[a] = ar[a] + ar[a + s]), (bi[a] = ai[a] + ai[a + s]), (br[a + s] = ar[a] - ar[a + s]), (bi[a + s] = ai[a] - ai[a + s]);
        [ar, br, ai, bi] = [br, ar, bi, ai];
      }
      const z0 = ar[0], z1 = ai[0];
      (out[0] = (z0 + z1) ** 2), (out[M] = (z0 - z1) ** 2);
      for (let k = 1, l = M - 1; k <= l; k++, l--) {
        const er = (ar[k] + ar[l]) / 2, ei = (ai[k] - ai[l]) / 2, or = (ai[k] + ai[l]) / 2, oi = (ar[l] - ar[k]) / 2, c = ends[2 * k], w = ends[2 * k + 1], tr = or * c - oi * w, ti = or * w + oi * c;
        const a = er + tr, b = ei + ti, d = er - tr, e = ei - ti;
        (out[k] = a * a + b * b), (out[l] = d * d + e * e);
      }
    },
  };
}
