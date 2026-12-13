import { dot } from './embedding';
import type { SoundProfile } from './profile';

/**
 * M5 WP3 pure ranking (no DOM, no IndexedDB): "more like this", radio batches, search by description and auto
 * playlists, over whatever each song has: a CLAP vector (when CLAP audio is on), a sound profile (signal maths), or
 * both. Unit-tested with fake vectors (src/__tests__/understand.test.ts).
 */
export type Item = {
  key: string; // trackKey
  artist: string;
  title: string;
  profile?: SoundProfile | null;
  vec?: Float32Array | null;
};
export type By = 'sound-model' | 'signal' | 'both';
export type Hit = { key: string; score: number; by: By };

/* ---------------- signal-maths similarity ---------------- */

/** Octave-aware tempo distance in octaves (120 vs 60 BPM = 0: half/double tempo reads as the same feel). */
export function tempoDistance(a: number, b: number): number {
  if (!(a > 0) || !(b > 0)) return 0.5;
  const d = Math.abs(Math.log2(a / b));
  return Math.min(d % 1, 1 - (d % 1));
}

/**
 * The numbers compared (tempo is handled apart, octave-aware). Timbre = MFCC means + spreads (24). Loudness weighs
 * little: it says as much about the mastering (an old CD, a video's audio) as about the music.
 */
export const dspVector = (p: SoundProfile): number[] => [p.lufs, p.lra, p.bright, p.onsetRate, p.dense, p.bass, ...p.timbre];
const SCALARS = 6;
const WEIGHTS = (() => {
  const w = [0.05, 0.04, 0.12, 0.12, 0.08, 0.09];
  const timbre = 0.4;
  for (let i = 0; i < 24; i++) w.push((i < 12 ? 0.65 : 0.35) * (timbre / 12));
  return w;
})();
const TEMPO_W = 0.15;

export type Stats = { mean: number[]; sd: number[] };
/** Library-wide mean and spread of each number, so a dB and an onset rate weigh what they should. */
export function featureStats(profiles: readonly SoundProfile[]): Stats {
  const n = profiles.length;
  const dim = SCALARS + 24;
  const mean = new Array<number>(dim).fill(0), sd = new Array<number>(dim).fill(0);
  if (!n) return { mean, sd: sd.map(() => 1) };
  const vs = profiles.map(dspVector);
  for (const v of vs) for (let i = 0; i < dim; i++) mean[i] += (v[i] ?? 0) / n;
  for (const v of vs) for (let i = 0; i < dim; i++) sd[i] += ((v[i] ?? 0) - mean[i]) ** 2 / n;
  return { mean, sd: sd.map((x) => Math.sqrt(x) || 1) };
}

/** 0..1: how alike two songs measure (1 = identical numbers). */
export function signalSimilarity(a: SoundProfile, b: SoundProfile, st: Stats): number {
  const va = dspVector(a), vb = dspVector(b);
  let d2 = 0;
  for (let i = 0; i < WEIGHTS.length; i++) d2 += WEIGHTS[i] * (((va[i] ?? 0) - (vb[i] ?? 0)) / st.sd[i]) ** 2;
  // Tempo counts only as far as both beats are trusted; a full octave apart in feel (0.5) = 2 sd.
  const trust = Math.min(a.bpmConf, b.bpmConf);
  d2 += TEMPO_W * trust * (tempoDistance(a.bpm, b.bpm) / 0.25) ** 2;
  return Math.exp(-d2 / 2);
}

/** Similarity of two songs with whatever they both have, and what it was based on. */
export function similarity(a: Item, b: Item, st: Stats): { score: number; by: By } | null {
  const hasVec = !!(a.vec && b.vec);
  const hasProf = !!(a.profile && b.profile);
  if (!hasVec && !hasProf) return null;
  const sig = hasProf ? signalSimilarity(a.profile!, b.profile!, st) : 0;
  if (!hasVec) return { score: sig, by: 'signal' };
  const clap = dot(a.vec!, b.vec!); // unit vectors: cosine
  return hasProf ? { score: 0.8 * clap + 0.2 * sig, by: 'both' } : { score: clap, by: 'sound-model' };
}

