import type { FrameFeatures } from '@/analysis/features';
import type { SongAnalysis } from '@/analysis/model';

/**
 * M5 "signal maths": a song's sound profile, measured on this device with plain DSP (no model). Pure, so it runs in
 * the worker, in Node and in tests. Built from the same frame features as the M9 analysis (one STFT per song; the
 * M9 maths is untouched) plus BS.1770 loudness on the PCM. Bump PROFILE_VERSION when the output changes.
 */
export const PROFILE_VERSION = 1;

export type KeyGuess = { tonic: number; mode: 'major' | 'minor'; conf: number };

export type SoundProfile = {
  v: number;
  trackKey: string;
  at: number;
  /** Profile time on top of the shared features, ms. */
  ms: number;
  durationSec: number;
  /** From the M9 analysis. */
  bpm: number;
  bpmConf: number;
  /** Integrated loudness, BS.1770-4 gated, of the mono average + STEREO_OFFSET (about what a stereo meter reads), LUFS. */
  lufs: number;
  /** Loudness range (EBU Tech 3342 style: 10th to 95th percentile of 3 s loudness), LU. */
  lra: number;
  /** Brightness: share of the 4-11 kHz band in the total power of the loud frames, dB (higher = brighter). */
  bright: number;
  /** Note onsets per second (peaks of the onset curve). */
  onsetRate: number;
  /** 0..1: how much of the song is near full level (mean frame level on a 30 dB scale under its loud level). Gain-free. */
  dense: number;
  /** Bass (30-120 Hz) share of the total power of the loud frames, dB. Gain-free. */
  bass: number;
  /** Timbre: MFCC 1-12 mean then standard deviation over the loud frames (24 numbers). */
  timbre: number[];
  /** Mean pitch-class profile (12, sums to 1), C first. */
  chroma: number[];
  /** Krumhansl-Kessler key with a 0..1 confidence; null when there is no tonal content. Unverified on labelled songs. */
  key: KeyGuess | null;
};

const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

/* ---------------- loudness (ITU-R BS.1770-4, EBU Tech 3341/3342) ---------------- */

type Biquad = { b0: number; b1: number; b2: number; a1: number; a2: number };

/** The K-weighting pre-filter (high shelf) and RLB high-pass for any sample rate (libebur128's derivation). */
export function kWeighting(fs: number): [Biquad, Biquad] {
  let f0 = 1681.974450955533;
  const G = 3.999843853973347;
  let Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / fs);
  const Vh = 10 ** (G / 20), Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q + K * K;
  const shelf = { b0: (Vh + (Vb * K) / Q + K * K) / a0, b1: (2 * (K * K - Vh)) / a0, b2: (Vh - (Vb * K) / Q + K * K) / a0, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0 };
  f0 = 38.13547087602444;
  Q = 0.5003270373238773;
  K = Math.tan((Math.PI * f0) / fs);
  a0 = 1 + K / Q + K * K;
  const hp = { b0: 1, b1: -2, b2: 1, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0 };
  return [shelf, hp];
}

function filter(x: Float32Array, f: Biquad): Float32Array {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = f.b0 * x[i] + f.b1 * x1 + f.b2 * x2 - f.a1 * y1 - f.a2 * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = v;
    y[i] = v;
  }
  return y;
}

const lk = (ms: number) => -0.691 + 10 * Math.log10(ms + 1e-20);

/**
 * The app measures the mono AVERAGE (L + R) / 2 of a song. A stereo meter sums L and R, so it reads 3.01 dB more for
 * a centred (fully correlated) mix and up to 6 dB more for a wide one. Calibrated 2026-12-12 against ffmpeg's
 * `ebur128` (stereo) on 4 real songs (-17 to -4 LUFS): the gap was 3.6-3.9 dB, mean 3.65.
 */
export const STEREO_OFFSET = 3.65;

