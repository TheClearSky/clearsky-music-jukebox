import { clip } from './maths';
import type { NumberFile } from './hearing';
import { OUTS } from './net';
import { ask } from '../quick/quick';
import type { Times } from './times';

/**
 * The network that looks at a whole song, bar by bar, and says per bar what it is (OUTS numbers, see net.ts) and for every
 * passage, from bar i to bar j, how much it is THE catchy one. Several of them answer, and the mean counts.
 */
export const BAR = 4;
const UV = 8, BUCKETS = 24;
/** `bar`: n x 4, catchy line / end / lead-up / inside; `pair`: n x n, from bar i up to and with bar j, -Infinity where it may not be. */
export type Passages = { n: number; z: Float32Array; bar: Float32Array; pair: Float32Array };
/** A catchy passage is this long, in seconds. */
export const SHORTEST = 8, LONGEST = 260;

export function runPassageNets(net: NumberFile, family: string, times: Times, x: Float32Array, wide: number, M: Float32Array, ch: number, start: readonly number[], dur: number): Passages {
  const fast = ask((q) => q.passages(family, x, wide, M, ch, start, dur));
  if (fast) return { n: start.length, ...fast };
  const n = start.length, z = new Float32Array(n * OUTS), bar = new Float32Array(n * BAR), pair = new Float32Array(n * n), slot = new Uint8Array(n * n).fill(255);
  for (let i = 0; i < n; i++) for (let j = i; j < n; j++) {
    const d = (start[j + 1] ?? dur) - start[i];
    if (d >= SHORTEST && d <= LONGEST) slot[i * n + j] = clip(Math.floor(Math.log2(d / 6) * 4.4), 0, BUCKETS - 1);
  }
  // (a mix of an hour has so many bars that fewer of them must do)
  let many = 0;
  while (net.has(`${family}.${many}.T`) && many < (n > 900 ? 1 : n > 450 ? 2 : Infinity)) many++;
  for (let m = 0; m < many; m++) one(net, `${family}.${m}.`, times, x, wide, M, ch, n, slot, many, z, bar, pair);
  for (let k = 0; k < n * n; k++) if (slot[k] === 255) pair[k] = -Infinity;
  return { n, z, bar, pair };
}

