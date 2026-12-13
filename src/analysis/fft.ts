/**
 * A small radix-2 FFT for the offline song analyser (M9). Power spectrum of one real frame; twiddles and the
 * bit-reversal table are built once per size.
 */
export type Fft = { n: number; power(frame: Float32Array, out: Float32Array): void };

export function makeFft(n: number): Fft {
  if (n & (n - 1)) throw new Error(`FFT size must be a power of two, got ${n}`);
  const rev = new Uint32Array(n);
  const bits = Math.log2(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) (cos[i] = Math.cos((2 * Math.PI * i) / n)), (sin[i] = -Math.sin((2 * Math.PI * i) / n));
  const re = new Float64Array(n), im = new Float64Array(n);
  return {
    n,
    /** `out` gets n/2 + 1 bins of |X|^2. */
    power(frame, out) {
      for (let i = 0; i < n; i++) (re[rev[i]] = frame[i]), (im[rev[i]] = 0);
      for (let size = 2; size <= n; size <<= 1) {
        const half = size >> 1, step = n / size;
        for (let s = 0; s < n; s += size) {
          for (let k = 0; k < half; k++) {
            const wr = cos[k * step], wi = sin[k * step];
            const a = s + k, b = a + half;
            const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
            re[b] = re[a] - xr;
            im[b] = im[a] - xi;
            re[a] += xr;
            im[a] += xi;
          }
        }
      }
      for (let i = 0; i <= n / 2; i++) out[i] = re[i] * re[i] + im[i] * im[i];
    },
  };
}