/** Integrated loudness and loudness range of mono PCM (`stereoOffset`: add STEREO_OFFSET, see above). */
export function loudness(pcm: Float32Array, fs: number, stereoOffset = true): { lufs: number; lra: number } {
  const [s, h] = kWeighting(fs);
  const y = filter(filter(pcm, s), h);
  // Prefix sums of the squared signal, so every block's mean square is O(1).
  const cs = new Float64Array(y.length + 1);
  for (let i = 0; i < y.length; i++) cs[i + 1] = cs[i] + y[i] * y[i];
  const blocks = (len: number, hop: number) => {
    const out: number[] = [];
    const n = Math.round(len * fs), step = Math.round(hop * fs);
    for (let a = 0; a + n <= y.length; a += step) out.push((cs[a + n] - cs[a]) / n);
    return out;
  };
  const off = stereoOffset ? STEREO_OFFSET : 0;
  // Integrated: 400 ms blocks, 75 % overlap; absolute gate -70 LUFS, relative gate -10 LU.
  const b4 = blocks(0.4, 0.1).filter((m) => lk(m) > -70);
  let lufs = -70;
  if (b4.length) {
    const rel = lk(b4.reduce((a, b) => a + b, 0) / b4.length) - 10;
    const g = b4.filter((m) => lk(m) > rel);
    if (g.length) lufs = lk(g.reduce((a, b) => a + b, 0) / g.length);
  }
  // Range: 3 s blocks every 1 s; absolute gate -70, relative gate -20 LU; 95th minus 10th percentile.
  const b3 = blocks(3, 1).filter((m) => lk(m) > -70);
  let lra = 0;
  if (b3.length > 1) {
    const rel = lk(b3.reduce((a, b) => a + b, 0) / b3.length) - 20;
    const v = b3.map(lk).filter((l) => l > rel).sort((a, b) => a - b);
    if (v.length > 1) lra = v[Math.round(0.95 * (v.length - 1))] - v[Math.round(0.1 * (v.length - 1))];
  }
  return { lufs: lufs + off, lra };
}

/* ---------------- key (Krumhansl-Kessler) ---------------- */

const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
export const PITCH_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

function pearson(a: readonly number[], b: readonly number[]): number {
  const n = a.length;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) (ma += a[i]), (mb += b[i]);
  ma /= n;
  mb /= n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** The best of the 24 major/minor keys for a mean chroma. `conf` grows with the margin over the runner-up key. */
export function estimateKey(chroma: readonly number[]): KeyGuess | null {
  const sum = chroma.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) return null;
  const scores: { tonic: number; mode: 'major' | 'minor'; r: number }[] = [];
  for (let t = 0; t < 12; t++) {
    const rot = (p: readonly number[]) => p.map((_, i) => p[(i - t + 12) % 12]);
    scores.push({ tonic: t, mode: 'major', r: pearson(chroma, rot(KK_MAJOR)) });
    scores.push({ tonic: t, mode: 'minor', r: pearson(chroma, rot(KK_MINOR)) });
  }
  scores.sort((a, b) => b.r - a.r);
  const [best, second] = scores;
  if (best.r <= 0) return null;
  const conf = Math.max(0, Math.min(1, ((best.r - second.r) / 0.15) * Math.min(1, best.r / 0.7)));
  return { tonic: best.tonic, mode: best.mode, conf: r2(conf) };
}

export const keyName = (k: KeyGuess) => `${PITCH_NAMES[k.tonic]} ${k.mode}`;

/* ---------------- the profile ---------------- */

