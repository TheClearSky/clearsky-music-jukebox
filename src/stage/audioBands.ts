import { binWeights, dbOf, loud01 } from './loudness';
import { hearNoise, initialNoise, type NoiseState } from './noise';
import { initialVoiceMusic, updateVoiceMusic, type VoiceMode, type VoiceMusicState } from './voiceMusic';

/**
 * Audio features for the Now Playing stage (design-lessons-stages.md section 7.1; perceptual rework 2026-12-11, see
 * .claude/research/stage-perceptual-audio.md). Pure: the caller passes the analyser's dB spectrum (L+R) and, when it
 * has one, the side spectrum (L-R), so every rule is unit-tested.
 *
 *  1. PERCEPTUAL: every bin is weighted by the ISO 226 equal-loudness contour (70 phon) before any band or level maths,
 *     bands are measured per octave, and levels go through Stevens' power law (sones). A sub-bass rumble at the same dB
 *     no longer outweighs 3 kHz.
 *  2. MUSIC OVER VOICE: a median-filter HPSS splits each frame into harmonic and percussive parts. With instruments
 *     (voiceMusic.ts decides, with hysteresis) the drive spectrum keeps the bass, the drums and the centre-removed side
 *     signal and turns the centred harmonic voice band down 12 dB; onsets come from the percussive part. Only a
 *     voice-only song (a cappella, speech) drives the motion with the voice.
 *
 *   bands: sub 20-60 · bass 60-250 · lowmid 250-1k · mid 1-4k · high 4-12k   (0..1 perceived loudness, envelope-followed)
 *   drive: pulse (kick/bass) · flow (harmonic instruments, slow) · shimmer (highs) · pace (slow overall loudness) ·
 *          step (an onset to move on) · voice (0 music .. 1 voice drive)
 *   onset: any LAYER onset (R3u): low / mid / high bands each with their own log-magnitude rise (SuperFlux-style),
 *          adaptive threshold and refractory time; strength = sharpness x perceived loudness against the song's peak
 *   low / mid / high: those layers' hits as decaying impulses; surge: a sharp loudness rise; beat: tempo + phase
 *   bright: spectral centroid mapped to 0..1
 *   accent: a brightness accent the scene MAY show, rate-limited for photosensitivity:
 *           at most one per `minAccentMs` (default 1000 ms -> <= 1 flash/s, the ClearSky target; the hard limit is 3/s).
 * Beats drive MOTION in the scenes; only `accent` may drive brightness.
 */
export const BAND_EDGES = [20, 60, 250, 1000, 4000, 12000] as const;
export type Drive = {
  /** Kick and bass (music) or the voice's body (voice): fast, for physical pulses. */
  pulse: number;
  /** Harmonic instruments (music) or the sung tone (voice): slow, for drifting things. */
  flow: number;
  /** Highs 5-14 kHz: hats, cymbals, air. */
  shimmer: number;
  /** Slow overall perceived loudness (seconds): sets the pace of a scene. */
  pace: number;
  /** An onset to step on (same as Features.onset). */
  step: boolean;
  /** How strong the step is, 0..1. */
  stepAmt: number;
  /** 0 = the motion follows the music, 1 = it follows the voice (eased over ~1 s). */
  voice: number;
  /**
   * LAYER HITS (M3-R3u, 2026-12-12): each layer's onsets as impulses, 0..1, jumping to the hit's strength and decaying
   * (low 220 ms, mid 160 ms, high 100 ms). Strength = how sharply the layer's loudness rose x how loud it sounds (ISO 226
   * + Stevens) against the song's own recent peak. Music: low = kick / bass attacks, mid = snare / claps / strikes,
   * high = hats / cymbals. Voice-only songs: low = the voice's body, mid = syllables, high = sibilants.
   */
  low: number;
  mid: number;
  high: number;
  /** A sharp rise of the whole mix's perceived loudness (fast over slow loudness), 0..1: drops, swells, sforzandi. */
  surge: number;
  /** The held instruments against their own last seconds, -1..1: a phrase swelling or falling away. */
  phrase: number;
  /** 0..1: this passage is far quieter than the song (songLevel.ts). */
  quiet: number;
  /** 0..1: how far the stage may help itself where the music gives it little (the breath, bigger small dips, stars without
   *  hats). 0 = hits only: a loud song, and steady noise (songLevel.ts). */
  lively: number;
  /** This frame's onset strength per layer (0 = none): for impulses that fire once. */
  hit: { low: number; mid: number; high: number };
  /** Beat tracker: period (ms), phase 0..1 (0 = on the beat), confidence 0..1 (0 = no steady beat). */
  beat: { period: number; phase: number; conf: number };
};
export type Features = { bands: number[]; level: number; onset: boolean; bright: number; accent: boolean; drive: Drive; mode: VoiceMode };

export const silentFeatures = (): Features => ({
  bands: [0, 0, 0, 0, 0],
  level: 0,
  onset: false,
  bright: 0,
  accent: false,
  drive: { pulse: 0, flow: 0, shimmer: 0, pace: 0, step: false, stepAmt: 0, voice: 0, low: 0, mid: 0, high: 0, surge: 0, phrase: 0, quiet: 0, lively: 0, hit: { low: 0, mid: 0, high: 0 }, beat: { period: 500, phase: 0, conf: 0 } },
  mode: 'music',
});

