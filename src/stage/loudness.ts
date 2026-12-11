/**
 * Perceptual loudness weighting for the stage analysis (pure; research in .claude/research/stage-perceptual-audio.md).
 *
 * Deepak (2026-12-11): "different frequencies have different apparent loudness to human ear". The ear is far less
 * sensitive to deep bass and most sensitive around 2-5 kHz (the ear canal resonance), so a spectrum is weighted by an
 * equal-loudness contour before any band or level maths: a 50 Hz rumble and a 3 kHz tone at the same dB no longer count
 * the same.
 *
 * The contour: ISO 226 normal equal-loudness-level contours, at 70 phon (a typical music listening level: between A-weighting's
 * 40-phon curve, which throws the bass away, and K-weighting, which barely touches it). The parameter table is the
 * public ISO 226:2003 one; the 2023 edition differs from it by -0.6..+0.3 dB, "equivalent for practical use" (well
 * under what a visual can show). Loudness then follows Stevens' power law: +10 phon sounds twice as loud (sones).
 */

// ISO 226:2003 Table 1 (third-octave frequencies 20 Hz - 12.5 kHz).
const F = [20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500];
const AF = [0.532, 0.506, 0.48, 0.455, 0.432, 0.409, 0.387, 0.367, 0.349, 0.33, 0.315, 0.301, 0.288, 0.276, 0.267, 0.259, 0.253, 0.25, 0.246, 0.244, 0.243, 0.243, 0.243, 0.242, 0.242, 0.245, 0.254, 0.271, 0.301];
const LU = [-31.6, -27.2, -23, -19.1, -15.9, -13, -10.3, -8.1, -6.2, -4.5, -3.1, -2, -1.1, -0.4, 0, 0.3, 0.5, 0, -2.7, -4.1, -1, 1.7, 2.5, 1.2, -2.1, -7.1, -11.2, -10.7, -3.1];
const TF = [78.5, 68.7, 59.5, 51.1, 44, 37.5, 31.5, 26.5, 22.1, 17.9, 14.4, 11.4, 8.6, 6.2, 4.4, 3, 2.2, 2.4, 3.5, 1.7, -1.3, -4.2, -6, -5.4, -1.5, 6, 12.6, 13.9, 12.3];

/** Sound pressure level (dB SPL) of a pure tone at table frequency index k that sounds as loud as `phon`. */
function splAt(k: number, phon: number): number {
  const af = AF[k];
  const A = 4.47e-3 * (10 ** (0.025 * phon) - 1.15) + (0.4 * 10 ** ((TF[k] + LU[k]) / 10 - 9)) ** af;
  return (10 / af) * Math.log10(A) - LU[k] + 94;
}

/** ISO 226 equal-loudness SPL at any frequency (log-frequency interpolation between the table points). */
export function equalLoudnessSpl(hz: number, phon = 70): number {
  if (hz <= F[0]) return splAt(0, phon) + 12 * Math.log2(F[0] / Math.max(1, hz)); // below 20 Hz: inaudible fast
  const last = F.length - 1;
  if (hz >= F[last]) return splAt(last, phon) + 12 * Math.log2(hz / F[last]); // above 12.5 kHz: threshold climbs
  let k = 0;
  while (F[k + 1] < hz) k++;
  const t = Math.log2(hz / F[k]) / Math.log2(F[k + 1] / F[k]);
  return splAt(k, phon) * (1 - t) + splAt(k + 1, phon) * t;
}

/**
 * dB to ADD to a spectrum at `hz` so equal values mean equal loudness (0 dB at 1 kHz). Negative in the bass,
 * positive around 2-5 kHz. At 70 phon: about -26 dB at 50 Hz, -15 at 100 Hz, +3 at 3 kHz.
 */
export function loudnessWeightDb(hz: number, phon = 70): number {
  return splAt(17, phon) - equalLoudnessSpl(hz, phon);
}

/** IEC 61672 A-weighting (dB), for comparison only (the 40-phon curve: much harsher on the bass). */
export function aWeightingDb(hz: number): number {
  const f2 = hz * hz;
  const ra = (12194 ** 2 * f2 * f2) / ((f2 + 20.6 ** 2) * Math.sqrt((f2 + 107.7 ** 2) * (f2 + 737.9 ** 2)) * (f2 + 12194 ** 2));
  return 20 * Math.log10(ra) + 2.0;
}

const cache = new Map<string, Float32Array>();
/** Per-bin weights (dB) for an analyser with `bins` bins at `sampleRate`. Cached: built once per size. */
export function binWeights(bins: number, sampleRate: number, phon = 70): Float32Array {
  const key = `${bins}:${sampleRate}:${phon}`;
  let w = cache.get(key);
  if (!w) {
    w = new Float32Array(bins);
    const hzPerBin = sampleRate / 2 / bins;
    for (let i = 0; i < bins; i++) w[i] = i === 0 ? -120 : loudnessWeightDb(i * hzPerBin, phon);
    cache.set(key, w);
  }
  return w;
}

/**
 * Perceived loudness 0..1 from a weighted level in dB (Stevens' power law: loudness in sones doubles every 10 dB,
 * i.e. loudness ~ intensity^0.3). `top` dB maps to 1; 60 dB below it maps to 0.
 */
export function loud01(db: number, top: number): number {
  const s = 2 ** ((db - top) / 10);
  const floor = 2 ** -6;
  return Math.max(0, Math.min(1, (s - floor) / (1 - floor)));
}

export const dbOf = (power: number) => 10 * Math.log10(Math.max(power, 1e-20));
