import type { Q } from './protocol';

/**
 * How much voice this device can take (M16 3.7). Songs come first: voice and songs share one line, and the browser lets
 * neither wait for the other, so each receiver says it and the others obey.
 *   full   as it is
 *   low    half the bits, and nothing at all while nobody says anything: songs come in a lighter copy, or the line queues
 *   none   the voices wait: the song that plays is about to run dry, and this line is what holds it back
 */
export type Line = { /** Seconds of the playing song that are here. */ ahead: number; /** All of it is. */ toEnd: boolean; /** This device's line is what holds the bytes back. */ line: boolean; /** Songs come in a lighter copy. */ light: boolean };
export const DRY_S = 5;
export const LATE_MS = 250;
export const LATE_FOR_MS = 10_000;
export const BACK_MS = 30_000;
const STEPS: readonly Q[] = ['full', 'low', 'none'];

export function createTake() {
  let q: Q = 'full', best = Infinity, late: number | null = null, calm: number | null = null;
  return {
    /** `rtt`: there and back now, ms (null: not known). `keep`: the person wants the voices in any case. */
    step(l: Line | null, rtt: number | null, keep: boolean, now: number): Q {
      if (rtt !== null) {
        best = Math.min(best, rtt);
        if (rtt < best + LATE_MS) late = null;
        else late ??= now;
      }
      const slow = !!l?.light || (late !== null && now - late >= LATE_FOR_MS);
      const want: Q = l && !l.toEnd && l.ahead < DRY_S && l.line && !keep ? 'none' : slow ? 'low' : 'full';
      if (keep && q === 'none') q = 'low';
      const [w, h] = [STEPS.indexOf(want), STEPS.indexOf(q)];
      if (w >= h) return (calm = null), (q = want);
      // (better: one step, after the cause has been gone for long enough)
      calm ??= now;
      if (now - calm >= BACK_MS) (q = STEPS[h - 1]), (calm = null);
      return q;
    },
  };
}
