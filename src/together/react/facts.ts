/**
 * What the recap of a session needs for its most loved moments (M24, 3.3), one for each stamp of each message that
 * counted, this person's own too: which song, which second of it, who, which stamp and how often. Reactions do not know
 * the recap: whoever wants the facts listens. Joined with one line: `reactFacts.on(recapFeed.add)`.
 */
export type ReactFact = { kind: 'react'; /** The session's id of the song. */ sid: string; sec: number; /** Member id. */ from: string; what: string; /** 1 to 20 */ n: number };
const listeners = new Set<(f: ReactFact) => void>();
export const reactFacts = {
  on: (l: (f: ReactFact) => void) => (listeners.add(l), () => void listeners.delete(l)),
  tell: (f: ReactFact) => listeners.forEach((l) => l(f)),
};

export type Line = { sid: string; pos: number; rate: number; playing: boolean };
/** Turns a moment of the session's clock into a song and a second. It remembers the song before: a reaction to its last
 *  note comes when the next one plays already. */
export function createPlace() {
  let now: (Line & { t: number }) | null = null, before: (Line & { t: number }) | null = null;
  const at = (x: Line & { t: number }, t: number) => x.pos + (x.playing ? ((t - x.t) / 1000) * x.rate : 0);
  return {
    /** About once a second, and with each reaction. */
    look(l: Line | null, t: number) {
      if (now && now.sid !== l?.sid) before = now;
      now = l && { ...l, t };
    },
    of(t: number): { sid: string; sec: number } | null {
      if (now && at(now, t) >= 0) return { sid: now.sid, sec: Math.min(86_400, at(now, t)) };
      return before && t - before.t < 10_000 ? { sid: before.sid, sec: Math.min(86_400, Math.max(0, at(before, t))) } : now && at(now, t) > -10 ? { sid: now.sid, sec: 0 } : null;
    },
  };
}