/** Loudness tops (weighted dB that reads as 1.0). Per-octave band density and whole-spectrum total. */
const TOP_BAND = -30;
const TOP_TOTAL = -20;
/** HPSS sizes (FitzGerald 2010 suggests ~200 ms across time, ~500 Hz across frequency; scaled to a 60 fps, 23 Hz-bin analyser). */
const HPSS_T = 9;
const HPSS_F = 17;
/** Music drive: how much of the CENTRED harmonic voice band is kept (-12 dB), of its percussive part, and the side gain. */
const VOICE_BAND_KEEP = 0.06;
const VOICE_PERC_KEEP = 0.5;
const SIDE_GAIN = 2;
/**
 * Layer onsets (research note section 3). Per bin: the log magnitude (weighted dB, floored), SuperFlux-style rise over
 * the max of the previous frame's three neighbouring bins (a vibrato or a gliding voice does not count as a rise),
 * averaged per layer: "dB of rise per bin". Thresholds adapt per layer over ~1 s: max(mean + 1.5 sd, 1.6 mean) + a floor.
 */
const FLOOR_DB = -80;
const CENTRE_KEEP = 0.3;
/** Threshold floor: a share of the layer's own strongest recent rise (decays over ~8 s), so a sparse song's threshold
 * cannot sink to the singer's level between the real hits. */
const PEAK_SHARE = 0.2;
const PEAK_TAU_MS = 8000;
const LAYERS = 3; // low, mid, high
const ODF_LEN = 60;
const DELTA = [0.6, 0.35, 0.35];
const REFRACT_MS = [150, 110, 70];
const HIT_TAU_MS = [220, 160, 100];
/** A layer must sound at least this share as loud as the mix's recent peak (Stevens scale) to make a hit. The low layer
 * asks more: a sung fundamental (85-250 Hz) sits well under its formants, a kick or a bass line owns its band. */
const GATE = [0.3, 0.12, 0.12];
/** Beat tracker: onset strength on a fixed 60 Hz grid, 6.4 s of it; autocorrelation over 60..240 BPM every 15 ticks. */
const OSS_LEN = 384;
const TICK_MS = 1000 / 60;
const LAG_MIN = 15;
const LAG_MAX = 60;

type Layout = {
  n: number;
  sr: number;
  hz: number;
  w: Float32Array;
  band: Int8Array;
  oct: number[];
  nH: number;
  /** Bin ranges [lo, hi) for the cue and drive sums. */
  r: Record<'bass' | 'voice' | 'air' | 'side' | 'pulse' | 'pulseV' | 'flow' | 'shimmer', [number, number]>;
  /** Layer of each bin for the onsets: music (0 low, 1 mid, 2 high, -1 none) and voice. */
  lm: Int8Array;
  lv: Int8Array;
  /** Bin counts per layer (music, voice). */
  nm: number[];
  nv: number[];
  /** First bin of the SuperFlux max filter (1 kHz). */
  mf: number;
  /** The singer's range (150-9000 Hz), left out of the centre in stereo music onsets. */
  vf: [number, number];
};

export type AnalyserState = {
  env: number[];
  lastAccent: number;
  layout: Layout | null;
  wp: Float32Array;
  /** Plain (unweighted) power per bin, and peak scratch, for the polyphony cue. */
  up: Float32Array;
  peaks: Int16Array;
  ring: Float32Array;
  ringPos: number;
  ringFill: number;
  scratch: Float32Array;
  /** Previous frame's log magnitudes (weighted dB): music transient, side, voice. */
  prevM: Float32Array;
  prevS: Float32Array;
  prevV: Float32Array;
  hasPrev: boolean;
  /** Smoothed side-to-mid level (dB): above -24 the side signal is alive enough to carry the instruments' onsets. */
  sideLevel: number;
  /** Per-layer onset detection function history (ring of ODF_LEN per layer), last value, last onset time. */
  odf: Float32Array;
  odfPos: number;
  odfCount: number;
  odfPrev: Float32Array;
  odfPeak: Float32Array;
  /** The last threshold per layer (read by the tests). */
  odfThr: Float32Array;
  lastHit: Float64Array;
  /** This frame's weighted power before the lift (dB): songLevel.ts reads it. */
  rawDb: number;
  /** Steady noise or music (noise.ts); `heard.noise` 0..1 is read by songLevel.ts. */
  heard: NoiseState;
  /** The held instruments over ~0.3 s and over ~4 s (phrase). */
  phrFast: number;
  phrSlow: number;
  /** Loudness: fast and slow (surge), and the song's slow-decaying peak (hit strength is relative to it). */
  loudFast: number;
  loudSlow: number;
  loudPeak: number;
  oss: Float32Array;
  ossPos: number;
  ossTicks: number;
  gridT: number;
  beatPeriod: number;
  beatNext: number;
  beatConf: number;
  pendingLag: number;
  pendingCount: number;
  drive: { pulse: number; flow: number; shimmer: number; pace: number };
  vm: VoiceMusicState;
  f: Features;
};

