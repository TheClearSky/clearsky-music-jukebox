import type { SongAnalysis } from '@/analysis/model';

/**
 * Drop mode, the arithmetic (pure). Every song starts 10 s before its catchy part, plays on until that part ends (or for
 * the listener's number of bars), and gives way to the next one on a bar line. The queue's order is never touched.
 */
export const BARS = [8, 16, 32] as const;
export type Bars = (typeof BARS)[number];
/** When a song leaves: at the end of its catchy part, or so many bars after the part starts. */
export type Leave = 'end' | number;
/** The same for one song of a planned set, which may also play whole. */
export type SongLeave = Leave | 'song';
/** No end is known (a song without one, an older analysis): this many bars. */
const BARS_ELSE = 16;
export const LEAD = 10;
/** The next song runs along unheard for this long first, so its beat stands on ours before it is heard. */
export const ROLL = 4;
/** Two songs further apart than this keep their own tempo (a voice stretched more sounds wrong); they cross over without a beat lock. */
export const STRETCH = 0.12;
/** Below this the beat found by the analysis is a guess. */
const TRUST = 0.4;

export type SongMap = Pick<SongAnalysis, 'bpm' | 'bpmConf' | 'downbeats' | 'entry' | 'durationSec'> & Partial<Pick<SongAnalysis, 'energy' | 'curveHz'>> & { /** A better one is on its way. */ rough?: boolean };

const nearest = (list: readonly number[], t: number) => list.reduce((b, x, i) => (Math.abs(x - t) < Math.abs(list[b] - t) ? i : b), 0);
const steady = (m: SongMap) => m.bpmConf >= TRUST && m.downbeats.length >= 12;
/** One bar around `t`, in seconds of the song (from its own beats: a played band drifts from its average tempo). */
export function barAt(m: SongMap, t: number): number {
  const d = m.downbeats, i = Math.max(0, Math.min(d.length - 5, nearest(d, t)));
  return d.length >= 5 ? (d[i + 4] - d[i]) / 4 : 240 / (m.bpm || 120);
}

/** Where the song starts. For the whole part: where the lines before its catchy part begin. For a number of bars: the bar line at or before 10 s ahead of the drop, or earlier when its crossing and one bar more take longer. (Later than the very start, when it can be: the unheard run needs room.) */
export function startOf(m: SongMap | null, leave: SongLeave = BARS_ELSE): number {
  if (!m || leave === 'song' || m.entry.kind === 'start') return 0;
  const least = m.entry.time - Math.max(LEAD, crossing(m, m.entry.time) + barAt(m, m.entry.time));
  // (the whole part: with the lines that lead up to it)
  const want = leave === 'end' && m.entry.from !== undefined ? Math.min(least, m.entry.from) : least;
  if (!m.downbeats.length) return Math.max(0, want);
  const t = want <= 0 ? m.downbeats[0] : (m.downbeats.filter((x) => x <= want + 0.05).at(-1) ?? m.downbeats[0]);
  if (t >= ROLL) return t;
  return m.downbeats.find((x) => x >= ROLL && x <= m.entry.time - 4) ?? Math.max(0, t);
}

/** The longest crossing, seconds. */
const CROSS_MAX = 8;
/** How long the crossing takes, in seconds of the song that leaves: four bars, 8 s at most (blind listening test, 2026-12-30: with the leaving song thinned out, long beat a short fade, also between songs whose beats do not match). */
export const crossing = (m: SongMap | null, at: number) => (m && m.downbeats.length >= 5 ? Math.min(CROSS_MAX, 4 * barAt(m, at)) : 5);

/**
 * The crossing between two songs: as long as the leaving one likes it, shorter (never under two bars) when the coming
 * song's catchy part would start before it is over. `ratio`: how fast the coming song runs (null: its own speed).
 */
export function crossingInto(a: SongMap | null, out: number, b: SongMap | null, start: number, ratio: number | null): number {
  const len = crossing(a, out);
  if (!b || b.entry.kind === 'start') return len;
  const room = (b.entry.time - start - barAt(b, start)) / (ratio ?? 1), least = Math.min(len, a && a.downbeats.length >= 5 ? 2 * barAt(a, out) : len);
  return Math.max(least, len > room + 0.01 ? len / 2 : len);
}

/**
 * When the song gives way, for one that is at `now`: on the bar line where the catchy part ends, or N bars after its start, or (when that has passed, or there is no
 * drop and no chorus to count from) as late as a whole crossing still fits. null: too late, it just ends.
 */
export function leaveAt(m: SongMap | null, bars: SongLeave, now: number, duration: number): number | null {
  const end = (m?.durationSec || duration) - 0.5;
  if (!m || !m.downbeats.length) {
    const t = end - 5;
    return t > now ? t : null;
  }
  const d = m.downbeats, fits = (t: number) => t + crossing(m, t) <= end;
  const late = d.filter(fits).at(-1) ?? null;
  const after = m.entry.kind === 'start' || bars === 'song' ? undefined : bars === 'end' && m.entry.end !== undefined ? d[nearest(d, m.entry.end)] : d[nearest(d, m.entry.time) + (bars === 'end' ? BARS_ELSE : bars)];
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

/** The most the coming song is turned up or down to come in as loud as the one that leaves, dB. */
export const TRIM = 4;
/**
 * That trim (a factor). `a`, `b`: mean power measured in the last seconds of the leaving song, and in the coming one while
 * it runs unheard before `start`; its own loudness curve says how much louder it is from there on.
 */
export function trimFor(a: number | null, b: number | null, m: SongMap | null, start: number): number {
  if (!a || !b || a < 1e-6 || b < 1e-6) return 1; // (under -60 dB: silence says nothing)
  const hz = m?.curveHz ?? 0, mean = (t0: number, t1: number) => {
    const x = m?.energy?.slice(Math.max(0, Math.floor(t0 * hz)), Math.ceil(t1 * hz)) ?? [];
    return x.length ? x.reduce((s, v) => s + v, 0) / x.length : null;
  };
  const before = mean(start - ROLL, start), after = mean(start, start + CROSS_MAX);
  // (the curve is 0..1 over 40 dB; at 0 it only says "quieter than that")
  if (before !== null && before < 0.05) return 1;
  const rise = before === null || after === null ? 0 : (after - before) * 40;
  const db = 10 * Math.log10(a / b) - rise;
  return 10 ** (Math.max(-TRIM, Math.min(TRIM, db)) / 20);
}

/** Equal power: the two together stay as loud as one. */
/** (the coming song is there early: the leaving one is thin by then) */
export const fadeIn = (n = 64) => Float32Array.from({ length: n }, (_, i) => Math.sin(Math.min(1, (1.6 * i) / (n - 1)) * (Math.PI / 2)));
export const fadeOut = (n = 64) => Float32Array.from({ length: n }, (_, i) => Math.cos((i / (n - 1)) * (Math.PI / 2)));
