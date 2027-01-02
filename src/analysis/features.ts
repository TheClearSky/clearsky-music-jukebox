import { makeFft } from './fft';
import { ask } from './quick/quick';

/**
 * Frame features for the offline song analyser (M9, research note .claude/research/song-structure.md section 4).
 * Mono PCM at the working rate (22.05 kHz) -> STFT (2048-point Hann, hop 512 = 23.2 ms, 43 frames/s) -> per frame:
 *
 *   onset     log-mel spectral flux, SuperFlux-style (rise over the max of the previous frame's 3 neighbouring bands)
 *   lowOnset  the same over the mel bands under 200 Hz (kick, bass attacks)
 *   energy    total power 30 Hz - 11 kHz, dB
 *   bass      power 30-120 Hz (sub bass, kick body), dB
 *   high      power 4-11 kHz (hats, snare rolls, risers), dB
 *   chroma    12 pitch classes, 80 Hz - 5 kHz, magnitude-weighted, sum-normalised
 *   mfcc      MFCC 1..12 of the 40-band log-mel (timbre; c0 left out, loudness is `energy`)
 */
export const WORK_SR = 22050;
export const FFT_N = 2048;
export const HOP = 512;
const MELS = 40;
const MFCC = 12;
const FLOOR_DB = -100;

export type FrameFeatures = {
  sr: number;
  hop: number;
  n: number;
  /** Frames per second. */
  fps: number;
  /** Seconds of frame i's centre is (i * hop + FFT_N / 2) / sr; `t0` is that offset. */
  t0: number;
  durationSec: number;
  onset: Float32Array;
  lowOnset: Float32Array;
  energy: Float32Array;
  bass: Float32Array;
  high: Float32Array;
  chroma: Float32Array; // n * 12
  mfcc: Float32Array; // n * MFCC
};
export const MFCC_DIMS = MFCC;

/** Average channels into one. */
export function downmix(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  const n = channels[0].length, out = new Float32Array(n), k = 1 / channels.length;
  for (const c of channels) for (let i = 0; i < n; i++) out[i] += c[i] * k;
  return out;
}

/** Resample to the working rate: box low-pass when going down, then linear interpolation. Good enough for analysis. */
export function toWorkingRate(given: Float32Array, sr: number): Float32Array {
  // (a damaged file can decode to samples that are no numbers; one of them would spoil everything after it)
  let bad = false;
  for (let i = 0; i < given.length; i++) if (given[i] - given[i] !== 0) bad = true;
  const pcm = bad ? given.map((v) => (Number.isFinite(v) ? v : 0)) : given;
  if (sr === WORK_SR) return pcm;
  let src = pcm;
  const ratio = sr / WORK_SR;
  if (ratio > 1.2) {
    const w = Math.max(1, Math.round(ratio));
    const sm = new Float32Array(pcm.length);
    let acc = 0;
    for (let i = 0; i < pcm.length; i++) {
      acc += pcm[i];
      if (i >= w) acc -= pcm[i - w];
      sm[i] = acc / Math.min(w, i + 1);
    }
    src = sm;
  }
  const n = Math.floor(src.length / ratio), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i * ratio, j = Math.floor(x), f = x - j;
    out[i] = src[j] * (1 - f) + (src[j + 1] ?? src[j]) * f;
  }
  return out;
}

const hzToMel = (f: number) => 2595 * Math.log10(1 + f / 700);
const melToHz = (m: number) => 700 * (10 ** (m / 2595) - 1);