/* ---------------- more like this ---------------- */

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s*[([].*$/, '').trim();
/** Two files of one song (a re-upload, "(Official Video)" vs "(Lyrics)") count as the same song. */
export const sameSong = (a: Item, b: Item) => a.key === b.key || (fold(a.title) === fold(b.title) && fold(a.artist) === fold(b.artist));

export type LikeOpts = { limit?: number; perArtist?: number; exclude?: ReadonlySet<string> };
/**
 * The songs most like `seed`, best first: at most `perArtist` per artist (2; the seed's own artist too), never the
 * seed or another copy of it, never a key in `exclude`.
 */
export function moreLikeThis(seed: Item, pool: readonly Item[], st: Stats, opts: LikeOpts = {}): Hit[] {
  const { limit = 30, perArtist = 2, exclude } = opts;
  const scored: Hit[] = [];
  for (const it of pool) {
    if (sameSong(seed, it) || exclude?.has(it.key)) continue;
    const s = similarity(seed, it, st);
    if (s) scored.push({ key: it.key, ...s });
  }
  scored.sort((x, y) => y.score - x.score || (x.key < y.key ? -1 : 1));
  const byKey = new Map(pool.map((p) => [p.key, p]));
  const perA = new Map<string, number>();
  const seen: Item[] = [];
  const out: Hit[] = [];
  for (const h of scored) {
    const it = byKey.get(h.key)!;
    const a = fold(it.artist);
    if ((perA.get(a) ?? 0) >= perArtist || seen.some((s) => sameSong(s, it))) continue;
    perA.set(a, (perA.get(a) ?? 0) + 1);
    seen.push(it);
    out.push(h);
    if (out.length >= limit) break;
  }
  return out;
}

/* ---------------- radio ---------------- */

/** mulberry32. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type RadioOpts = { n: number; used: ReadonlySet<string>; random?: () => number; lastArtist?: string };
/**
 * The next `n` radio songs. Each candidate scores 0.6 x like the seed + 0.4 x like the last song (the radio drifts,
 * but stays anchored). Picks are drawn from the best 4n with a mild random weighting (a radio is not a fixed list),
 * never a song in `used` (everything already in the radio's List), never the same artist twice in a row, at most
 * two songs per artist per batch.
 */
export function radioBatch(seed: Item, last: Item | null, pool: readonly Item[], st: Stats, o: RadioOpts): string[] {
  const random = o.random ?? Math.random;
  const cands: { it: Item; s: number }[] = [];
  for (const it of pool) {
    if (o.used.has(it.key) || sameSong(seed, it) || (last && sameSong(last, it))) continue;
    const a = similarity(seed, it, st);
    if (!a) continue;
    const b = last && last.key !== seed.key ? similarity(last, it, st) : null;
    cands.push({ it, s: b ? 0.6 * a.score + 0.4 * b.score : a.score });
  }
  cands.sort((x, y) => y.s - x.s);
  const top = cands.slice(0, Math.max(o.n * 4, 8));
  const out: string[] = [];
  const perA = new Map<string, number>();
  let prevArtist = o.lastArtist !== undefined ? fold(o.lastArtist) : last ? fold(last.artist) : fold(seed.artist);
  while (out.length < o.n && top.length) {
    // Weight by rank: the best is about 4x as likely as the last of the shortlist.
    const ok = top.map((c, i) => ({ c, i })).filter(({ c }) => fold(c.it.artist) !== prevArtist && (perA.get(fold(c.it.artist)) ?? 0) < 2);
    if (!ok.length) break;
    const w = ok.map(({ i }) => 1 / (1 + (3 * i) / top.length));
    let r = random() * w.reduce((x, y) => x + y, 0);
    let pick = ok[ok.length - 1];
    for (let j = 0; j < ok.length; j++) {
      r -= w[j];
      if (r <= 0) {
        pick = ok[j];
        break;
      }
    }
    const { c } = pick;
    out.push(c.it.key);
    const a = fold(c.it.artist);
    perA.set(a, (perA.get(a) ?? 0) + 1);
    prevArtist = a;
    top.splice(top.indexOf(c), 1);
    for (let k = top.length - 1; k >= 0; k--) if (sameSong(top[k].it, c.it)) top.splice(k, 1);
  }
  return out;
}

/* ---------------- search by description ---------------- */

/** Songs ranked by how well their CLAP vector matches a text vector (songs without a vector are left out). */
export function rankByText(textVec: Float32Array, pool: readonly Item[], limit = 40): Hit[] {
  const out: Hit[] = [];
  for (const it of pool) if (it.vec) out.push({ key: it.key, score: dot(textVec, it.vec), by: 'sound-model' });
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

/* ---------------- auto playlists ---------------- */

export type AutoPlaylist = { id: string; name: string; description: string; keys: string[] };

/**
 * 0..1 energy per song: how much of it is near full level, note density, tempo feel, brightness, bass and (a little)
 * loudness, each ranked within the library. Loudness weighs little: masters of different eras differ by 10 dB.
 */
export function energyScores(profiles: readonly SoundProfile[]): Map<string, number> {
  const n = profiles.length;
  const out = new Map<string, number>();
  if (!n) return out;
  const rank = (vals: number[]) => {
    const order = vals.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
    const r = new Array<number>(n);
    order.forEach((o, k) => (r[o.i] = n > 1 ? k / (n - 1) : 0.5));
    return r;
  };
  // Tempo feel: octave errors fold into 70-140 BPM; an untrusted beat counts as average.
  const feel = profiles.map((p) => {
    let b = p.bpm;
    while (b > 140) b /= 2;
    while (b > 0 && b < 70) b *= 2;
    return p.bpmConf >= 0.3 ? b : 105;
  });
  const L = rank(profiles.map((p) => p.lufs)), O = rank(profiles.map((p) => p.onsetRate)), B = rank(profiles.map((p) => p.bright)), T = rank(feel);
  const D = rank(profiles.map((p) => p.dense)), S = rank(profiles.map((p) => p.bass));
  profiles.forEach((p, i) => out.set(p.trackKey, 0.25 * D[i] + 0.22 * O[i] + 0.2 * T[i] + 0.13 * B[i] + 0.1 * S[i] + 0.1 * L[i]));
  return out;
}

const TEMPO_BANDS = [
  { id: 'tempo-slow', name: 'Slow tempo', description: 'Under 90 BPM', lo: 0, hi: 90 },
  { id: 'tempo-mid', name: 'Easy tempo', description: '90 to 115 BPM', lo: 90, hi: 115 },
  { id: 'tempo-upbeat', name: 'Upbeat', description: '115 to 135 BPM', lo: 115, hi: 135 },
  { id: 'tempo-fast', name: 'Fast', description: '135 BPM and up', lo: 135, hi: 1e9 },
];

/**
 * Playlists made from the measurements: High energy (top 15 % by energy, at least 10 songs), Calm (bottom 15 %), and
 * tempo bands (only songs whose beat is trusted, bpmConf >= 0.4). Each is sorted best match first. Lists with fewer
 * than `min` songs are left out.
 */
export function autoPlaylists(profiles: readonly SoundProfile[], min = 5): AutoPlaylist[] {
  const e = energyScores(profiles);
  const byE = [...profiles].sort((a, b) => (e.get(b.trackKey) ?? 0) - (e.get(a.trackKey) ?? 0));
  const k = Math.max(10, Math.round(profiles.length * 0.15));
  const lists: AutoPlaylist[] = [];
  if (profiles.length >= 2 * min) {
    lists.push({ id: 'high-energy', name: 'High energy', description: 'Loud, busy, bright and quick, measured from the sound', keys: byE.slice(0, Math.min(k, Math.floor(profiles.length / 2))).map((p) => p.trackKey) });
    lists.push({ id: 'calm', name: 'Calm', description: 'Soft, sparse and gentle, measured from the sound', keys: byE.slice(-Math.min(k, Math.floor(profiles.length / 2))).reverse().map((p) => p.trackKey) });
  }
  for (const b of TEMPO_BANDS) {
    const keys = profiles
      .filter((p) => p.bpmConf >= 0.4 && p.bpm >= b.lo && p.bpm < b.hi)
      .sort((x, y) => y.bpmConf - x.bpmConf)
      .map((p) => p.trackKey);
    lists.push({ id: b.id, name: b.name, description: `${b.description}, measured from the beat`, keys });
  }
  return lists.filter((l) => l.keys.length >= min);
}
