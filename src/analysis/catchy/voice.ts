import type { FrameFeatures } from '../features';
import net from './voice.json';

/**
 * Is somebody in the middle of a sung line? Four very small networks over the frame features, ten times a second; what they
 * say is averaged. Taught only with the times of published timed lyrics: shortly after a line starts it is being sung, just
 * before the next one starts it is over.
 */
export const VOICE_HZ = 10;
type Layer = [number[], number[]];
type Net = { in: Layer; mid: [number, number[], number[]][]; out: Layer };
const { w: W, c: C, nets } = net as unknown as { w: number; c: number; nets: Net[] };

function quantile(x: Float32Array, q: number) {
  const s = Float32Array.from(x).sort(), p = q * (s.length - 1), i = Math.floor(p);
  return s[i] + (p - i) * ((s[i + 1] ?? s[i]) - s[i]);
}

/** What the networks see: rows of 43 numbers, one row per tenth of a second (exported for the comparison with the study). */
export function voiceInputs(f: FrameFeatures): { x: Float32Array; m: number } {
  const m = Math.max(1, Math.floor(f.durationSec * VOICE_HZ)), R = 29, raw = new Float32Array(m * R), seen = new Float32Array(m);
  for (let i = 0; i < f.n; i++) {
    const k = Math.min(m - 1, Math.floor((f.t0 + i / f.fps) * VOICE_HZ)), b = k * R;
    seen[k]++;
    raw[b] += f.energy[i];
    raw[b + 1] += f.bass[i];
    raw[b + 2] += f.high[i];
    raw[b + 3] += f.onset[i];
    let top = 0;
    for (let q = 0; q < 12; q++) {
      const h = f.chroma[i * 12 + q];
      raw[b + 5 + q] += h;
      top = Math.max(top, h);
      raw[b + 17 + q] += f.mfcc[i * 12 + q];
    }
    raw[b + 4] += top;
  }
  for (let k = 0; k < m; k++) for (let q = 0; q < R; q++) raw[k * R + q] = seen[k] ? raw[k * R + q] / seen[k] : k ? raw[(k - 1) * R + q] : q < 3 ? -100 : 0;
  const col = (q: number) => Float32Array.from({ length: m }, (_, k) => raw[k * R + q]);
  const loud = [0, 1, 2].map((q) => quantile(col(q), 0.9));
  const mean = new Float64Array(12), sd = new Float64Array(12);
  for (let q = 0; q < 12; q++) {
    for (let k = 0; k < m; k++) mean[q] += raw[k * R + 17 + q] / m;
    for (let k = 0; k < m; k++) sd[q] += (raw[k * R + 17 + q] - mean[q]) ** 2 / m;
    sd[q] = Math.sqrt(sd[q]) + 1e-3;
  }
  const x = new Float32Array(m * W);
  for (let k = 0; k < m; k++) {
    const r = k * R;
    let o = k * W;
    const put = (v: number) => (x[o++] = Math.max(-6, Math.min(6, v || 0)));
    for (let q = 0; q < 3; q++) put((raw[r + q] - loud[q]) / 10);
    put(raw[r + 3] / 5);
    for (let q = 4; q < 17; q++) put(raw[r + q] * 4);
    put((raw[r + 1] - raw[r]) / 10);
    put((raw[r + 2] - raw[r]) / 10);
    for (let q = 0; q < 12; q++) put((raw[r + 17 + q] - mean[q]) / sd[q]);
    for (let q = 0; q < 12; q++) put(raw[r + 17 + q] / 10);
  }
  return { x, m };
}

/** Three points `d` apart, `a` numbers in, `b` out, rows of time. */
function conv(x: Float32Array, m: number, a: number, b: number, [w, bias]: Layer, d: number): Float32Array {
  const y = new Float32Array(m * b);
  for (let k = 0; k < m; k++)
    for (let o = 0; o < b; o++) {
      let s = bias[o];
      for (let t = 0; t < 3; t++) {
        const at = k + (t - 1) * d;
        if (at < 0 || at >= m) continue;
        for (let i = 0; i < a; i++) s += x[at * a + i] * w[(o * a + i) * 3 + t];
      }
      y[k * b + o] = s;
    }
  return y;
}

/** Above 0: more likely inside a sung line than not. Ten values a second. */
export function insideLine(f: FrameFeatures): Float32Array {
  const { x, m } = voiceInputs(f), out = new Float32Array(m);
  for (const n of nets) {
    let h = conv(x, m, W, C, n.in, 1).map((v) => Math.max(0, v));
    for (const [d, w, b] of n.mid) {
      const y = conv(h, m, C, C, [w, b], d);
      h = h.map((v, i) => v + Math.max(0, y[i]));
    }
    for (let k = 0; k < m; k++) {
      let s = n.out[1][0];
      for (let i = 0; i < C; i++) s += h[k * C + i] * n.out[0][i];
      out[k] += s / nets.length;
    }
  }
  return out;
}
