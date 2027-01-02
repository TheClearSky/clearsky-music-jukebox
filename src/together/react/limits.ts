import type { Kind, Press } from './protocol';

/** How much of it there can be (pure, no clock of its own). What the screen does with them: scene.ts. */

/** One that counts, as the screens get it. */
export type Seen = { from: string; name: string; me: boolean; k: Kind; c: number };

/* ---- sending ---- */
export const TAPS_AT_ONCE = 6;
export const TAPS_PER_S = 3;
/** The first press waits this long for more of them... */
export const GATHER_MS = 250;
/** ...and the next message this long after the last: at most 4 in 2 s, also when the line bunches them a little. */
export const SEND_EVERY_MS = 650;
/* ---- receiving, for each person ---- */
export const WINDOW_MS = 2000;
export const MESSAGES_IN_WINDOW = 4;
export const STAMPS_IN_WINDOW = 12;
/** Older than this on arrival: the moment has passed, and it is not shown. */
export const AGE_MS = 5000;
/** It still counts for the recap until then: on a slow line, or on a computer that is overloaded, a message can be some
 *  seconds late. */
export const COUNT_MS = 30_000;

/** May this press go out? A quick hand gets 6, then 3 a second. (With the two waits above that is never more than the
 *  others take: 6 and then 2.2 s of pressing in one window of theirs, 12.) */
export function createBucket() {
  let left = TAPS_AT_ONCE, at = -Infinity;
  return (now: number): boolean => {
    left = Math.min(TAPS_AT_ONCE, left + (Math.max(0, now - at) / 1000) * TAPS_PER_S);
    at = now;
    if (left < 1) return false;
    left--;
    return true;
  };
}

/** What is taken of a message. A changed app can send what it likes: the rest is left out without a word. */
export function createGate() {
  const last = new Map<string, { t: number; c: number }[]>();
  return (from: string, l: readonly Press[], now: number): Press[] => {
    const was = (last.get(from) ?? []).filter((x) => now - x.t < WINDOW_MS);
    last.set(from, was);
    let room = STAMPS_IN_WINDOW - was.reduce((n, x) => n + x.c, 0);
    if (was.length >= MESSAGES_IN_WINDOW || room <= 0) return [];
    const out: Press[] = [];
    for (const { k, c } of l) {
      const n = Math.min(c, room);
      if (n > 0) out.push({ k, c: n });
      room -= n;
    }
    was.push({ t: now, c: out.reduce((n, x) => n + x.c, 0) });
    return out;
  };
}
