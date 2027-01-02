import type { Deck } from './deck';
import { fadeIn, fadeOut } from './plan';

/** The top alone is quiet: a little more of it. */
const THIN = 1.3;
/** After the crossing the new song goes to its own loudness, seconds. */
const TRIM_BACK = 8;

/**
 * The curves of one crossing, on the audio clock (live and in a file): from `t0` on, `len` seconds long. `a` loses its bass
 * in the first quarter, all but its top by the middle, and fades; `b` is whole from its first sound, as loud as `a`
 * (`trim`), and goes to its own loudness after it.
 */
export function cross(a: Deck, b: Deck, t0: number, len: number, trim: number): void {
  const mid = t0 + len / 2, end = t0 + len;
  const line = (p: AudioParam, ...points: [number, number][]) => {
    p.cancelScheduledValues(0);
    p.setValueAtTime(points[0][1], points[0][0]);
    for (const [t, v] of points.slice(1)) p.linearRampToValueAtTime(v, t);
  };
  for (const p of [a.vol.gain, b.vol.gain]) p.cancelScheduledValues(0);
  a.vol.gain.setValueCurveAtTime(fadeOut(), t0, len);
  b.vol.gain.setValueCurveAtTime(fadeIn(), t0, len);
  line(a.dry.gain, [t0, 1], [t0 + len / 4, 0]);
  line(a.mid.gain, [t0, 0], [t0 + len / 4, 1], [mid, 0]);
  line(a.thin.gain, [t0 + len / 4, 0], [mid, THIN]);
  line(b.trim.gain, [t0, trim], [end, trim], [end + TRIM_BACK, 1]);
}
