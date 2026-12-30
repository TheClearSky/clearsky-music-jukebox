import type { SongAnalysis } from '@/analysis/model';

/**
 * Drop mode, the arithmetic (pure). Every song starts 10 s before its drop, plays on for the listener's number of bars
 * after it, and gives way to the next one on a bar line. The queue's order is never touched.
 */
export const BARS = [8, 16, 32] as const;
export type Bars = (typeof BARS)[number];
export const LEAD = 10;
/** The next song runs along unheard for this long first, so its beat stands on ours before it is heard. */
export const ROLL = 4;
/** Two songs further apart than this keep their own tempo (a voice stretched more sounds wrong); they cross over without a beat lock. */
export const STRETCH = 0.12;
/** Below this the beat found by the analysis is a guess. */
const TRUST = 0.4;

export type SongMap = Pick<SongAnalysis, 'bpm' | 'bpmConf' | 'downbeats' | 'entry' | 'durationSec'> & { /** A better one is on its way. */ rough?: boolean };

const nearest = (list: readonly number[], t: number) => list.reduce((b, x, i) => (Math.abs(x - t) < Math.abs(list[b] - t) ? i : b), 0);
const steady = (m: SongMap) => m.bpmConf >= TRUST && m.downbeats.length >= 12;
/** One bar around `t`, in seconds of the song (from its own beats: a played band drifts from its average tempo). */
export function barAt(m: SongMap, t: number): number {
  const d = m.downbeats, i = Math.max(0, Math.min(d.length - 5, nearest(d, t)));
  return d.length >= 5 ? (d[i + 4] - d[i]) / 4 : 240 / (m.bpm || 120);
}

/** Where the song starts: the bar line at or before 10 s ahead of the drop, or earlier when its crossing and one bar more take longer. (Later than the very start, when it can be: the unheard run needs room.) */
export function startOf(m: SongMap | null): number {
  if (!m || m.entry.kind === 'start') return 0;
  const want = m.entry.time - Math.max(LEAD, crossing(m, m.entry.time) + barAt(m, m.entry.time));
  if (!m.downbeats.length) return Math.max(0, want);
  const t = want <= 0 ? m.downbeats[0] : (m.downbeats.filter((x) => x <= want + 0.05).at(-1) ?? m.downbeats[0]);
  if (t >= ROLL) return t;
  return m.downbeats.find((x) => x >= ROLL && x <= m.entry.time - 4) ?? Math.max(0, t);
}

/** How long the crossing takes, in seconds of the song that leaves: four bars, two when they are slow. */
export const crossing = (m: SongMap | null, at: number) => (m && steady(m) ? barAt(m, at) * (barAt(m, at) * 4 <= 9 ? 4 : 2) : 5);

/**
 * The crossing between two songs: as long as the leaving one likes it, shorter (never under two bars) when the coming
 * song's catchy part would start before it is over. `ratio`: how fast the coming song runs (null: its own speed).
 */
export function crossingInto(a: SongMap | null, out: number, b: SongMap | null, start: number, ratio: number | null): number {
  const len = crossing(a, out);
  if (!b || b.entry.kind === 'start') return len;
  const room = (b.entry.time - start - barAt(b, start)) / (ratio ?? 1), least = Math.min(len, a && steady(a) ? 2 * barAt(a, out) : len);
  return Math.max(least, len > room ? len / 2 : len);
}

/**
 * When the song gives way, for one that is at `now`: N bars after the drop, or (when that has passed, or there is no
 * drop and no chorus to count from) as late as a whole crossing still fits. null: too late, it just ends.
 */
export function leaveAt(m: SongMap | null, bars: number, now: number, duration: number): number | null {
  const end = (m?.durationSec || duration) - 0.5;
  if (!m || !m.downbeats.length) {
    const t = end - 5;
    return t > now ? t : null;
  }
  const d = m.downbeats, fits = (t: number) => t + crossing(m, t) <= end;
  const late = d.filter(fits).at(-1) ?? null;
  const after = m.entry.kind === 'start' ? undefined : d[nearest(d, m.entry.time) + bars];
  if (after !== undefined && after > now && fits(after)) return after;
  return late !== null && late > now ? late : null;
}

/** The next bar line after `t` that still leaves room (the next song was not ready in time). */
export const laterBar = (m: SongMap | null, t: number, duration: number): number | null => {
  const end = (m?.durationSec || duration) - 0.5, x = m?.downbeats.length ? m.downbeats.find((b) => b > t + 0.05) : t + 1;
  return x !== undefined && x + crossing(m, x) <= end ? x : null;
};

/**
 * How fast the next song has to run for its bars to be as long as ours (1 = as it is), or null when it cannot: no clear
 * beat, or too far apart. Half and double time count as the same beat (70 under 140).
 */
export function match(a: SongMap | null, out: number, b: SongMap | null, start: number): number | null {
  if (!a || !b || !steady(a) || !steady(b)) return null;
  let r = barAt(b, start) / barAt(a, out);
  if (!(r > 0) || !Number.isFinite(r)) return null;
  while (r > Math.SQRT2) r /= 2;
  while (r < Math.SQRT1_2) r *= 2;
  return Math.abs(r - 1) <= STRETCH ? r : null;
}

/** Equal power: the two together stay as loud as one. */
export const fadeIn = (n = 64) => Float32Array.from({ length: n }, (_, i) => Math.sin((i / (n - 1)) * (Math.PI / 2)));
export const fadeOut = (n = 64) => Float32Array.from({ length: n }, (_, i) => Math.cos((i / (n - 1)) * (Math.PI / 2)));
