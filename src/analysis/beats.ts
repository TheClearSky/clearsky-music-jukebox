import type { FrameFeatures } from './features';

/**
 * Tempo, beats and downbeats, offline (M9; research note section 4.1).
 *
 *  1. Onset envelope: the log-mel flux minus its 0.5 s moving mean, half-wave rectified, unit standard deviation.
 *  2. Tempo: autocorrelation of the envelope over 50-220 BPM, weighted by a log-Gaussian tempo prior around 120 BPM
 *     (Ellis 2007), plus half the score of twice the lag (a duple meter prefers the beat level over 8th notes).
 *  3. Beats: Ellis' dynamic programme (each beat = onset strength + the best earlier beat about one period back, with a
 *     -(log(gap / period))^2 penalty), backtracked; weak beats at the very start and end are trimmed.
 *  4. Times: each beat moves to the parabolic peak of the envelope within +-2 frames, then a local line fit over 9
 *     beats removes frame jitter (a drifting live tempo still follows).
 *  5. Downbeats (4/4 assumed): a Viterbi over the position in the bar. Downbeat evidence per beat = a kick or bass
 *     attack (low-band onset) + a harmony change (chroma before vs after) + a change of section (beat-level novelty).
 *     Moving on by one position is free; a bar that breaks the pattern costs a penalty.
 */
export const BPM_MIN = 50;
export const BPM_MAX = 220;
/** Seconds added to every beat time: the flux of a 93 ms window peaks before its centre reaches the attack.
 * Measured on the synthetic songs (src/__tests__/songStructure.test.ts). */
export const BEAT_OFFSET = 0.016;

export function onsetEnvelope(f: FrameFeatures): Float32Array {
  const n = f.n, w = Math.max(3, Math.round(f.fps * 0.5)), env = new Float32Array(n);
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc += f.onset[i];
    if (i >= w) acc -= f.onset[i - w];
    const mean = acc / Math.min(w, i + 1);
    env[i] = Math.max(0, f.onset[i] - mean);
  }
  let s2 = 0;
  for (let i = 0; i < n; i++) s2 += env[i] * env[i];
  const sd = Math.sqrt(s2 / n) || 1;
  for (let i = 0; i < n; i++) env[i] /= sd;
  return env;
}

function autocorr(env: Float32Array, maxLag: number): Float64Array {
  const n = env.length, ac = new Float64Array(maxLag + 2);
  for (let lag = 1; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += env[i] * env[i - lag];
    ac[lag] = s / (n - lag);
  }
  return ac;
}

/** Tempo as a beat period in frames (fractional), with the autocorrelation salience 0..1. */
export function estimateTempo(env: Float32Array, fps: number): { period: number; salience: number } {
  const lagMin = Math.floor((60 / BPM_MAX) * fps), lagMax = Math.ceil((60 / BPM_MIN) * fps);
  const ac = autocorr(env, 2 * lagMax + 2);
  const prior = (lag: number) => Math.exp(-0.5 * (Math.log2(lag / fps / 0.5) / 0.9) ** 2);
  const tps = (lag: number) => (lag >= 1 && lag < ac.length ? prior(lag) * ac[lag] : 0);
  let best = lagMin, bestScore = -Infinity;
  const score = new Float64Array(lagMax + 1);
  for (let lag = lagMin; lag <= lagMax; lag++) {
    score[lag] = tps(lag) + 0.5 * tps(2 * lag) + 0.25 * tps(2 * lag - 1) + 0.25 * tps(2 * lag + 1);
    if (score[lag] > bestScore) (bestScore = score[lag]), (best = lag);
  }
  // Sub-frame lag by a parabola through the autocorrelation peak.
  const [a, b, c] = [ac[best - 1], ac[best], ac[best + 1]];
  const den = a - 2 * b + c;
  const period = best + (den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0);
  let mean = 0;
  for (let lag = lagMin; lag <= lagMax; lag++) mean += ac[lag];
  mean /= lagMax - lagMin + 1;
  const salience = ac[best] > 0 ? Math.max(0, Math.min(1, (ac[best] - mean) / ac[best])) : 0;
  return { period, salience };
}

