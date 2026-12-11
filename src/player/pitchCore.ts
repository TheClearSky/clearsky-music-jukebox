/**
 * Pitch shift at the same speed (Deepak 2026-12-11: "it needs to have a pitch control too").
 *
 * The browser can only change speed and pitch together (playbackRate), or speed alone (preservesPitch). Pitch alone
 * needs its own processor. This is a two-grain delay-line shifter with aligned splices:
 *
 *   input -> ring buffer
 *             tap A reads at a delay that moves by (1 - ratio) samples per sample   weight sin^2(pi * phaseA)   \
 *             tap B the same, half a cycle later                                     weight sin^2(pi * phaseB)   -+-> out
 *
 * A delay that shrinks by (ratio - 1) per sample makes the tap play the input `ratio` times faster: pitch x ratio.
 * Each tap jumps back when its weight is 0; the weights always add up to 1 (sin^2 + cos^2).
 * The naive version jumps back by a fixed amount, so the two taps read the waveform out of step and partly cancel
 * (measured 2026-12-11: -2.5 dB dips and a smeared pitch on a sine). Here the jump is chosen by cross-correlation
 * (the WSOLA idea): the restarting tap starts at the delay, within a 20 ms search window, whose waveform best matches
 * what the other tap is playing. Both delays then move at the same rate, so they stay in step for the whole crossfade.
 *
 * Grain 70 ms, search 20 ms (covers notes down to 50 Hz). Pure (no Web Audio) so vitest can measure it; the
 * AudioWorklet in pitch.worklet.ts only wraps it. All channels share the taps, so the stereo image stays put.
 */
export class PitchShifter {
  readonly grain: number;
  private readonly search: number;
  private readonly win: number;
  private readonly size: number;
  private readonly mask: number;
  private bufs: Float32Array[] = [];
  private mono: Float32Array;
  private write = 0;
  /** Shared cycle phase in [0, 1); tap B is half a cycle behind tap A. */
  private phase = 0;
  /** Delay of each tap at phase 0 of its own cycle. */
  private start: [number, number];
  private dir = 1; // +1: delays grow (pitch down); -1: delays shrink (pitch up)
  private fresh = true;
  ratio = 1;

  constructor(sampleRate: number, grainSeconds = 0.07, searchSeconds = 0.02) {
    this.grain = Math.max(64, Math.round(sampleRate * grainSeconds));
    this.search = Math.max(16, Math.round(sampleRate * searchSeconds));
    this.win = Math.max(32, Math.round(sampleRate * 0.01));
    let size = 1;
    while (size < this.grain + this.search + this.win + 16) size <<= 1;
    this.size = size;
    this.mask = size - 1;
    this.mono = new Float32Array(size);
    this.start = [2, 2];
  }

  private delayOf(tap: 0 | 1, phase: number): number {
    return this.start[tap] + this.dir * phase * this.grain;
  }

  /** Pick the restart delay for `tap` (its weight is 0 now) that best matches the other tap's waveform. */
  private restart(tap: 0 | 1, otherDelay: number): void {
    const { grain: G, search: S, win: W, mono, mask, write } = this;
    const lo = this.dir < 0 ? G + 2 : 2; // pitch up starts long and shrinks to [2, 2+S]; pitch down the reverse
    const ref = write - Math.round(otherDelay);
    let best = lo, bestScore = -Infinity;
    const score = (d: number) => {
      const c = write - d;
      let dot = 0, e = 1e-9;
      for (let k = 0; k < W; k += 3) {
        const b = mono[(c - k) & mask];
        dot += mono[(ref - k) & mask] * b;
        e += b * b;
      }
      return dot / Math.sqrt(e);
    };
    for (let d = lo; d <= lo + S; d += 3) {
      const s = score(d);
      if (s > bestScore) (bestScore = s), (best = d);
    }
    for (let d = Math.max(lo, best - 2); d <= Math.min(lo + S, best + 2); d++) {
      const s = score(d);
      if (s > bestScore) (bestScore = s), (best = d);
    }
    this.start[tap] = best;
  }

  /** Process one block. `inputs` may be shorter than `outputs` (mono in, stereo out) or empty (silence). */
  process(inputs: readonly Float32Array[], outputs: Float32Array[]): void {
    const n = outputs[0]?.length ?? 0;
    const channels = outputs.length;
    while (this.bufs.length < channels) this.bufs.push(new Float32Array(this.size));
    const { grain: G, mask } = this;
    const bypass = this.ratio === 1;
    const dir = this.ratio > 1 ? -1 : 1;
    if (bypass) this.fresh = true;
    else if (this.fresh || dir !== this.dir) {
      // (Re)start: tap A silent at the start of its cycle, tap B mid-cycle at a valid delay. (Carrying the old delays
      // across a direction flip left a tap clamped at the end of its range, unshifted, for a whole cycle: 1.2 s at
      // +1 semitone, measured.) A direction flip only happens on a preset jump (the slider passes through 0 = bypass).
      this.dir = dir;
      this.phase = 0;
      this.start[1] = dir < 0 ? G + 2 : 2;
      this.restart(0, this.delayOf(1, 0.5));
      this.fresh = false;
    }
    const inc = Math.abs(1 - this.ratio) / G;
    const inv = 1 / Math.max(1, inputs.length);
    for (let i = 0; i < n; i++) {
      const w = this.write;
      let m = 0;
      for (let c = 0; c < channels; c++) {
        const src = inputs[c] ?? inputs[0];
        const v = src ? src[i] : 0;
        this.bufs[c][w] = v;
        if (c < inputs.length) m += v;
      }
      this.mono[w] = m * inv;
      if (bypass) {
        for (let c = 0; c < channels; c++) outputs[c][i] = 0;
      } else {
        const prev = this.phase;
        let p = prev + inc;
        if (p >= 1) {
          p -= 1;
          this.restart(0, this.delayOf(1, (p + 0.5) % 1));
        }
        if (prev < 0.5 && p >= 0.5) this.restart(1, this.delayOf(0, p));
        this.phase = p;
        const q = (p + 0.5) % 1;
        const sa = Math.sin(Math.PI * p), sb = Math.sin(Math.PI * q);
        const wa = sa * sa, wb = sb * sb;
        const lim = this.size - this.win - 4;
        const da = Math.min(lim, Math.max(2, this.delayOf(0, p)));
        const db = Math.min(lim, Math.max(2, this.delayOf(1, q)));
        for (let c = 0; c < channels; c++) {
          const b = this.bufs[c];
          outputs[c][i] = wa * tap(b, w, da, mask) + wb * tap(b, w, db, mask);
        }
      }
      this.write = (w + 1) & mask;
    }
  }
}

/** Linear-interpolated read `delay` samples behind the write head. */
function tap(b: Float32Array, write: number, delay: number, mask: number): number {
  const pos = write - delay;
  const i = Math.floor(pos);
  const f = pos - i;
  return b[i & mask] * (1 - f) + b[(i + 1) & mask] * f;
}
