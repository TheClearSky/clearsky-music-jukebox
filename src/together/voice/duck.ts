/** The music gets quieter while somebody talks (M16 3.6). */
export const DUCK_DB = { off: 0, little: -6, lot: -14 } as const;
/** So long it must be heard before the music goes down, and quiet before it comes back. */
export const LOUD_MS = 100;
export const HOLD_MS = 600;
export const DOWN_MS = 120;
export const UP_MS = 900;

export function createDuck(move: (db: number, ms: number) => void) {
  let at = 0, since: number | null = null, last = -Infinity;
  const go = (db: number) => {
    if (db !== at) (move(db, db < at ? DOWN_MS : UP_MS), (at = db));
  };
  return {
    /** About ten times a second. `db`: how much, 0 when it is not wanted. */
    step(loud: boolean, db: number, now: number) {
      if (!loud) since = null;
      else if (now - (since ??= now) >= LOUD_MS) last = now;
      go(now - last < HOLD_MS ? db : 0);
    },
    off: () => ((last = -Infinity), (since = null), go(0)),
  };
}