const EMPTY = new Float32Array(0), win = new Float32Array(HPSS_F);
export const initialAnalyser = (): AnalyserState => ({
  env: [0, 0, 0, 0, 0],
  lastAccent: -Infinity,
  layout: null,
  wp: EMPTY,
  up: EMPTY,
  peaks: new Int16Array(160),
  ring: EMPTY,
  ringPos: 0,
  ringFill: 0,
  scratch: new Float32Array(32),
  prevM: EMPTY,
  prevS: EMPTY,
  prevV: EMPTY,
  hasPrev: false,
  sideLevel: -60,
  odf: new Float32Array(ODF_LEN * LAYERS),
  odfPos: 0,
  odfCount: 0,
  odfPrev: new Float32Array(LAYERS),
  odfPeak: new Float32Array(LAYERS),
  odfThr: new Float32Array(LAYERS),
  lastHit: new Float64Array(LAYERS).fill(-Infinity),
  rawDb: -200,
  heard: initialNoise(),
  phrFast: 0,
  phrSlow: 0,
  loudFast: 0,
  loudSlow: 0,
  loudPeak: 0.2,
  oss: new Float32Array(OSS_LEN),
  ossPos: 0,
  ossTicks: 0,
  gridT: NaN,
  beatPeriod: 500,
  beatNext: NaN,
  beatConf: 0,
  pendingLag: 0,
  pendingCount: 0,
  drive: { pulse: 0, flow: 0, shimmer: 0, pace: 0 },
  vm: initialVoiceMusic(),
  f: silentFeatures(),
});

function layoutFor(n: number, sr: number): Layout {
  const hz = sr / 2 / n;
  const bin = (f: number) => Math.max(1, Math.min(n, Math.round(f / hz)));
  const band = new Int8Array(n).fill(-1);
  for (let i = 1; i < n; i++) {
    const f = i * hz;
    for (let b = 0; b < 5; b++) if (f >= BAND_EDGES[b] && f < BAND_EDGES[b + 1]) band[i] = b;
  }
  const oct = [0, 1, 2, 3, 4].map((b) => Math.log2(BAND_EDGES[b + 1] / BAND_EDGES[b]));
  // Onset layers. Music: kick/bass 30-150 Hz, snare/strikes 150-5000, hats 5-16 k. Voice: body 80-300, syllables 300-4000,
  // sibilants 4-10 k.
  const lm = new Int8Array(n).fill(-1), lv = new Int8Array(n).fill(-1);
  const nm = [0, 0, 0], nv = [0, 0, 0];
  for (let i = 1; i < n; i++) {
    const f = i * hz;
    const a = f >= 30 && f < 150 ? 0 : f >= 150 && f < 5000 ? 1 : f >= 5000 && f < 16000 ? 2 : -1;
    const b = f >= 80 && f < 300 ? 0 : f >= 300 && f < 4000 ? 1 : f >= 4000 && f < 10000 ? 2 : -1;
    lm[i] = a;
    lv[i] = b;
    if (a >= 0) nm[a]++;
    if (b >= 0) nv[b]++;
  }
  return {
    n,
    sr,
    hz,
    w: binWeights(n, sr),
    band,
    oct,
    nH: bin(16000),
    r: {
      bass: [bin(30), bin(90)],
      voice: [bin(150), bin(4000)],
      air: [bin(9000), bin(16000)],
      side: [bin(150), bin(8000)],
      pulse: [bin(30), bin(150)],
      pulseV: [bin(150), bin(1000)],
      flow: [bin(150), bin(6000)],
      shimmer: [bin(5000), bin(14000)],
    },
    lm,
    lv,
    nm,
    nv,
    mf: bin(1000),
    vf: [bin(150), bin(9000)],
  };
}

/** Median of the first `len` values of `a` (insertion sort in place: `a` is scratch). */
function median(a: Float32Array, len: number): number {
  for (let i = 1; i < len; i++) {
    const v = a[i];
    let j = i - 1;
    while (j >= 0 && a[j] > v) (a[j + 1] = a[j]), j--;
    a[j + 1] = v;
  }
  return a[len >> 1];
}

const TENTH = Math.LN10 / 10;
/** The middle of nine (a fixed row of comparisons, no branches to guess wrong). */
export function middle9(r: Float32Array, i: number, n: number): number {
  let a = r[i], b = r[i + n], c = r[i + 2 * n], d = r[i + 3 * n], e = r[i + 4 * n], f = r[i + 5 * n], g = r[i + 6 * n], h = r[i + 7 * n], k = r[i + 8 * n], t = 0;
  t = Math.min(b, c), c = Math.max(b, c), b = t;
  t = Math.min(e, f), f = Math.max(e, f), e = t;
  t = Math.min(h, k), k = Math.max(h, k), h = t;
  t = Math.min(a, b), b = Math.max(a, b), a = t;
  t = Math.min(d, e), e = Math.max(d, e), d = t;
  t = Math.min(g, h), h = Math.max(g, h), g = t;
  t = Math.min(b, c), c = Math.max(b, c), b = t;
  t = Math.min(e, f), f = Math.max(e, f), e = t;
  t = Math.min(h, k), k = Math.max(h, k), h = t;
  d = Math.max(a, d), f = Math.min(f, k);
  t = Math.min(e, h), h = Math.max(e, h), e = t;
  g = Math.max(d, g), e = Math.max(b, e), c = Math.min(c, f), e = Math.min(e, h);
  t = Math.min(e, c), c = Math.max(e, c), e = t;
  e = Math.max(g, e);
  return Math.min(e, c);
}
/** One number of a sorted row goes, another comes, and the row stays sorted. */
export function swapSorted(row: Float32Array, gone: number, come: number): void {
  const last = row.length - 1;
  let k = 0;
  while (k < last && row[k] !== gone) k++;
  if (come > gone) for (; k < last && row[k + 1] < come; k++) row[k] = row[k + 1];
  else for (; k > 0 && row[k - 1] > come; k--) row[k] = row[k - 1];
  row[k] = come;
}