/** Ellis (2007) dynamic-programming beat tracker; returns beat frame indices. */
export function trackBeats(env: Float32Array, period: number, tightness = 100): number[] {
  const n = env.length;
  if (n < period * 4) return [];
  // Local score: the envelope smoothed by a Gaussian of period/32 (as librosa does).
  const sig = Math.max(1, period / 32), half = Math.ceil(sig * 4);
  const local = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = -half; k <= half; k++) {
      const j = i + k;
      if (j >= 0 && j < n) s += env[j] * Math.exp(-0.5 * (k / sig) ** 2);
    }
    local[i] = s;
  }
  const cum = new Float64Array(n), back = new Int32Array(n).fill(-1);
  const lo = Math.round(period / 2), hi = Math.round(period * 2);
  const txw = new Float64Array(hi + 1);
  for (let g = lo; g <= hi; g++) txw[g] = -tightness * Math.log(g / period) ** 2;
  for (let i = 0; i < n; i++) {
    let best = -Infinity, arg = -1;
    for (let g = lo; g <= hi; g++) {
      const j = i - g;
      if (j < 0) break;
      const s = cum[j] + txw[g];
      if (s > best) (best = s), (arg = j);
    }
    cum[i] = local[i] + (arg >= 0 ? best : 0);
    back[i] = arg;
  }
  // Last beat: the last local maximum of the cumulative score above half the median of those maxima.
  const maxima: number[] = [];
  for (let i = 1; i < n - 1; i++) if (cum[i] > cum[i - 1] && cum[i] >= cum[i + 1]) maxima.push(i);
  if (!maxima.length) return [];
  const sorted = maxima.map((i) => cum[i]).sort((x, y) => x - y);
  const med = sorted[Math.floor(sorted.length / 2)];
  let last = maxima[maxima.length - 1];
  for (let k = maxima.length - 1; k >= 0; k--) if (cum[maxima[k]] >= 0.5 * med) ((last = maxima[k]), (k = -1));
  const beats: number[] = [];
  for (let i = last; i >= 0; i = back[i]) beats.push(i);
  beats.reverse();
  // Trim weak beats at both ends (silence, a fade): local score under half its RMS over the beats.
  let rms = 0;
  for (const b of beats) rms += local[b] * local[b];
  rms = Math.sqrt(rms / beats.length);
  let s = 0, e = beats.length;
  while (s < e && local[beats[s]] < 0.5 * rms) s++;
  while (e > s && local[beats[e - 1]] < 0.5 * rms) e--;
  return beats.slice(s, e);
}

/** Frame indices -> seconds: parabolic envelope peak within +-2 frames, then a 9-beat local line fit. */
export function refineBeatTimes(frames: number[], env: Float32Array, f: FrameFeatures): number[] {
  const tOf = (x: number) => (x * f.hop) / f.sr + f.t0 + BEAT_OFFSET;
  const snapped = frames.map((b) => {
    let k = b;
    for (let d = -2; d <= 2; d++) if (env[b + d] !== undefined && env[b + d] > env[k]) k = b + d;
    const [a, c, e] = [env[k - 1] ?? 0, env[k], env[k + 1] ?? 0];
    const den = a - 2 * c + e;
    const off = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - e)) / den)) : 0;
    // Only trust the snap when there is a real peak; otherwise keep the tracker's frame.
    return c > 0.3 ? k + off : b;
  });
  const n = snapped.length, out: number[] = [];
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - 4), hi = Math.min(n - 1, i + 4);
    let sx = 0, sy = 0, sxx = 0, sxy = 0, m = 0;
    for (let j = lo; j <= hi; j++) (sx += j), (sy += snapped[j]), (sxx += j * j), (sxy += j * snapped[j]), m++;
    const den = m * sxx - sx * sx;
    const slope = den ? (m * sxy - sx * sy) / den : 0, icpt = (sy - slope * sx) / m;
    out.push(tOf(m >= 3 ? icpt + slope * i : snapped[i]));
  }
  return out;
}

/** Robust BPM from beat times (line fit over the beats whose gap is within 8 % of the median) and a stability score. */
export function bpmOf(beats: number[]): { bpm: number; stability: number } {
  if (beats.length < 4) return { bpm: 0, stability: 0 };
  const ibi = beats.slice(1).map((b, i) => b - beats[i]);
  const med = [...ibi].sort((a, b) => a - b)[Math.floor(ibi.length / 2)];
  const ok = ibi.map((x) => Math.abs(x - med) / med < 0.08);
  const stability = ok.filter(Boolean).length / ibi.length;
  // Line fit of time against beat number over the steady beats.
  let sx = 0, sy = 0, sxx = 0, sxy = 0, m = 0;
  for (let i = 0; i < beats.length; i++) {
    if (!(ok[i] || ok[i - 1])) continue;
    (sx += i), (sy += beats[i]), (sxx += i * i), (sxy += i * beats[i]), m++;
  }
  const den = m * sxx - sx * sx;
  const period = m > 3 && den ? (m * sxy - sx * sy) / den : med;
  return { bpm: 60 / (Math.abs(period - med) / med < 0.1 ? period : med), stability };
}

const zs = (x: Float64Array) => {
  let m = 0, s = 0;
  for (const v of x) m += v;
  m /= x.length || 1;
  for (const v of x) s += (v - m) ** 2;
  s = Math.sqrt(s / (x.length || 1)) || 1;
  return x.map((v) => (v - m) / s);
};