export function frameFeatures(pcm: Float32Array, sr = WORK_SR): FrameFeatures {
  const bins = FFT_N / 2 + 1, hz = sr / FFT_N;
  const n = Math.max(1, Math.floor((pcm.length - FFT_N) / HOP) + 1);
  const fast = sr === WORK_SR ? ask((q) => q.features(pcm, n)) : null;
  if (fast) {
    const [onset, lowOnset, energy, bass, high, chroma, mfcc] = fast;
    return { sr, hop: HOP, n, fps: sr / HOP, t0: FFT_N / 2 / sr, durationSec: pcm.length / sr, onset, lowOnset, energy, bass, high, chroma, mfcc };
  }
  const fft = makeFft(FFT_N);
  const win = new Float32Array(FFT_N);
  for (let i = 0; i < FFT_N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_N);
  // Mel filterbank (triangles on power), as [band] -> list of (bin, weight).
  const lo = hzToMel(30), hi = hzToMel(Math.min(11000, sr / 2));
  const edges = Array.from({ length: MELS + 2 }, (_, i) => melToHz(lo + ((hi - lo) * i) / (MELS + 1)) / hz);
  const melBins: { b: Int32Array; w: Float32Array }[] = [];
  for (let m = 0; m < MELS; m++) {
    const [a, c, e] = [edges[m], edges[m + 1], edges[m + 2]];
    const bs: number[] = [], ws: number[] = [];
    for (let k = Math.floor(a); k <= Math.ceil(e); k++) {
      const w = k < c ? (k - a) / (c - a) : (e - k) / (e - c);
      if (w > 0) (bs.push(k), ws.push(w));
    }
    if (!bs.length) (bs.push(Math.round(c)), ws.push(1));
    melBins.push({ b: Int32Array.from(bs), w: Float32Array.from(ws) });
  }
  const lowMels = edges.filter((e, i) => i >= 1 && i <= MELS && e * hz < 200).length;
  // Chroma map: bin -> pitch class (nearest semitone), 80 Hz - 5 kHz.
  const pcOf = new Int8Array(bins).fill(-1);
  for (let k = 0; k < bins; k++) {
    const f = k * hz;
    if (f >= 80 && f <= 5000) pcOf[k] = (((Math.round(12 * Math.log2(f / 440) + 69) % 12) + 12) % 12);
  }
  // DCT-II basis for MFCC 1..12.
  const dct = new Float32Array(MFCC * MELS);
  for (let c = 0; c < MFCC; c++) for (let m = 0; m < MELS; m++) dct[c * MELS + m] = Math.cos((Math.PI * (c + 1) * (m + 0.5)) / MELS);
  const band = (f0: number, f1: number) => [Math.max(1, Math.round(f0 / hz)), Math.min(bins - 1, Math.round(f1 / hz))] as const;
  const [e0, e1] = band(30, 11000), [b0, b1] = band(30, 120), [h0, h1] = band(4000, 11000);

  const out: FrameFeatures = {
    sr, hop: HOP, n, fps: sr / HOP, t0: FFT_N / 2 / sr, durationSec: pcm.length / sr,
    onset: new Float32Array(n), lowOnset: new Float32Array(n), energy: new Float32Array(n), bass: new Float32Array(n), high: new Float32Array(n),
    chroma: new Float32Array(n * 12), mfcc: new Float32Array(n * MFCC),
  };
  const frame = new Float32Array(FFT_N), pow = new Float32Array(bins);
  let prev = new Float32Array(MELS).fill(FLOOR_DB), cur = new Float32Array(MELS);
  const norm = 1 / (FFT_N / 4) ** 2; // a full-scale sine reads about 0 dB
  const db = (p: number) => Math.max(FLOOR_DB, 10 * Math.log10(p * norm + 1e-20));
  for (let i = 0; i < n; i++) {
    const off = i * HOP;
    if (off + FFT_N <= pcm.length) for (let j = 0; j < FFT_N; j++) frame[j] = pcm[off + j] * win[j];
    else for (let j = 0; j < FFT_N; j++) frame[j] = (pcm[off + j] ?? 0) * win[j];
    fft.power(frame, pow);
    let e = 0, b = 0, h = 0;
    for (let k = e0; k <= e1; k++) e += pow[k];
    for (let k = b0; k <= b1; k++) b += pow[k];
    for (let k = h0; k <= h1; k++) h += pow[k];
    out.energy[i] = db(e);
    out.bass[i] = db(b);
    out.high[i] = db(h);
    let cs = 0;
    const cbase = i * 12;
    for (let k = 0; k < bins; k++) {
      const pc = pcOf[k];
      if (pc >= 0) {
        const m = Math.sqrt(pow[k]);
        out.chroma[cbase + pc] += m;
        cs += m;
      }
    }
    if (cs > 0) for (let c = 0; c < 12; c++) out.chroma[cbase + c] /= cs;
    for (let m = 0; m < MELS; m++) {
      const { b: bb, w } = melBins[m], k0 = bb[0];
      let s = 0;
      for (let j = 0; j < bb.length; j++) s += pow[k0 + j] * w[j];
      cur[m] = db(s);
    }
    // SuperFlux-style rise: over the max of the previous frame's neighbouring bands (a glide is not an onset).
    let fl = 0, fll = 0;
    for (let m = 0; m < MELS; m++) {
      const ref = Math.max(prev[Math.max(0, m - 1)], prev[m], prev[Math.min(MELS - 1, m + 1)]);
      const d = cur[m] - Math.max(ref, FLOOR_DB + 20);
      if (d > 0) {
        fl += d;
        if (m < lowMels) fll += d;
      }
    }
    out.onset[i] = i === 0 ? 0 : fl / MELS;
    out.lowOnset[i] = i === 0 ? 0 : fll / Math.max(1, lowMels);
    const mb = i * MFCC;
    for (let c = 0; c < MFCC; c++) {
      let s = 0;
      for (let m = 0; m < MELS; m++) s += dct[c * MELS + m] * cur[m];
      out.mfcc[mb + c] = s / MELS;
    }
    [prev, cur] = [cur, prev];
  }
  return out;
}