const kept: Float32Array[] = [];
const desk = (i: number, size: number) => (kept[i]?.length >= size ? kept[i] : (kept[i] = new Float32Array(size))).subarray(0, size);
function one(net: NumberFile, name: string, times: Times, x: Float32Array, wide: number, M: Float32Array, ch: number, n: number, slot: Uint8Array, many: number, zs: Float32Array, bars: Float32Array, pairs: Float32Array) {
  const w = (k: string) => net.get(name + k)!.v, D = net.get(`${name}n0.i.weight`)!.shape[0], H = net.get(`${name}n0.b.0.rel`)!.shape[0], dh = D / H;
  const line = (v: Float32Array, K: number, k: string) => {
    const b = w(`${k}.bias`), y = new Float32Array(n * b.length);
    times(v, n, K, w(`${k}.weight`), b.length, b, y, 0);
    return y;
  };
  const norm = (v: Float32Array, k: string) => {
    const g = w(`${k}.weight`), b = w(`${k}.bias`), y = new Float32Array(n * D);
    for (let i = 0; i < n; i++) {
      let m = 0, s = 0;
      for (let c = 0; c < D; c++) m += v[i * D + c] / D;
      for (let c = 0; c < D; c++) s += (v[i * D + c] - m) ** 2 / D;
      s = Math.sqrt(s + 1e-5);
      for (let c = 0; c < D; c++) y[i * D + c] = ((v[i * D + c] - m) / s) * g[c] + b[c];
    }
    return y;
  };
  const add = (a: Float32Array, b: Float32Array) => {
    for (let i = 0; i < a.length; i++) a[i] += b[i];
  };
  const h = line(x, wide, 'n0.i'), both = (n * (n + 1)) / 2, half = desk(0, both * ch);
  for (let i = 0, p = 0; i < n; i++) for (let j = i; j < n; j++, p += ch) for (let c = 0; c < ch; c++) half[p + c] = M[(i * n + j) * ch + c];
  let turned = new Int32Array(0);
  const pull = new Float64Array(n), got = new Float64Array(dh);
  for (let l = 0; net.has(`${name}n0.b.${l}.rel`); l++) {
    const B = `n0.b.${l}`, Q = line(norm(h, `${B}.n1`), D, `${B}.qkv`), rel = w(`${B}.rel`), reach = (rel.length / H - 1) / 2, y = new Float32Array(n * D), root = 1 / Math.sqrt(dh);
    // How much two bars look at each other for being alike: goes both ways, so half is worked out.
    const a = w(`${B}.s1.bias`), mid = desk(1, both * a.length), steer = desk(2, both * H);
    times(half, both, ch, w(`${B}.s1.weight`), a.length, a, mid, 0);
    for (let i = 0; i < mid.length; i++) if (mid[i] < 0) mid[i] = 0;
    times(mid, both, a.length, w(`${B}.s2.weight`), H, w(`${B}.s2.bias`), steer, 0);
    const at = (i: number, j: number) => (i <= j ? i * n - (i * (i - 1)) / 2 + j - i : j * n - (j * (j - 1)) / 2 + i - j);
    const turn = l ? turned : (turned = Int32Array.from({ length: n * n }, (_, k) => at(Math.floor(k / n), k % n) * H)), ends = 2 * reach;
    for (let i = 0; i < n; i++) for (let q = 0; q < H; q++) {
      let top = -Infinity, sum = 0;
      const own = i * 3 * D + q * dh, zero = q * (2 * reach + 1) + reach;
      for (let j = 0; j < n; j++) {
        let s = 0;
        const d = j - i + reach;
        for (let p = own, r = j * 3 * D + D + q * dh, end = own + dh; p < end; p += 4, r += 4) s += Q[p] * Q[r] + Q[p + 1] * Q[r + 1] + Q[p + 2] * Q[r + 2] + Q[p + 3] * Q[r + 3];
        pull[j] = s * root + steer[turn[i * n + j] + q] + rel[zero - reach + (d < 0 ? 0 : d > ends ? ends : d)];
        if (pull[j] > top) top = pull[j];
      }
      for (let j = 0; j < n; j++) {
        const v = pull[j] - top;
        sum += pull[j] = v < -20 ? 0 : Math.exp(v);
      }
      got.fill(0);
      for (let j = 0; j < n; j++) {
        const p = pull[j] / sum;
        if (p > 1e-7) for (let k = 0, v = j * 3 * D + 2 * D + q * dh; k < dh; k++) got[k] += p * Q[v + k];
      }
      for (let k = 0, o = i * D + q * dh; k < dh; k++) y[o + k] = got[k];
    }
    add(h, line(y, D, `${B}.o`));
    const cw = w(`${B}.cv.weight`), cb = w(`${B}.cv.bias`), c = new Float32Array(n * D);
    for (let i = 0; i < n; i++) for (let k = 0; k < D; k++) {
      let s = cb[k];
      for (let d = 0; d < 5; d++) if (i + d - 2 >= 0 && i + d - 2 < n) s += h[(i + d - 2) * D + k] * cw[k * 5 + d];
      c[i * D + k] = s;
    }
    add(h, c);
    const f = line(norm(h, `${B}.n2`), D, `${B}.f1`);
    for (let i = 0; i < f.length; i++) if (f[i] < 0) f[i] = 0;
    add(h, line(f, 2 * D, `${B}.f2`));
  }
  const e = norm(h, 'n0.n'), z = line(e, D, 'n0.o'), q = line(e, D, 'q'), R = q.length / n, T = w('T'), sum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sum[i + 1] = sum[i] + q[i * R + 2];
  for (let i = 0; i < z.length; i++) zs[i] += z[i] / many;
  for (let i = 0; i < n; i++) for (let c = 0; c < BAR; c++) bars[i * BAR + c] += q[i * R + 3 + c] / many;
  for (let i = 0; i < n; i++) for (let j = i; j < n; j++) {
    if (slot[i * n + j] === 255) continue;
    let s = 0;
    for (let k = 0; k < UV; k++) s += q[i * R + 7 + k] * q[j * R + 7 + UV + k];
    pairs[i * n + j] += (q[i * R] + q[j * R + 1] + s / Math.sqrt(UV) + 0.25 * (sum[j + 1] - sum[i]) + T[slot[i * n + j]]) / many;
  }
}