/** Onsets per second: local peaks of the onset curve above a moving threshold (half a second each side). */
export function onsetRate(onset: Float32Array, fps: number, activeSec: number): number {
  const n = onset.length;
  if (n < 3 || activeSec <= 0) return 0;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += onset[i];
  mean /= n;
  let sd = 0;
  for (let i = 0; i < n; i++) sd += (onset[i] - mean) ** 2;
  sd = Math.sqrt(sd / n);
  const w = Math.max(1, Math.round(fps / 2));
  const cs = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cs[i + 1] = cs[i] + onset[i];
  let peaks = 0, last = -1e9;
  const gap = Math.round(0.05 * fps); // two onsets closer than 50 ms are one
  for (let i = 1; i < n - 1; i++) {
    const v = onset[i];
    if (v < onset[i - 1] || v < onset[i + 1]) continue;
    const a = Math.max(0, i - w), b = Math.min(n, i + w + 1);
    if (v > (cs[b] - cs[a]) / (b - a) + 0.5 * sd && i - last >= gap) (peaks++, (last = i));
  }
  return peaks / activeSec;
}

/**
 * Profile from the shared frame features `f`, the same PCM (`pcm` at `f.sr`) and the song's M9 analysis.
 * Loud frames = within 30 dB of the song's 95th-percentile frame energy (silence and fades left out).
 */
export function profileFromFeatures(f: FrameFeatures, pcm: Float32Array, analysis: Pick<SongAnalysis, 'bpm' | 'bpmConf'>, trackKey: string): SoundProfile {
  const t0 = performance.now();
  const sorted = Float32Array.from(f.energy).sort();
  const top = sorted[Math.min(sorted.length - 1, Math.floor(0.95 * (sorted.length - 1)))] ?? -100;
  const loud: number[] = [];
  for (let i = 0; i < f.n; i++) if (f.energy[i] > top - 30) loud.push(i);
  const idx = loud.length ? loud : Array.from({ length: f.n }, (_, i) => i);
  // Brightness and bass: power-weighted shares of the high and low bands.
  let pe = 0, ph = 0, pb = 0;
  for (const i of idx) (pe += 10 ** (f.energy[i] / 10)), (ph += 10 ** (f.high[i] / 10)), (pb += 10 ** (f.bass[i] / 10));
  const bright = 10 * Math.log10((ph + 1e-12) / (pe + 1e-12));
  const bass = 10 * Math.log10((pb + 1e-12) / (pe + 1e-12));
  let dense = 0;
  for (let i = 0; i < f.n; i++) dense += Math.max(0, Math.min(1, (f.energy[i] - (top - 30)) / 30));
  dense /= Math.max(1, f.n);
  // Timbre: MFCC mean + std.
  const D = f.mfcc.length / Math.max(1, f.n);
  const mean = new Array<number>(D).fill(0), sq = new Array<number>(D).fill(0);
  for (const i of idx) for (let c = 0; c < D; c++) (mean[c] += f.mfcc[i * D + c]), (sq[c] += f.mfcc[i * D + c] ** 2);
  for (let c = 0; c < D; c++) (mean[c] /= idx.length), (sq[c] = Math.sqrt(Math.max(0, sq[c] / idx.length - mean[c] ** 2)));
  // Chroma: mean over loud frames.
  const chroma = new Array<number>(12).fill(0);
  for (const i of idx) for (let c = 0; c < 12; c++) chroma[c] += f.chroma[i * 12 + c];
  const cs = chroma.reduce((a, b) => a + b, 0) || 1;
  for (let c = 0; c < 12; c++) chroma[c] /= cs;
  const { lufs, lra } = loudness(pcm, f.sr);
  const activeSec = idx.length / f.fps;
  return {
    v: PROFILE_VERSION,
    trackKey,
    at: Date.now(),
    ms: Math.round(performance.now() - t0),
    durationSec: r2(f.durationSec),
    bpm: analysis.bpm,
    bpmConf: analysis.bpmConf,
    lufs: r2(lufs),
    lra: r2(lra),
    bright: r2(bright),
    onsetRate: r2(onsetRate(f.onset, f.fps, activeSec)),
    dense: r2(dense),
    bass: r2(bass),
    timbre: [...mean, ...sq].map(r4),
    chroma: chroma.map(r4),
    key: estimateKey(chroma),
  };
}
