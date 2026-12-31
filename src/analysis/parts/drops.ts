import type { BarInputs } from '../catchy/inputs';
import trees from './drops.json';
import { clip, rankOf } from './maths';

/**
 * Where the beat drops: small decision trees over what loudness, bass, highs, voice and colour do in the bars before and
 * after a line. Half (0.5) is as sure as a drop has to be. The best places are at least 6 s apart.
 */
type Trees = { limit: number; base: number; names: string[]; trees: number[][][] };
const model = trees as unknown as Trees;
const APART = 6, MOST = 8;
export type DropFacts = { /** n x 3: loudness, bass, highs under the song's loud level, tens of dB. */ level: Float32Array; voice: ArrayLike<number>; /** n x 12 */ z: ArrayLike<number>; x: BarInputs; start: readonly number[] };

/** How much each bar looks like a drop, 0..1 (exported for the comparison with the study). */
export function dropChances({ level, voice, z, x, start }: DropFacts): Float64Array {
  const n = start.length, bars = Array.from({ length: n }, (_, i) => i), lane = (c: number) => bars.map((i) => level[i * 3 + c]), all = lane(0), bass = lane(1), high = lane(2);
  const kinds: Record<string, ArrayLike<number>> = { all, bass, high, voice, bassvs: bass.map((v, i) => v - all[i]), highvs: high.map((v, i) => v - all[i]) };
  // (past the ends the first / last bar goes on)
  const mean = (v: ArrayLike<number>, i: number, a: number, b: number) => {
    let s = 0;
    for (let d = a; d < b; d++) s += v[clip(i + d, 0, n - 1)];
    return s / (b - a);
  };
  const jump = (v: ArrayLike<number>, w: number) => bars.map((i) => mean(v, i, 0, w) - mean(v, i, -w, 0)), share = (v: ArrayLike<number>) => rankOf(v).map((r) => r / n);
  const make = (name: string): ArrayLike<number> => {
    if (name.startsWith('x_')) return x[name.slice(2)];
    const [kind, what] = name.split('_'), w = Number(name.match(/\d+$/)?.[0]);
    if (!what) return bars.map((i) => Math.sqrt(Array.from({ length: 12 }, (_, c) => bars.reduce((s, _b, d) => (d < w ? s + (z[clip(i + d, 0, n - 1) * 12 + c] - z[clip(i - 1 - d, 0, n - 1) * 12 + c]) / w : s), 0) ** 2).reduce((a, b) => a + b, 0)));
    const v = kinds[kind], after8 = () => bars.map((i) => mean(v, i, 0, 8));
    if (what.startsWith('jump')) return jump(v, w);
    if (what === 'rank8') return share(after8());
    if (what === 'rankj4') return share(jump(v, 4));
    if (what === 'best8') return ((m) => m.map((a) => a - Math.max(...m)))(after8());
    if (what === 'minafter4') return bars.map((i) => Math.min(...[0, 1, 2, 3].map((d) => v[clip(i + d, 0, n - 1)])));
    if (what.startsWith('after')) return bars.map((i) => mean(v, i, 0, w));
    throw new Error(`No such number: ${name}`);
  };
  const cols = model.names.map(make);
  return Float64Array.from(bars, (i) => {
    let s = model.base;
    for (const t of model.trees) {
      let k = t[0];
      while (k[0] >= 0) k = t[Math.fround(cols[k[0]][i]) <= k[1] ? k[2] : k[3]];
      s += k[4];
    }
    return 1 / (1 + Math.exp(-s));
  });
}
/** The drops as bars, in order, each with how sure it is. Under `least` they are left out. */
export function findDrops(f: DropFacts, least = 0.3): { bar: number; conf: number }[] {
  const p = dropChances(f), out: { bar: number; conf: number }[] = [], t = model.limit;
  for (const i of Array.from(p.keys()).sort((a, b) => p[b] - p[a] || a - b)) {
    const conf = p[i] < t ? (0.5 * p[i]) / t : 0.5 + (0.5 * (p[i] - t)) / (1 - t);
    if (conf < least || out.length >= MOST) break;
    if (out.every((d) => Math.abs(f.start[d.bar] - f.start[i]) > APART)) out.push({ bar: i, conf });
  }
  return out.sort((a, b) => a.bar - b.bar);
}