/**
 * Polyphony: the share of spectral peaks in 90-2500 Hz that the best single harmonic series does NOT explain. A voice
 * alone is one pitch at a time, so nearly all its peaks sit on one comb (~0); a piano or guitar under it adds peaks of
 * other pitches (0.3-0.6). Peaks count down to 35 dB under the loudest, so a quiet accompaniment still shows. The best
 * comb is the one that beats chance the most (a sub-harmonic comb catches everything by chance, so it does not win).
 */
function polyphony(up: Float32Array, hz: number, peaks: Int16Array): number {
  const lo = Math.max(2, Math.round(90 / hz)), hi = Math.round(2500 / hz);
  let max = 0;
  for (let i = lo; i < hi; i++) if (up[i] > max) max = up[i];
  if (max <= 0) return 0;
  const floor = max * 10 ** -3.5;
  let np = 0;
  for (let i = lo; i < hi && np < peaks.length; i++) if (up[i] > floor && up[i] > up[i - 1] && up[i] >= up[i + 1]) peaks[np++] = i;
  if (np < 4) return 0;
  let bestExcess = -1, bestShare = 1;
  for (let f0 = 90; f0 <= 500; f0 *= 1.015) {
    const spacing = f0 / hz;
    let hit = 0;
    for (let k = 0; k < np; k++) {
      const h = Math.max(1, Math.round(peaks[k] / spacing));
      if (Math.abs(peaks[k] - h * spacing) <= 1.01) hit++;
    }
    const share = hit / np;
    const excess = share - Math.min(1, 2.02 / spacing);
    if (excess > bestExcess) (bestExcess = excess), (bestShare = share);
  }
  return 1 - bestShare;
}

/** dB -> 0..1 magnitude for flux and centroid (on WEIGHTED dB). */
const norm = (db: number) => Math.max(0, Math.min(1, (db + 90) / 70));
const env1 = (e: number, x: number, dtMs: number, att: number, rel: number) => e + (x - e) * (1 - Math.exp(-dtMs / (x > e ? att : rel)));

