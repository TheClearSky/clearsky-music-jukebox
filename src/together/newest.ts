/**
 * State the host says again and again, and what a guest keeps of it (ANALYSIS.md X2-X4, X14, X23; 2026-12-22).
 *
 * The network may lose, repeat or reorder any copy. Two rules make every order end the same:
 *   1. Every message carries `n`, which only rises at its sender (seeded with the clock, so a reloaded page goes on
 *      higher), and the receiver keeps the highest (`isNewer`). An older or repeated copy changes nothing.
 *   2. jb.now, sent every 4 s, names the `n` of the cover and the lyrics that belong to its song (`cn`, `ln`). A guest
 *      that holds an older one, or none, has lost a copy and asks again (`createAsker`: 4 s, 8 s, 16 s, then every 30 s,
 *      without an end: a limit on the count can always be outlasted by an outage). A guest's powers are its own, so
 *      they are not in jb.now: the host repeats them every RULES_REPEAT_MS.
 */
import { roomNow } from './heard';

export const ASK_FIRST_MS = 4000;
export const ASK_MAX_MS = 30_000;
export const RULES_REPEAT_MS = 12_000;

export const isNewer = (n: number, held: number | undefined): boolean => held === undefined || n > held;

/** The sender's numbers: always rising, also over a reload (one device, one clock). */
export function createCounter(now: () => number = roomNow) {
  let n = 0;
  return () => (n = Math.max(n + 1, now()));
}

/** Guest: what jb.now says exists and this page does not hold ('' = nothing is missing). */
export function missing(now: { id: string; cn?: number; ln?: number } | null, cover: number | undefined, lyrics: number | undefined): string {
  if (!now) return '';
  const c = now.cn !== undefined && isNewer(now.cn, cover) ? `c${now.cn}` : '';
  const l = now.ln !== undefined && isNewer(now.ln, lyrics) ? `l${now.ln}` : '';
  return c || l ? `${now.id}|${c}${l}` : '';
}

/** When to ask for what is missing: the first time after ASK_FIRST_MS (it is usually on its way), then slower. */
export function createAsker() {
  let what = '';
  let next = 0;
  let wait = ASK_FIRST_MS;
  return {
    due(miss: string, now: number): boolean {
      if (miss !== what) {
        what = miss;
        wait = ASK_FIRST_MS;
        next = now + wait;
        return false;
      }
      if (!miss || now < next) return false;
      wait = Math.min(ASK_MAX_MS, wait * 2);
      next = now + wait;
      return true;
    },
  };
}

/** A repeated copy of something said once (jb.answer): true the first time. */
export function createSeen(cap = 100) {
  const seen = new Set<string>();
  return (key: string): boolean => {
    if (seen.has(key)) return false;
    seen.add(key);
    if (seen.size > cap) seen.delete(seen.values().next().value as string);
    return true;
  };
}
