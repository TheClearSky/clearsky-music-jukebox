/**
 * How good the sound of a session's songs is on THIS device, from how fast they arrive here. Pure.
 *
 *   original ──► 64 kbit/s ──► 48 kbit/s       down: the line gives less than 1.4 times what the song needs, or the song ran dry
 *            ◄──           ◄──                 up: one level, after 2.5 times what the better one needs, for a good while
 *
 * Between 1.4 and 2.5 nothing changes, so a line that wavers does not make the sound waver. A level that did not hold (down
 * again within five minutes) has to wait twice as long the next time. What a level means for a song is decided before that song
 * starts (listener.ts): the one that plays is never touched.
 */
export type Level = 0 | 64 | 48;
export type Kbps = 64 | 48;
/** Best first. */
export const LEVELS: readonly Level[] = [0, 64, 48];

export const DOWN_AT = 1.4;
export const UP_AT = 2.5;
/** So much slow arrival (time in which something was really on its way), in at least two measurements. */
export const SLOW_MS = 8000;
export const HOLD_MS = 60_000;
export const HOLD_MAX_MS = 600_000;
/** Down again this soon after going up: the better level did not hold. */
export const HELD_MS = 300_000;
/** A song that runs dry right after a fast measurement does so for another reason (its owner's page slept). */
export const FAST_MS = 30_000;

/** Bytes per second of a copy: its bit rate, and about 4 % for the pages around it. */
export const needOf = (level: Kbps) => (level * 1000 * 1.04) / 8;

export type LineState = {
  level: Level;
  /** Slow measurements in a row. */
  slow: { n: number; ms: number; bytes: number };
  /** Since when every measurement was good enough for the next level up. */
  good: { n: number; since: number } | null;
  changedAt: number;
  upAt: number | null;
  /** How long it must be good before going up. */
  hold: number;
  /** When it last was much faster than needed. */
  fastAt: number;
};
export const newLine = (level: Level = 0, at = 0): LineState => ({ level, slow: { n: 0, ms: 0, bytes: 0 }, good: null, changedAt: at, upAt: null, hold: HOLD_MS, fastAt: -Infinity });

/** `orig`: bytes per second that the songs of now need as they are. `speed`: how fast they play. */
export type LineEvent = { at: number; orig: number; speed?: number } & (
  | { k: 'speed'; /** bytes per second */ bps: number; /** ... over so long */ ms: number; /** The line is what holds it back (not the owner, not the other guests). */ line: boolean }
  | { k: 'dry'; /** What the song that ran dry plays in. */ playing: Level }
);
export type Why = 'slow' | 'ran out' | 'faster';

export function stepLevel(s: LineState, e: LineEvent): { s: LineState; why?: Why } {
  const speed = Math.max(1, e.speed ?? 1);
  const need = (l: Level) => (l === 0 ? e.orig : Math.min(needOf(l), e.orig)) * speed;
  const i = LEVELS.indexOf(s.level);
  const down = (to: Level, why: Why) => {
    const again = s.upAt !== null && e.at - s.upAt < HELD_MS;
    return { s: { ...newLine(to, e.at), hold: again ? Math.min(HOLD_MAX_MS, s.hold * 2) : s.upAt === null ? s.hold : HOLD_MS }, why };
  };
  if (e.k === 'dry') {
    // (a song from before the last change says nothing about the level of now)
    if (i === LEVELS.length - 1 || e.playing !== s.level || e.at - s.fastAt < FAST_MS) return { s };
    return down(LEVELS[i + 1], 'ran out');
  }
  const next: LineState = { ...s, fastAt: e.bps >= UP_AT * need(s.level) ? e.at : s.fastAt };
  if (e.bps < DOWN_AT * need(s.level)) {
    if (!e.line) return { s: next }; // (slow for another reason: no evidence, for or against)
    next.good = null;
    next.slow = { n: s.slow.n + 1, ms: s.slow.ms + e.ms, bytes: s.slow.bytes + (e.bps * e.ms) / 1000 };
    if (i === LEVELS.length - 1 || next.slow.n < 2 || next.slow.ms < SLOW_MS) return { s: next };
    const bps = (next.slow.bytes * 1000) / next.slow.ms;
    return down(LEVELS.slice(i + 1).find((l) => bps >= DOWN_AT * need(l)) ?? 48, 'slow');
  }
  next.slow = { n: 0, ms: 0, bytes: 0 };
  if (i === 0) return { s: next };
  if (e.bps < UP_AT * need(LEVELS[i - 1])) return { s: e.line ? { ...next, good: null } : next };
  next.good = s.good ? { ...s.good, n: s.good.n + 1 } : { n: 1, since: e.at - e.ms };
  if (next.good.n < 3 || e.at - next.good.since < s.hold || e.at - s.changedAt < s.hold) return { s: next };
  return { s: { ...newLine(LEVELS[i - 1], e.at), upAt: e.at, hold: s.hold, fastAt: next.fastAt }, why: 'faster' };
}

/* ---------------- what the user chose ---------------- */
export const QUALITIES = ['auto', 'original', 'light'] as const;
export type Quality = (typeof QUALITIES)[number];
export const QUALITY_WORDS: Record<Quality, { name: string; hint: string }> = {
  auto: { name: 'Auto', hint: 'Lighter sound while this device’s connection is slow. It changes only between songs.' },
  original: { name: 'Always original', hint: 'Songs come as they are. On a slow connection they may pause.' },
  light: { name: 'Lighter', hint: 'Uses about half the data. Songs you keep are still the original files.' },
};
export const levelFor = (q: Quality, auto: Level): Level => (q === 'original' ? 0 : q === 'light' ? (auto || 64) : auto);
