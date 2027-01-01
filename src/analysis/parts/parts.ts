import type { BarInputs } from '../catchy/inputs';
import { VOICE_HZ } from '../catchy/voice';
import type { SectionLabel } from '../model';
import type { BarFeatures } from '../structure';
import { candidates, saidOf } from './candidates';
import { bestOf, chances } from './chooser';
import { findDrops } from './drops';
import type { Ears } from './ears';
import habits from './habits.json';
import { HEARD } from './hearing';
import names from './inputs.json';
import { along, likeness } from './likeness';
import { lyricsOf, lyricsPerBar, readLyrics, type TimedLine } from './lyrics';
import { clip, logSoftmax, quantileOf, unpack } from './maths';
import { CATCHY, FINE, FINE_NAMES, HOOK, OUTS } from './net';
import { runPassageNets, type Passages } from './passageNet';
import { passageInputs } from './passages';
import { bestPath, shareEvidence, type Habits, type Stretch } from './path';

/**
 * The parts of a song (sections with names, the catchy part, the hook, the drops), worked out from its sound, and from its
 * timed lyrics when it has them. General rules only: nothing here knows any song. How well it does, and how it was taught:
 * .claude/plans/CATCHY-ACCURACY-2027-01-01.md.
 */
export type PartsFacts = {
  bars: BarFeatures;
  start: readonly number[];
  durationSec: number;
  /** barInputs() of the song, and how new each bar line sounds. */
  x: BarInputs;
  novelty: ArrayLike<number>;
  /** insideLine() of the song. */
  inside: ArrayLike<number>;
  /** heardPerBar() of the song, n x 96. */
  heard: Float32Array;
  lines?: readonly TimedLine[] | null;
  title?: string;
};
export type PartsResult = {
  sections: (Pick<Stretch, 'from' | 'to'> & { label: SectionLabel })[];
  drops: { bar: number; conf: number }[];
  catchy: { from: number; to: number; hook: number; first: { from: number; to: number } } | null;
  /** Did timed lyrics help? */
  words: boolean;
};
/** How much somebody is mid-line in each quarter of every bar, n x 4. */
export function voicePerQuarter(inside: ArrayLike<number>, start: readonly number[], dur: number): Float32Array {
  const n = start.length, out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const s = start[i], w = (start[i + 1] ?? dur) - s;
    for (let q = 0; q < 4; q++) {
      const a = Math.trunc(VOICE_HZ * (s + (w * q) / 4)), b = Math.min(inside.length, Math.max(a + 1, Math.trunc(VOICE_HZ * (s + (w * (q + 1)) / 4))));
      let sum = 0;
      for (let k = a; k < b; k++) sum += unpack(inside[k]);
      out[i * 4 + q] = b > a ? sum / (b - a) : 0;
    }
  }
  return out;
}

const meanOf = (all: Passages[]): Float32Array => all[0].z.map((_, i) => all.reduce((s, p) => s + p.z[i], 0) / all.length);
/** How much somebody is in the middle of a sung line at a time, 0-3 (around the end of the song: nobody). */
export function midLine(inside: ArrayLike<number>, t: number): number {
  const i = Math.trunc(t * VOICE_HZ), a = Math.max(0, i - 3), b = i + 4;
  if (i >= inside.length - 5) return 0;
  let s = 0;
  for (let k = a; k < b; k++) s += unpack(inside[k]);
  return clip(s / (b - a), 0, 3);
}

