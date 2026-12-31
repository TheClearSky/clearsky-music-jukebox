import type { BarInputs } from '../catchy/inputs';
import { VOICE_HZ } from '../catchy/voice';
import type { SectionLabel } from '../model';
import type { BarFeatures } from '../structure';
import { chooseParts } from './choose';
import { findDrops } from './drops';
import habits from './habits.json';
import { along, likeness } from './likeness';
import { clip, logSoftmax, quantileOf, unpack } from './maths';
import file from './net.json';
import { FINE, FINE_NAMES, OUTS, runNet, type NetFile } from './net';
import { passageInputs } from './passages';
import { bestPath, shareEvidence, type Habits, type Stretch } from './path';
import { wordInputs, type TimedLine } from './words';

/**
 * The parts of a song (sections with names, the catchy part, the hook, the drops), worked out from its sound, and from its
 * timed lyrics when it has them. General rules only: nothing here knows any song. How well it does, and how it was taught:
 * .claude/plans/LEARN-SECTIONS-2026-12-31.md.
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
  lines?: readonly TimedLine[] | null;
  title?: string;
};
export type PartsResult = {
  sections: (Pick<Stretch, 'from' | 'to'> & { label: SectionLabel })[];
  drops: { bar: number; conf: number }[];
  catchy: { from: number; to: number; hook: number } | null;
  /** Did timed lyrics help? */
  words: boolean;
};
/** `scale`: the usual value and spread of every input, over many songs. */
const net = file as unknown as NetFile & { scale: Record<'mu' | 'sd' | 'em' | 'es', number[]> };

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

/** Everything the network is shown, and its answer (exported for the comparison with the study). */
export function listen(f: PartsFacts) {
  const n = f.start.length, { mu, sd, em, es } = net.scale, like = likeness(f.bars, n), voice4 = voicePerQuarter(f.inside, f.start, f.durationSec), voice = Float32Array.from({ length: n }, (_, i) => (voice4[i * 4] + voice4[i * 4 + 1] + voice4[i * 4 + 2] + voice4[i * 4 + 3]) / 4);
  const raw = [f.bars.energy, f.bars.bass, f.bars.high].map((x) => Float64Array.from(x, unpack)), top = raw.map((x) => quantileOf(x.slice(0, n), 0.9)), level = new Float32Array(n * 3), loud = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) (loud[i * 3 + c] = raw[c][i]), (level[i * 3 + c] = clip((raw[c][i] - top[c]) / 10, -4, 1));
  const extra = passageInputs({ loud, voice, like }), text = f.lines?.length ? wordInputs(f.lines, f.title ?? '', f.start, f.durationSec) : null;
  const cols: ((i: number) => number)[] = net.names.map((k) => (k === 'nov' ? (i) => f.novelty[i] : (i) => f.x[k][i]));
  for (let c = 0; c < 3; c++) cols.push((i) => level[i * 3 + c]);
  for (let c = 0; c < 12; c++) cols.push((i) => like.z[i * 12 + c]);
  for (let c = 0; c < 4; c++) cols.push((i) => voice4[i * 4 + c] / 3);
  cols.push((i) => (i ? f.start[i] - f.start[i - 1] : 0));
  const A = cols.length, W = A + extra.length + 7, x = new Float32Array(n * W);
  for (let i = 0; i < n; i++) {
    cols.forEach((g, c) => (x[i * W + c] = clip((unpack(g(i)) - mu[c]) / sd[c], -5, 5)));
    extra.forEach((g, c) => (x[i * W + A + c] = clip((g[i] - em[c]) / es[c], -5, 5)));
    if (text) for (let c = 0; c < 7; c++) x[i * W + A + extra.length + c] = text.f[i * 7 + c] * 2;
  }
  // How alike two bars are, in seven ways.
  const near = new Float32Array(n * n), M = new Float32Array(n * n * 7);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) near[i * n + j] = Math.exp(-Math.hypot(level[i * 3] - level[j * 3], level[i * 3 + 1] - level[j * 3 + 1], level[i * 3 + 2] - level[j * 3 + 2]));
  [like.harmony, like.colour, near, along(like.both, n, 0, 4, false), along(like.both, n, -3, 1, false), along(like.both, n, 0, 8, false), text?.like].forEach((y, c) => {
    if (y) for (let k = 0; k < n * n; k++) M[k * 7 + c] = y[k];
  });
  return { z: runNet(net, x, W, M, 7, n), like, level, voice4, voice, words: !!text, x, wide: W, M };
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

export function songParts(f: PartsFacts): PartsResult {
  const h = listen(f), n = f.start.length, path = bestPath(shareEvidence(h.z, h.like), f.start, habits as unknown as Habits);
  return {
    sections: path.map((s, k) => ({ from: s.from, to: s.to, label: labelOf(s, k, path.length, h.z) })),
    drops: findDrops({ level: h.level, voice: h.voice, z: h.like.z, x: { ...f.x, nov: f.novelty }, start: f.start }),
    catchy: chooseParts(h.z, f.start, (i) => (h.voice4[Math.max(0, i - 1) * 4 + 3] + h.voice4[Math.min(n - 1, i) * 4]) / 2 > 0),
    words: h.words,
  };
}
