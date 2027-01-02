/**
 * The net that listens: 80 bands of sound, 50 times a second, in; 96 numbers about what is heard, 5 times a second, out.
 * Everything in it is one big multiplication of tables (`times`), so that only that one has to be fast.
 */
import { ask } from '../quick/quick';
import type { Times } from './times';
export const BANDS = 80, MEL_HZ = 50, HEARD = 96, HEARD_HZ = 5;
type Table = { shape: number[]; v: Float32Array };
/** Every table of numbers by its name. */
export type NumberFile = { has(name: string): boolean; get(name: string): Table | undefined };

/** The file: how long the list is, the list, then the numbers (8 bits with one scale per output, or 32-bit). */
export function openNumbers(file: ArrayBuffer): NumberFile {
  const long = new DataView(file).getUint32(0, true), list = new Map((JSON.parse(new TextDecoder().decode(new Uint8Array(file, 4, long))) as [string, number[], number, number][]).map((x) => [x[0], x])), from = 4 + long, open: Map<string, Table> = new Map();
  return {
    has: (name) => list.has(name),
    // (most tables are only read by the quick program: here each is unpacked when it is first asked for)
    get(name) {
      const was = open.get(name), x = list.get(name);
      if (was || !x) return was;
      const [, shape, bits, at] = x, n = shape.reduce((a, b) => a * b, 1);
      let v: Float32Array;
      if (bits === 32) v = new Float32Array(file.slice(from + at, from + at + 4 * n));
      else {
        const rows = shape[0], w = n / rows, scale = new Float32Array(file.slice(from + at, from + at + 4 * rows)), q = new Int8Array(file, from + at + 4 * rows, n);
        v = new Float32Array(n);
        for (let i = 0; i < n; i++) v[i] = q[i] * scale[(i / w) | 0];
      }
      const t = { shape, v };
      open.set(name, t);
      return t;
    },
  };
}

/** x * (the share of a bell curve below x), from a table: the curve bends nowhere quickly. */
const STEP = 1 / 128, REACH = 6, curve = new Float32Array((2 * REACH) / STEP + 2);
{
  let sum = 0;
  const bell = (x: number) => Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);
  for (let i = 0; i < curve.length; i++) {
    const x = -REACH + i * STEP;
    curve[i] = x * sum;
    sum += ((bell(x) + 4 * bell(x + STEP / 2) + bell(x + STEP)) * STEP) / 6;
  }
}
function bend<T extends Float32Array>(v: T): T {
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    if (x <= -REACH) v[i] = 0;
    else if (x < REACH) {
      const p = (x + REACH) / STEP, k = p | 0;
      v[i] = curve[k] + (p - k) * (curve[k + 1] - curve[k]);
    }
  }
  return v;
}

/** The picture part: patches of bands x time become one row of numbers per moment (25 a second). */
export function look(net: NumberFile, mel: Uint8Array, T: number, times: Times) {
  const t = (k: string) => net.get(k)!;
  let x = new Float32Array(T * BANDS), deep = 1, high = BANDS, wide = T;
  for (let i = 0; i < x.length; i++) x[i] = (mel[i] - 128) / 50;
  for (const [name, tall, skip] of [['p.0', 5, 1], ['p.3', 3, 2], ['p.6', 3, 1]] as const) {
    const w = t(`${name}.weight`), out = w.shape[0], h = Math.ceil(high / 2), n = Math.ceil(wide / skip), K = deep * tall * 3, pad = tall >> 1, y = new Float32Array(n * h * out), PART = 64, rows = new Float32Array(PART * h * K);
    for (let a = 0; a < n; a += PART) {
      const m = Math.min(PART, n - a);
      rows.fill(0);
      for (let i = 0; i < m; i++) for (let f = 0; f < h; f++) for (let p = 0; p < tall; p++) {
        const g = 2 * f + p - pad;
        if (g < 0 || g >= high) continue;
        for (let q = 0; q < 3; q++) {
          const s = (a + i) * skip + q - 1;
          if (s < 0 || s >= wide) continue;
          for (let c = 0, from = (s * high + g) * deep, to = (i * h + f) * K + p * 3 + q; c < deep; c++) rows[to + c * tall * 3] = x[from + c];
        }
      }
      times(rows, m * h, K, w.v, out, t(`${name}.bias`).v, y, a * h * out);
    }
    (x = bend(y)), (deep = out), (high = h), (wide = n);
  }
  // (one row per moment: all bands of the first kind, then of the second, ...)
  const flat = new Float32Array(x.length);
  for (let i = 0; i < wide; i++) for (let f = 0; f < high; f++) for (let c = 0; c < deep; c++) flat[i * deep * high + c * high + f] = x[(i * high + f) * deep + c];
  return { v: flat, n: wide, K: deep * high };
}

