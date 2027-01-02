import { makeFft } from '../fft';
import { ask } from '../quick/quick';
import { BANDS, HEARD, HEARD_HZ, MEL_HZ } from './hearing';

const RATE = 16000, SIZE = 1024, STEP = RATE / MEL_HZ;
/** From 22050 to 16000 samples a second (441 to 320), with what is too high for it taken out first. */
export function to16k(pcm: Float32Array): Float32Array {
  const UP = 320, DOWN = 441, HALF = 40, cut = (UP / DOWN) * 0.97, taps = new Float32Array(UP * 2 * HALF);
  for (let p = 0; p < UP; p++) {
    let sum = 0;
    for (let k = 0; k < 2 * HALF; k++) {
      const d = k - HALF + 1 - p / UP, x = Math.PI * d * cut, w = Math.abs(d) < HALF ? 0.5 + 0.5 * Math.cos((Math.PI * d) / HALF) : 0;
      sum += taps[p * 2 * HALF + k] = (x ? Math.sin(x) / x : 1) * w;
    }
    for (let k = 0; k < 2 * HALF; k++) taps[p * 2 * HALF + k] /= sum;
  }
  const n = Math.floor((pcm.length * UP) / DOWN), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const whole = Math.floor((i * DOWN) / UP), p = (i * DOWN) % UP, row = p * 2 * HALF, from = whole - HALF + 1, a = Math.max(0, -from), b = Math.min(2 * HALF, pcm.length - from);
    let s = 0;
    if (b - a === 80) {
      // (four sums side by side: a processor does those at once)
      let s1 = 0, s2 = 0, s3 = 0;
      for (let k = 0, p = from, q = row; k < 20; k++, p += 4, q += 4) (s += pcm[p] * taps[q]), (s1 += pcm[p + 1] * taps[q + 1]), (s2 += pcm[p + 2] * taps[q + 2]), (s3 += pcm[p + 3] * taps[q + 3]);
      s += s1 + s2 + s3;
    } else for (let k = a; k < b; k++) s += pcm[from + k] * taps[row + k];
    out[i] = s;
  }
  return out;
}

/** 80 bands from 30 to 8000 Hz, 50 times a second, as 0-255 for -70 to 40 dB. `pcm` at 22050 samples a second. */
export function bands(pcm: Float32Array): Uint8Array {
  const fast = ask((q) => q.bands(pcm));
  if (fast) return fast;
  const x = to16k(pcm), T = Math.floor(x.length / STEP) + 1, out = new Uint8Array(T * BANDS), fft = makeFft(SIZE), frame = new Float32Array(SIZE), power = new Float32Array(SIZE / 2 + 1);
  const mel = (f: number) => 2595 * Math.log10(1 + f / 700), lo = mel(30), hi = mel(8000), edge = Array.from({ length: BANDS + 2 }, (_, i) => 700 * (10 ** ((lo + ((hi - lo) * i) / (BANDS + 1)) / 2595) - 1)), hann = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
  const tri = Array.from({ length: BANDS }, (_, b) => {
    const [l, c, r] = [edge[b], edge[b + 1], edge[b + 2]], w: [number, number][] = [];
    for (let k = 0; k <= SIZE / 2; k++) {
      const f = (k * RATE) / SIZE, v = Math.min((f - l) / (c - l), (r - f) / (r - c));
      if (v > 0) w.push([k, v]);
    }
    return w;
  });
  const first = Int32Array.from(tri, (w) => w[0]?.[0] ?? 0), weights = tri.map((w) => Float64Array.from(w, (q) => q[1]));
  const N = x.length, mirror = (i: number) => (i < 0 ? -i : i >= N ? 2 * N - 2 - i : i);
  if (N < SIZE) return new Uint8Array(0);
  for (let t = 0; t < T; t++) {
    const from = t * STEP - SIZE / 2;
    if (from >= 0 && from + SIZE <= N) for (let i = 0; i < SIZE; i++) frame[i] = x[from + i] * hann[i];
    else for (let i = 0; i < SIZE; i++) frame[i] = x[mirror(from + i)] * hann[i];
    fft.power(frame, power);
    for (let b = 0; b < BANDS; b++) {
      let s = 0;
      const w = weights[b];
      for (let j = 0, k = first[b]; j < w.length; j++) s += power[k + j] * w[j];
      out[t * BANDS + b] = Math.max(0, Math.min(255, ((10 * Math.log10(Math.max(s, 1e-9)) + 70) / 110) * 255));
    }
  }
  return out;
}

/** The mean of what was heard over every bar: n x 96. */
export function heardPerBar(heard: Float32Array, start: readonly number[], dur: number): Float32Array {
  const n = heard.length / HEARD, sum = new Float64Array((n + 1) * HEARD), out = new Float32Array(start.length * HEARD);
  for (let i = 0; i < n * HEARD; i++) sum[i + HEARD] = sum[i] + heard[i];
  const place = (t: number) => Math.max(0, Math.min(n, t * HEARD_HZ)), upTo = (p: number, c: number) => {
    const k = Math.min(n - 1, Math.floor(p));
    return n ? sum[k * HEARD + c] + (p - k) * (sum[(k + 1) * HEARD + c] - sum[k * HEARD + c]) : 0;
  };
  start.forEach((s, i) => {
    const a = place(s), b = place(start[i + 1] ?? dur), w = Math.max(b - a, 0.5);
    for (let c = 0; c < HEARD; c++) out[i * HEARD + c] = (upTo(b, c) - upTo(a, c)) / w;
  });
  return out;
}