export function analyse(
  st: AnalyserState,
  db: Float32Array,
  sampleRate: number,
  now: number,
  dtMs: number,
  opts: {
    attackMs?: number;
    releaseMs?: number;
    minAccentMs?: number;
    side?: Float32Array | null;
    /** dB added to both spectra (songLevel.ts). */
    boostDb?: number;
    /** 0..1: a passage far under the song's own loudness. */
    quiet?: number;
    /** See Drive.lively (default 0). */
    lively?: number;
  } = {},
): { state: AnalyserState; f: Features } {
  const attack = opts.attackMs ?? 30;
  const release = opts.releaseMs ?? 250;
  const minAccent = opts.minAccentMs ?? 1000;
  const boost = opts.boostDb ?? 0;
  const n = db.length;
  if (!st.layout || st.layout.n !== n || st.layout.sr !== sampleRate) {
    st.layout = layoutFor(n, sampleRate);
    st.wp = new Float32Array(n);
    st.up = new Float32Array(n);
    st.ring = new Float32Array(HPSS_T * n);
    st.prevM = new Float32Array(n).fill(FLOOR_DB);
    st.prevS = new Float32Array(n).fill(FLOOR_DB);
    st.prevV = new Float32Array(n).fill(FLOOR_DB);
    st.ringPos = st.ringFill = 0;
    st.hasPrev = false;
  }
  const L = st.layout;
  const { w, r, nH } = L;
  const side = opts.side && opts.side.length === n ? opts.side : null;
  const mix = st.vm.mix;
  const sideAlive = side !== null && st.sideLevel > -24;

  // 1. Weighted power per bin (mono), and the plain-power cue sums.
  const wp = st.wp;
  let uBass = 0, uVoice = 0, uAir = 0, total = 0, wl0 = 0, wl1 = 0, wl2 = 0;
  for (let i = 1; i < n; i++) {
    const d = Number.isFinite(db[i]) ? Math.max(-160, Math.min(0, db[i] + boost)) : -160;
    wp[i] = Math.exp((d + w[i]) * TENTH);
    total += wp[i];
    // Full-mix loudness per onset layer (low < 250 Hz, mid 250-4000, high >= 4000): is the layer audible at all.
    const bnd = st.layout.band[i];
    if (bnd === 0 || bnd === 1) wl0 += wp[i];
    else if (bnd === 2 || bnd === 3) wl1 += wp[i];
    else if (bnd === 4) wl2 += wp[i];
    const u = Math.exp(d * TENTH);
    st.up[i] = u;
    if (i >= r.bass[0] && i < r.bass[1]) uBass += u;
    if (i >= r.voice[0] && i < r.voice[1]) uVoice += u;
    if (i >= r.air[0] && i < r.air[1]) uAir += u;
  }

  st.rawDb = dbOf(total) - boost;
  hearNoise(st.heard, db, w, L.hz, st.rawDb, dtMs);

  // 2. HPSS (median filtering) + the drive spectrum, accumulated on the fly (no per-frame arrays).
  const ring = st.ring;
  for (let i = 1; i < nH; i++) ring[st.ringPos * n + i] = wp[i];
  st.ringPos = (st.ringPos + 1) % HPSS_T;
  st.ringFill = Math.min(HPSS_T, st.ringFill + 1);
  const sc = st.scratch;
  const half = HPSS_F >> 1;
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0;
  let pulseM = 0, pulseV = 0, flowM = 0, flowV = 0, shimmer = 0, driveTotal = 0;
  let percSum = 0, hpssSum = 0, sideSum = 0, midSum = 0;
  let fm0 = 0, fm1 = 0, fm2 = 0, fv0 = 0, fv1 = 0, fv2 = 0, spread = 0, cw = 0, cm = 0;
  const { lm, lv } = L;
  const pM = st.prevM, pS = st.prevS, pV = st.prevV;
  // The previous frame's value of bin i-1 (pM[i-1] is already overwritten with this frame's when bin i is reached).
  let oM = FLOOR_DB, oS = FLOOR_DB, oV = FLOOR_DB;
  for (let i = 1; i < n; i++) {
    let mP = 0.5, Pm = wp[i];
    if (i < nH) {
      let H = 0;
      if (st.ringFill === 9 /* = HPSS_T */) H = middle9(ring, i, n);
      else {
        for (let k = 0; k < st.ringFill; k++) sc[k] = ring[k * n + i];
        H = median(sc, st.ringFill);
      }
      // (the window moves on by one bin)
      if (i === 1) {
        for (let j = i - half, len = 0; j <= i + half; j++) win[len++] = wp[Math.max(1, Math.min(n - 1, j))];
        median(win, HPSS_F);
      } else swapSorted(win, wp[Math.max(1, i - half - 1)], wp[Math.min(n - 1, i + half)]);
      const P = win[half];
      Pm = P;
      mP = (P * P) / (P * P + H * H + 1e-30);
    }
    const p = wp[i] * mP, h = wp[i] - p;
    const s = side ? Math.exp((Math.max(-160, Math.min(0, Number.isFinite(side[i]) ? side[i] + boost : -160)) + w[i]) * TENTH) : 0;
    const inVoice = i >= r.voice[0] && i < r.voice[1];
    const low = i < r.voice[0];
    // Music drive: bass whole, drums, side (centre removed), the centred harmonic voice band turned down.
    const dm = low ? wp[i] : p * (inVoice ? VOICE_PERC_KEEP : 1) + h * (inVoice ? VOICE_BAND_KEEP : 1) + SIDE_GAIN * s * (1 - mP);
    const dv = wp[i];
    const d = dm + (dv - dm) * mix;
    driveTotal += d;
    switch (L.band[i]) {
      case 0: b0 += d; break;
      case 1: b1 += d; break;
      case 2: b2 += d; break;
      case 3: b3 += d; break;
      case 4: b4 += d; break;
    }
    if (i >= r.pulse[0] && i < r.pulse[1]) pulseM += dm;
    if (i >= r.pulseV[0] && i < r.pulseV[1]) pulseV += dv;
    if (i >= r.flow[0] && i < r.flow[1]) {
      flowM += h * (inVoice ? VOICE_BAND_KEEP : 1) + SIDE_GAIN * s * (1 - mP);
      if (inVoice) flowV += h;
    } else if (low) flowM += h;
    if (i >= r.shimmer[0] && i < r.shimmer[1]) shimmer += d;
    if (!low && i < nH) (percSum += p), (hpssSum += wp[i]);
    if (i >= r.side[0] && i < r.side[1]) (sideSum += s), (midSum += wp[i]);
    // Layer onsets: the rise of each bin's log magnitude over the previous frame (SuperFlux max filter >= 1 kHz).
    // Music: the whole low band (kick, bass attacks); above it the MEDIAN ACROSS FREQUENCY (17 bins, ~400 Hz) - a snare,
    // clap, hat or strum lifts a whole stretch of spectrum and so its median, a sung vowel's harmonic comb fills under
    // half of the window and does not (causal HPSS cannot tell a vowel's first frame from a hit: no future frames yet);
    // plus, in stereo, the side signal's attacks (instruments off centre; the centred singer cancels).
    // Voice: the whole voice spectrum (syllables).
    const xm = Math.max(FLOOR_DB, dbOf(low ? wp[i] : Pm));
    const xs = side ? Math.max(FLOOR_DB, dbOf(SIDE_GAIN * s)) : FLOOR_DB;
    const xv = Math.max(FLOOR_DB, dbOf(wp[i]));
    if (st.hasPrev && i > 1 && i < n - 1) {
      // The max filter only where a vibrato spans a bin (>= 1 kHz: +-1 % = 10+ Hz); below it, a bin is 4 semitones at
      // 100 Hz, and the filter would hide a bass line's note changes.
      const wide = i >= L.mf;
      const a = lm[i];
      if (a >= 0) {
        let dm2 = xm - (wide ? Math.max(oM, pM[i], pM[i + 1]) : pM[i]);
        if (dm2 < 0) dm2 = 0;
        let ds = sideAlive && a > 0 ? xs - (wide ? Math.max(oS, pS[i], pS[i + 1]) : pS[i]) : 0;
        if (ds < 0) ds = 0;
        // Stereo music: the centre's 150-9000 Hz (the singer: voice, formants, sibilants) is left out and the centre above
        // it counts 30 %; the instruments' side attacks count fully (a centred snare still shows through its room and
        // its stereo crack, centred hats through their top octave).
        const rise = (a > 0 && sideAlive ? (i >= L.vf[0] && i < L.vf[1] ? 0 : CENTRE_KEEP) * dm2 : dm2) + ds;
        if (a === 0) fm0 += rise;
        else if (a === 1) {
          fm1 += rise;
          if (rise > 6) spread++;
        } else fm2 += rise;
      }
      const b = lv[i];
      if (b >= 0) {
        let dv = xv - (wide ? Math.max(oV, pV[i], pV[i + 1]) : pV[i]);
        if (dv < 0) dv = 0;
        if (b === 0) fv0 += dv;
        else if (b === 1) fv1 += dv;
        else fv2 += dv;
      }
    }
    oM = pM[i];
    oS = pS[i];
    oV = pV[i];
    pM[i] = xm;
    pS[i] = xs;
    pV[i] = xv;
    const md = norm(dbOf(d));
    cw += md * i * L.hz;
    cm += md;
  }

  // 3. Music or voice (hysteresis lives in voiceMusic.ts).
  const sideDb = side ? dbOf(sideSum / Math.max(midSum, 1e-20)) : -Infinity;
  if (midSum > 1e-9) {
    const target = Math.max(-60, sideDb);
    // 2 s smoothing, but a fast (300 ms) catch-up when far off (a song start), so a stereo song's first seconds are
    // not read as mono (the singer's attacks would count until it settled).
    if (!st.hasPrev) st.sideLevel = target;
    else st.sideLevel += (target - st.sideLevel) * (1 - Math.exp(-dtMs / (Math.abs(target - st.sideLevel) > 12 ? 300 : 2000)));
  }
  updateVoiceMusic(st.vm, { power: total, bassDb: dbOf(uBass / Math.max(uVoice, 1e-20)), airDb: dbOf(uAir / Math.max(uVoice, 1e-20)), sideDb: side && sideDb > -50 ? sideDb : null, perc: hpssSum > 0 ? percSum / hpssSum : 0, poly: polyphony(st.up, L.hz, st.peaks) }, dtMs);
  const vmix = st.vm.mix;

  // 4. Bands (per-octave density, perceived loudness) through envelope followers (frame-rate independent).
  const f = st.f;
  const raw0 = loud01(dbOf(b0 / L.oct[0]), TOP_BAND), raw1 = loud01(dbOf(b1 / L.oct[1]), TOP_BAND), raw2 = loud01(dbOf(b2 / L.oct[2]), TOP_BAND);
  const raw3 = loud01(dbOf(b3 / L.oct[3]), TOP_BAND), raw4 = loud01(dbOf(b4 / L.oct[4]), TOP_BAND);
  st.env[0] = env1(st.env[0], raw0, dtMs, attack, release);
  st.env[1] = env1(st.env[1], raw1, dtMs, attack, release);
  st.env[2] = env1(st.env[2], raw2, dtMs, attack, release);
  st.env[3] = env1(st.env[3], raw3, dtMs, attack, release);
  st.env[4] = env1(st.env[4], raw4, dtMs, attack, release);
  for (let b = 0; b < 5; b++) f.bands[b] = st.env[b];
  f.level = env1(f.level, loud01(dbOf(driveTotal), TOP_TOTAL), dtMs, attack, release);
  const centroid = cm > 0 ? cw / cm : 0;
  f.bright = Math.max(0, Math.min(1, Math.log2(Math.max(centroid, 200) / 200) / Math.log2(8000 / 200)));

  // 5. Drive.
  const dr = st.drive;
  const pulseRaw = loud01(dbOf(pulseM / 2.32), TOP_BAND) * (1 - vmix) + loud01(dbOf(pulseV / 2.74), TOP_BAND) * vmix;
  const flowRaw = loud01(dbOf(flowM / 5.3), TOP_BAND) * (1 - vmix) + loud01(dbOf(flowV / 4.74), TOP_BAND) * vmix;
  dr.pulse = env1(dr.pulse, pulseRaw, dtMs, 15, 160);
  dr.flow = env1(dr.flow, flowRaw, dtMs, 250, 900);
  st.phrFast = env1(st.phrFast, flowRaw, dtMs, 250, 400);
  st.phrSlow = env1(st.phrSlow, flowRaw, dtMs, 4000, 4000);
  dr.shimmer = env1(dr.shimmer, loud01(dbOf(shimmer / 1.49), TOP_BAND), dtMs, 40, 300);
  dr.pace = env1(dr.pace, loud01(dbOf(driveTotal), TOP_TOTAL), dtMs, 900, 2500);

  // 6. Layer onsets (research note section 3): per-layer ODF (mean dB rise per bin) over an adaptive threshold, a
  // refractory time, and a strength from the rise x the layer's perceived loudness against the song's own peak.
  const nm = L.nm, nv = L.nv;
  // A snare or a strike lifts most of the mid band at once; a sung syllable's harmonics only some bins.
  const midSpread = Math.min(1, 0.35 + (2 * spread) / Math.max(1, nm[1]));
  const odfM0 = fm0 / Math.max(1, nm[0]), odfM1 = (fm1 / Math.max(1, nm[1])) * midSpread, odfM2 = fm2 / Math.max(1, nm[2]);
  const odfV0 = fv0 / Math.max(1, nv[0]), odfV1 = fv1 / Math.max(1, nv[1]), odfV2 = fv2 / Math.max(1, nv[2]);
  const loudNow = loud01(dbOf(driveTotal), TOP_TOTAL);
  st.loudFast = env1(st.loudFast, loudNow, dtMs, 10, 120);
  st.loudSlow = env1(st.loudSlow, loudNow, dtMs, 700, 700);
  st.loudPeak = Math.max(loudNow, st.loudPeak * Math.exp(-dtMs / 8000), 0.05);
  // How loud each layer SOUNDS in the full mix (ISO 226 weighted, Stevens), per octave: gates and scales the hits.
  const layerLoud = [loud01(dbOf(wl0 / (L.oct[0] + L.oct[1])), TOP_BAND), loud01(dbOf(wl1 / (L.oct[2] + L.oct[3])), TOP_BAND), loud01(dbOf(wl2 / L.oct[4]), TOP_BAND)];
  const fd = f.drive;
  let anyOnset = false, maxAmt = 0, oss = 0;
  for (let l = 0; l < LAYERS; l++) {
    const odfL = (l === 0 ? odfM0 : l === 1 ? odfM1 : odfM2) * (1 - vmix) + (l === 0 ? odfV0 : l === 1 ? odfV1 : odfV2) * vmix;
    const base = l * ODF_LEN;
    let mean = 0;
    for (let k = 0; k < st.odfCount; k++) mean += st.odf[base + k];
    mean /= Math.max(1, st.odfCount);
    let v = 0;
    for (let k = 0; k < st.odfCount; k++) v += (st.odf[base + k] - mean) ** 2;
    const sd = Math.sqrt(v / Math.max(1, st.odfCount));
    st.odfPeak[l] = Math.max(odfL, st.odfPeak[l] * Math.exp(-dtMs / PEAK_TAU_MS));
    const thr = Math.max(mean + 1.5 * sd, 1.6 * mean, PEAK_SHARE * st.odfPeak[l]) + DELTA[l];
    st.odfThr[l] = thr;
    const rising = odfL > st.odfPrev[l];
    if (now < st.lastHit[l]) st.lastHit[l] = -Infinity; // the clock went back (a new session): no stale refractory
    let amt = 0;
    if (st.hasPrev && st.odfCount > 8 && odfL > thr && rising && now - st.lastHit[l] >= REFRACT_MS[l] && layerLoud[l] > GATE[l] * st.loudPeak) {
      const sharp = Math.min(1, 0.45 + (0.55 * (odfL - thr)) / Math.max(thr, 1));
      const loud = Math.min(1, Math.sqrt(layerLoud[l] / Math.max(st.loudPeak, 0.05)));
      amt = Math.max(0.05, sharp * (0.25 + 0.75 * loud));
      st.lastHit[l] = now;
      anyOnset = true;
      if (amt > maxAmt) maxAmt = amt;
    }
    st.odf[base + st.odfPos] = odfL;
    st.odfPrev[l] = odfL;
    // Onset strength for the beat tracker: how far each layer rose over its threshold (kick and snare count most). Only
    // real peaks count, so a pad's shimmer never builds a "tempo".
    oss += ((l === 0 ? 1 : l === 1 ? 0.8 : 0.4) * Math.max(0, odfL - thr)) / thr;
    const decay = Math.exp(-dtMs / HIT_TAU_MS[l]);
    const prevHit = l === 0 ? fd.low : l === 1 ? fd.mid : fd.high;
    const hitV = Math.max(prevHit * decay, amt);
    if (l === 0) (fd.low = hitV), (fd.hit.low = amt);
    else if (l === 1) (fd.mid = hitV), (fd.hit.mid = amt);
    else (fd.high = hitV), (fd.hit.high = amt);
  }
  st.odfPos = (st.odfPos + 1) % ODF_LEN;
  st.odfCount = Math.min(ODF_LEN, st.odfCount + 1);
  fd.surge = Math.max(0, Math.min(1, (st.loudFast - st.loudSlow) / Math.max(st.loudSlow, 0.08)));
  fd.phrase = Math.max(-1, Math.min(1, (1.5 * (st.phrFast - st.phrSlow)) / Math.max(st.phrSlow, 0.05)));
  fd.quiet = opts.quiet ?? 0;
  fd.lively = opts.lively ?? 0;
  beatTrack(st, Math.min(10, oss), now, fd.hit.low + fd.hit.mid);
  const onset = anyOnset;
  st.hasPrev = true;

  const accent = onset && f.level > 0.25 && now - st.lastAccent >= minAccent;
  if (accent) st.lastAccent = now;
  f.onset = onset;
  f.accent = accent;
  f.mode = st.vm.mode;
  fd.pulse = dr.pulse;
  fd.flow = dr.flow;
  fd.shimmer = dr.shimmer;
  fd.pace = dr.pace;
  fd.step = onset;
  fd.stepAmt = onset ? maxAmt : 0;
  fd.voice = vmix;
  fd.beat.period = st.beatPeriod;
  fd.beat.conf = st.beatConf;
  fd.beat.phase = Number.isFinite(st.beatNext) ? Math.max(0, Math.min(0.9999, 1 - (st.beatNext - now) / st.beatPeriod)) : 0;
  return { state: st, f };
}

