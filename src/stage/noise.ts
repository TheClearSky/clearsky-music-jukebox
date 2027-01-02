/**
 * Is this only steady noise (tape hiss, rain, a room)? 0 = music, 1 = noise (pure; songLevel.ts holds the lift back then,
 * or the hiss of a quiet song would be lifted until its flicker reads as drums). Noise is both at once:
 *   smooth  averaged over a second its spectrum has no peaks: 0.4-0.8 dB here, 12 real songs 2.6-8.4 (middle values)
 *   steady  its level hardly moves: 0.3-0.7 dB here, those songs 1.9-3.6. A held chord is steady but has peaks, a
 *           brushed drum is smooth but not steady: both stay music.
 */
export type NoiseState = { avg: Float32Array; level: number; moves: number; frames: number; noise: number };
export const initialNoise = (): NoiseState => ({ avg: new Float32Array(0), level: -200, moves: 6, frames: 0, noise: 0 });

const TAU_MS = 700, LOW_HZ = 80, HIGH_HZ = 16000;
/** A bin against the two this far beside it: past the width of one tone in the analyser's window. */
const BESIDE = 3;
const under = (x: number, full: number, none: number) => Math.max(0, Math.min(1, (none - x) / (none - full)));

/** `db`: the spectrum, `w`: each bin's loudness weight (dB), `levelDb`: the frame's weighted power. */
export function hearNoise(st: NoiseState, db: Float32Array, w: Float32Array, hz: number, levelDb: number, dtMs: number): number {
  if (levelDb < -90) return st.noise; // (silence says nothing: a pause keeps what was heard)
  const n = db.length, at = (i: number) => Math.max(-160, Number.isFinite(db[i]) ? db[i] : -160) + w[i];
  if (st.avg.length !== n) (st.avg = new Float32Array(n)), (st.frames = 0);
  const k = 1 - Math.exp(-dtMs / TAU_MS), lo = Math.max(BESIDE + 1, Math.round(LOW_HZ / hz)), hi = Math.min(n - BESIDE, Math.round(HIGH_HZ / hz));
  if (st.frames === 0) {
    for (let i = 1; i < n; i++) st.avg[i] = at(i);
    st.level = levelDb;
  } else for (let i = 1; i < n; i++) st.avg[i] += (at(i) - st.avg[i]) * k;
  const off = levelDb - st.level;
  st.level += off * k;
  st.moves += (Math.min(6, Math.abs(off)) - st.moves) * k; // (at most 6, so the end of a loud song is over in 2-3 s)
  if (st.frames++ % 6) return st.noise; // (the peaks ten times a second)
  const steady = under(st.moves, 1, 1.5);
  if (!steady) return (st.noise = 0);
  let peaks = 0, all = 0;
  for (let i = lo; i < hi; i++) {
    const p = 10 ** (st.avg[i] / 10);
    peaks += p * Math.min(20, Math.abs(st.avg[i] - (st.avg[i - BESIDE] + st.avg[i + BESIDE]) / 2));
    all += p;
  }
  return (st.noise = steady * under(peaks / Math.max(all, 1e-20), 1.1, 1.6));
}