/** Everything the networks are shown, and their answers (exported for the comparison with the study). */
export function listen({ net, times }: Ears, f: PartsFacts) {
  const { heard } = f, n = f.start.length, v = (k: string) => net.get(`scale.${k}`)!.v, mu = v('mu'), sd = v('sd'), em = v('em'), es = v('es'), like = likeness(f.bars, n), voice4 = voicePerQuarter(f.inside, f.start, f.durationSec), voice = Float32Array.from({ length: n }, (_, i) => (voice4[i * 4] + voice4[i * 4 + 1] + voice4[i * 4 + 2] + voice4[i * 4 + 3]) / 4);
  const raw = [f.bars.energy, f.bars.bass, f.bars.high].map((x) => Float64Array.from(x, unpack)), top = raw.map((x) => quantileOf(x.slice(0, n), 0.9)), level = new Float32Array(n * 3), loud = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) (loud[i * 3 + c] = raw[c][i]), (level[i * 3 + c] = clip((raw[c][i] - top[c]) / 10, -4, 1));
  const extra = passageInputs({ loud, voice, like }), lyrics = f.lines?.length ? readLyrics(f.lines, f.title ?? '') : null, text = lyrics && lyricsPerBar(lyrics, f.start, f.durationSec);
  const cols: ((i: number) => number)[] = (names as string[]).map((k) => (k === 'nov' ? (i) => f.novelty[i] : (i) => f.x[k][i]));
  for (let c = 0; c < 3; c++) cols.push((i) => level[i * 3 + c]);
  for (let c = 0; c < 12; c++) cols.push((i) => like.z[i * 12 + c]);
  for (let c = 0; c < 4; c++) cols.push((i) => voice4[i * 4 + c] / 3);
  cols.push((i) => (i ? f.start[i] - f.start[i - 1] : 0));
  // What was heard, as it is and against the song's own usual.
  const own = new Float32Array(n * HEARD), dir = new Float32Array(n * HEARD);
  for (let c = 0; c < HEARD; c++) {
    let m = 0, s = 0;
    for (let i = 0; i < n; i++) m += heard[i * HEARD + c] / n;
    for (let i = 0; i < n; i++) s += (heard[i * HEARD + c] - m) ** 2;
    s = Math.sqrt(s / (n - 1)) + 0.05;
    for (let i = 0; i < n; i++) own[i * HEARD + c] = (heard[i * HEARD + c] - m) / s;
  }
  for (let i = 0; i < n; i++) {
    const r = Math.hypot(...own.subarray(i * HEARD, (i + 1) * HEARD)) || 1;
    for (let c = 0; c < HEARD; c++) dir[i * HEARD + c] = own[i * HEARD + c] / r;
  }
  const near = new Float32Array(n * n), same = new Float32Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    near[i * n + j] = Math.exp(-Math.hypot(level[i * 3] - level[j * 3], level[i * 3 + 1] - level[j * 3 + 1], level[i * 3 + 2] - level[j * 3 + 2]));
    let s = 0;
    for (let c = 0; c < HEARD; c++) s += dir[i * HEARD + c] * dir[j * HEARD + c];
    same[i * n + j] = s;
  }
  const alike = [like.harmony, like.colour, near, along(like.both, n, 0, 4, false), along(like.both, n, -3, 1, false), along(like.both, n, 0, 8, false)], A = cols.length, B = A + extra.length;
  const ask = (family: string, words: typeof text) => {
    const W = B + (words ? 7 : 0), x = new Float32Array(n * (W + 2 * HEARD)), w = W + 2 * HEARD, all = [...alike, ...(words ? [words.like] : []), same], M = new Float32Array(n * n * all.length);
    for (let i = 0; i < n; i++) {
      cols.forEach((g, c) => (x[i * w + c] = clip((unpack(g(i)) - mu[c]) / sd[c], -5, 5)));
      extra.forEach((g, c) => (x[i * w + A + c] = clip((g[i] - em[c]) / es[c], -5, 5)));
      if (words) for (let c = 0; c < 7; c++) x[i * w + B + c] = words.f[i * 7 + c] * 2;
      for (let c = 0; c < HEARD; c++) (x[i * w + W + c] = clip(heard[i * HEARD + c], -5, 5)), (x[i * w + W + HEARD + c] = clip(own[i * HEARD + c], -5, 5));
    }
    all.forEach((y, c) => {
      for (let k = 0; k < n * n; k++) M[k * all.length + c] = y[k];
    });
    return runPassageNets(net, family, times, x, w, M, all.length, f.start, f.durationSec);
  };
  // (with words four families answer, without them the two that never saw any)
  const a = ask('s', null), b = ask('s0', null), c = text && ask('wa', text), d = text && ask('wb', text), z = meanOf(c && d ? [c, d, a, b] : [a, b]);
  const path = bestPath(shareEvidence(z, like), f.start, habits as unknown as Habits), C = candidates({ start: f.start, dur: f.durationSec, z, voice4, loud, alike: like.both, path });
  const columns = [...C.cols, ...(lyrics && c && d ? [...lyricsOf(C, lyrics), ...saidOf(C, c), ...saidOf(C, d), ...saidOf(C, a)] : [...saidOf(C, a), ...saidOf(C, b)])], chance = C.count ? chances(net, lyrics ? 'cw' : 'cs', columns) : null;
  return { z, path, C, columns, chance, best: chance && bestOf(C, chance, (t) => midLine(f.inside, t)), words: !!lyrics, a, c, voice, level, like };
}

/** The bar with the hook: where the networks hear it, or the start of the catchy part, within 5 s. */
function hookOf(z: Float32Array, start: readonly number[]): number {
  const n = start.length, col = (q: number) => logSoftmax(Array.from({ length: n }, (_, i) => z[i * OUTS + q])), a = col(CATCHY), h = col(HOOK);
  let hook = 0, most = -Infinity;
  for (let i = 0; i < n; i++) {
    let s = 1e-3 * Math.exp(h[i]);
    for (let j = 0; j < n; j++) if (Math.abs(start[i] - start[j]) <= 5) s += Math.exp(h[j]) + 0.5 * Math.exp(a[j]);
    if (s > most) (most = s), (hook = i);
  }
  return hook;
}

/** The name to show for a stretch, from the finer names the network gave its bars. */
function labelOf(s: Stretch, k: number, count: number, z: Float32Array): SectionLabel {
  const sum = new Float64Array(FINE_NAMES.length);
  for (let i = s.from; i < s.to; i++) logSoftmax(z, i * OUTS + FINE, FINE_NAMES.length).forEach((v, q) => (sum[q] += v));
  const v = (name: (typeof FINE_NAMES)[number]) => sum[FINE_NAMES.indexOf(name)];
  if (s.name === 0) return k * 2 < count ? 'intro' : 'outro';
  if (s.name === 1) return 'instrumental';
  if (s.name === 2) return v('build') > v('prechorus') ? 'build' : 'prechorus';
  if (s.name === 3) return v('drop') > Math.max(v('chorus'), v('postchorus')) ? 'drop' : 'chorus';
  return v('bridge') > v('verse') ? 'bridge' : 'verse';
}

export function songParts(ears: Ears, f: PartsFacts): PartsResult {
  const { z, path, best, words, level, voice, like } = listen(ears, f);
  return {
    sections: path.map((s, k) => ({ from: s.from, to: s.to, label: labelOf(s, k, path.length, z) })),
    drops: findDrops({ level, voice, z: like.z, x: { ...f.x, nov: f.novelty }, start: f.start }),
    catchy: best && { from: best.from, to: best.to, hook: hookOf(z, f.start), first: best.first },
    words,
  };
}