/** Tempo prior: log-Gaussian around 120 BPM, one octave wide (Ellis 2007 uses the same shape). */
const PRIOR = Float32Array.from({ length: LAG_MAX * 2 + 2 }, (_, L) => (L < LAG_MIN ? 0 : Math.exp(-0.5 * Math.log2(L / 30) ** 2)));
/**
 * Beat tracking, online and cheap: the onset strength goes onto a fixed 60 Hz grid (frame rate independent); every 15
 * ticks an autocorrelation over 60-240 BPM (plus half the score of twice the lag, so the beat level wins over the 8th
 * notes) picks the period; a phase-locked loop nudges the next predicted beat 25 % toward each kick or snare that lands
 * within 30 % of a period of it. Confidence = the period's normalised autocorrelation, eased.
 */
function beatTrack(st: AnalyserState, oss: number, now: number, hit: number) {
  if (!Number.isFinite(st.gridT) || now < st.gridT - 1000) (st.gridT = now), (st.beatNext = NaN);
  let ticks = 0;
  while (now - st.gridT >= TICK_MS && ticks < 30) {
    st.oss[st.ossPos] = ticks === 0 ? oss : 0;
    st.ossPos = (st.ossPos + 1) % OSS_LEN;
    st.gridT += TICK_MS;
    st.ossTicks++;
    ticks++;
    if (st.ossTicks % 15 === 0 && st.ossTicks >= 180) estimatePeriod(st);
  }
  if (now - st.gridT > 500) st.gridT = now; // a long stall (tab hidden): resync, do not replay
  const P = st.beatPeriod;
  if (!Number.isFinite(st.beatNext)) st.beatNext = now + P;
  while (now >= st.beatNext) st.beatNext += P;
  if (hit > 0 && st.beatConf > 0.05) {
    const prev = st.beatNext - P;
    const err = now - prev < P / 2 ? now - prev : now - st.beatNext;
    if (Math.abs(err) < 0.3 * P) st.beatNext += 0.25 * err;
    else if (st.beatConf < 0.15) st.beatNext = now + P; // nothing locked yet: start the grid on this hit
  }
  if (oss === 0 && hit === 0) st.beatConf *= 0.9995;
}