/** So many rows of the sound are looked at together, with a few more on both sides that are only looked past (a long mix must not fill the memory). */
const PIECE = 1000, PAST = 8, ROWS = 1024;
/** `mel`: rows of 80 numbers, 0-255. The answer has one row of 96 per ten rows. */
export function hear(net: NumberFile, mel: Uint8Array, times: Times): Float32Array {
  const fast = ask((q) => q.hear(mel));
  if (fast) return fast;
  const T = Math.floor(mel.length / BANDS / 10) * 10, t = (k: string) => net.get(k)!;
  if (!T) return new Float32Array(0);
  const C = t('i.weight').shape[0], line = (v: Float32Array, rows: number, K: number, name: string) => {
    const w = t(`${name}.weight`), y = new Float32Array(rows * w.shape[0]);
    times(v, rows, K, w.v, w.shape[0], t(`${name}.bias`).v, y, 0);
    return y;
  };
  let n = T / 2, h = new Float32Array(n * C);
  for (let a = 0; a < T; a += PIECE) {
    const from = Math.max(0, a - PAST), to = Math.min(T, a + PIECE + PAST), seen = look(net, mel.subarray(from * BANDS, to * BANDS), to - from, times), own = line(seen.v, seen.n, seen.K, 'i'), skip = (a - from) / 2;
    h.set(own.subarray(skip * C, (skip + Math.min(PIECE, T - a) / 2) * C), (a / 2) * C);
  }
  const block = (name: string, d: number) => {
    const w = t(`${name}.a.weight`).v, b = t(`${name}.a.bias`).v, y = new Float32Array(n * C), turned = Float32Array.from({ length: 5 * C }, (_, k) => w[(k % C) * 5 + Math.floor(k / C)]);
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < C; c++) y[i * C + c] = b[c];
      for (let q = 0; q < 5; q++) {
        const s = i + (q - 2) * d;
        if (s >= 0 && s < n) for (let c = 0, to = i * C, at = s * C, k = q * C; c < C; c++) y[to + c] += h[at + c] * turned[k + c];
      }
    }
    let m = 0, v = 0;
    for (let i = 0; i < y.length; i++) m += y[i];
    m /= y.length;
    for (let i = 0; i < y.length; i++) v += (y[i] - m) ** 2;
    const sd = Math.sqrt(v / y.length + 1e-5), g = t(`${name}.n.weight`).v, e = t(`${name}.n.bias`).v, k = t(`${name}.g`).v;
    for (let i = 0; i < n; i++) for (let c = 0; c < C; c++) y[i * C + c] = ((y[i * C + c] - m) / sd) * g[c] + e[c];
    for (let a = 0; a < n; a += ROWS) {
      const m = Math.min(ROWS, n - a), z = line(bend(line(y.subarray(a * C, (a + m) * C), m, C, `${name}.b`)), m, 3 * C, `${name}.d`);
      for (let i = 0; i < m; i++) for (let c = 0; c < C; c++) h[(a + i) * C + c] += k[c] * z[i * C + c];
    }
  };
  for (let i = 0; net.has(`x.${i}.g`); i++) block(`x.${i}`, [1, 2, 4][i % 3]);
  // Five moments become one.
  const m = Math.floor(n / 5), five = new Float32Array(m * C * 5);
  for (let i = 0; i < m; i++) for (let q = 0; q < 5; q++) for (let c = 0; c < C; c++) five[(i * C + c) * 5 + q] = h[(i * 5 + q) * C + c];
  (h = line(five, m, C * 5, 'dn')), (n = m);
  for (let i = 0; net.has(`y.${i}.g`); i++) block(`y.${i}`, [1, 2, 4, 8][i % 4]);
  return line(h, n, C, 'o');
}