/** Per-beat downbeat evidence (z-scored): low-band attack + harmony change + section change. */
export function downbeatEvidence(beats: number[], f: FrameFeatures): Float64Array {
  const n = beats.length;
  const fr = (t: number) => Math.max(0, Math.min(f.n - 1, Math.round((t - f.t0) * f.fps)));
  const kick = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const c = fr(beats[i]);
    let m = 0;
    for (let d = -2; d <= 2; d++) m = Math.max(m, f.lowOnset[c + d] ?? 0);
    kick[i] = m;
  }
  // Beat-level chroma and timbre (mean over each beat).
  const chroma = new Float64Array(n * 12), tim = new Float64Array(n * 4);
  for (let i = 0; i < n; i++) {
    const a = fr(beats[i]), b = Math.max(a + 1, i + 1 < n ? fr(beats[i + 1]) : a + 10);
    for (let k = a; k < b && k < f.n; k++) {
      for (let c = 0; c < 12; c++) chroma[i * 12 + c] += f.chroma[k * 12 + c];
      tim[i * 4] += f.energy[k];
      tim[i * 4 + 1] += f.bass[k];
      tim[i * 4 + 2] += f.high[k];
      tim[i * 4 + 3] += f.mfcc[k * 12 + 1];
    }
    for (let c = 0; c < 4; c++) tim[i * 4 + c] /= b - a;
  }
  const win = (i: number, from: number, to: number) => {
    const v = new Float64Array(12);
    for (let j = Math.max(0, i + from); j < Math.min(n, i + to); j++) for (let c = 0; c < 12; c++) v[c] += chroma[j * 12 + c];
    return v;
  };
  const cosd = (a: Float64Array, b: Float64Array) => {
    let ab = 0, aa = 0, bb = 0;
    for (let c = 0; c < a.length; c++) (ab += a[c] * b[c]), (aa += a[c] * a[c]), (bb += b[c] * b[c]);
    return aa && bb ? 1 - ab / Math.sqrt(aa * bb) : 0;
  };
  const harm = new Float64Array(n), sect = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    harm[i] = cosd(win(i, -2, 0), win(i, 0, 2));
    // Section change: loudness/brightness and harmony over 8 beats before vs after.
    let d = 0;
    for (let c = 0; c < 4; c++) {
      let x = 0, y = 0, cx = 0, cy = 0;
      for (let j = Math.max(0, i - 8); j < i; j++) (x += tim[j * 4 + c]), cx++;
      for (let j = i; j < Math.min(n, i + 8); j++) (y += tim[j * 4 + c]), cy++;
      if (cx && cy) d += Math.abs(x / cx - y / cy) / (c === 3 ? 4 : 6);
    }
    sect[i] = d + 2 * cosd(win(i, -8, 0), win(i, 0, 8));
  }
  const zk = zs(kick), zh = zs(harm), zn = zs(sect);
  return zk.map((v, i) => 0.5 * v + 0.6 * zh[i] + 0.5 * Math.max(0, zn[i]));
}

/** Viterbi over the position in a 4-beat bar; returns the index of every downbeat and a 0..1 confidence. */
export function downbeats(raw: Float64Array, penalty = 8): { idx: number[]; conf: number; switches: number } {
  // Clipped so one huge section change cannot buy a phase jump on its own.
  const evidence = raw.map((v) => Math.max(-2.5, Math.min(2.5, v)));
  const n = evidence.length, S = 4;
  if (n < S * 2) return { idx: [], conf: 0, switches: 0 };
  const emit = (i: number, s: number) => (s === 0 ? evidence[i] : -evidence[i] / 3);
  let score = Array.from({ length: S }, (_, s) => emit(0, s));
  const back: Int8Array[] = [];
  for (let i = 1; i < n; i++) {
    const next = new Array<number>(S).fill(-Infinity), bk = new Int8Array(S);
    for (let s = 0; s < S; s++) {
      for (let p = 0; p < S; p++) {
        const v = score[p] + ((p + 1) % S === s ? 0 : -penalty);
        if (v > next[s]) (next[s] = v), (bk[s] = p);
      }
      next[s] += emit(i, s);
    }
    back.push(bk);
    score = next;
  }
  let s = score.indexOf(Math.max(...score));
  const pos = new Int8Array(n);
  for (let i = n - 1; i >= 0; i--) {
    pos[i] = s;
    if (i > 0) s = back[i - 1][s];
  }
  const idx: number[] = [];
  for (let i = 0; i < n; i++) if (pos[i] === 0) idx.push(i);
  // Confidence: how far the evidence on the chosen downbeats stands above the other beats (in standard deviations),
  // less a little for every phase jump the path needed.
  let on = 0, off = 0, sd = 0, mean = 0, switches = 0;
  for (let i = 0; i < n; i++) mean += evidence[i];
  mean /= n;
  for (let i = 0; i < n; i++) sd += (evidence[i] - mean) ** 2;
  sd = Math.sqrt(sd / n) || 1;
  for (let i = 0; i < n; i++) (pos[i] === 0 ? (on += evidence[i]) : (off += evidence[i]));
  for (let i = 1; i < n; i++) if (pos[i] !== (pos[i - 1] + 1) % S) switches++;
  const margin = (on / Math.max(1, idx.length) - off / Math.max(1, n - idx.length)) / sd;
  return { idx, conf: Math.max(0, Math.min(1, margin / 1.5 - switches / 40)), switches };
}