function estimatePeriod(st: AnalyserState) {
  const o = st.oss, N = OSS_LEN, start = st.ossPos;
  let mean = 0;
  for (let k = 0; k < N; k++) mean += o[k];
  mean /= N;
  let a0 = 0;
  for (let k = 0; k < N; k++) a0 += (o[k] - mean) ** 2;
  if (a0 < 1e-6) {
    st.beatConf *= 0.8;
    return;
  }
  const ac = (L: number) => {
    let a = 0;
    for (let k = L; k < N; k++) a += (o[(start + k) % N] - mean) * (o[(start + k - L) % N] - mean);
    return a / a0;
  };
  let best = 0, bestS = -Infinity, bestA = 0, aPrev = 0, aNext = 0;
  for (let L = LAG_MIN; L <= LAG_MAX; L++) {
    const a = ac(L);
    const sc = (a + 0.5 * Math.max(0, ac(2 * L))) * PRIOR[L];
    if (sc > bestS) (bestS = sc), (best = L), (bestA = a);
  }
  aPrev = ac(best - 1);
  aNext = ac(best + 1);
  const den = aPrev - 2 * bestA + aNext;
  const off = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (aPrev - aNext)) / den)) : 0;
  const period = (best + off) * TICK_MS;
  const conf = Math.max(0, Math.min(1, bestA * 2));
  // Hysteresis: a new tempo far from the current one must win twice in a row.
  if (Math.abs(period - st.beatPeriod) / st.beatPeriod < 0.08 || st.beatConf < 0.15) st.beatPeriod += (period - st.beatPeriod) * 0.5;
  else if (Math.abs(best - st.pendingLag) <= 1 && ++st.pendingCount >= 2) (st.beatPeriod = period), (st.pendingCount = 0);
  else if (Math.abs(best - st.pendingLag) > 1) (st.pendingLag = best), (st.pendingCount = 1);
  st.beatConf += (conf - st.beatConf) * 0.4;
}
