import { prefs } from '@/prefs/prefs';
import { PARTS_BY, type SongAnalysis } from '../model';

/** A jump to the catchy part lands this much before it: it is heard coming. */
export const BEFORE = 1.5;
/** The whole part begins with the lines before the catchy one: at the section line at least this long before it ... */
const LEAD_UP = 20;
/** ... and when that is further away than this, simply 30 s before. */
const LEAD_UP_MOST = 45;
export function leadUp(sections: SongAnalysis['sections'], time: number): number {
  const line = sections.filter((s) => s.start <= time - LEAD_UP).at(-1)?.start ?? 0;
  return time - line <= LEAD_UP_MOST ? line : time - 30;
}

const isChorus = (s?: { label: string }) => s?.label === 'chorus' || s?.label === 'drop';
/**
 * A catchy part that lies in a chorus, with the choruses right before and after it (reported: "shies away from playing
 * the chorus when multiple choruses are playing in succession"). The part never gets shorter,
 * and the whole of it plays, however long that is.
 */
export function joinChoruses(sections: SongAnalysis['sections'], time: number, end: number): { time: number; end: number } {
  const mostly = (s: { start: number; end: number }) => Math.min(end, s.end) - Math.max(time, s.start) > 0.5 * Math.min(end - time, s.end - s.start);
  let first = sections.findIndex((s) => isChorus(s) && mostly(s)), last = first;
  if (first < 0) return { time, end };
  while (isChorus(sections[last + 1])) last++;
  const till = Math.max(end, sections[last].end);
  while (isChorus(sections[first - 1])) first--;
  return { time: Math.min(time, sections[first].start), end: till };
}

/** An earlier chorus this much quieter (dB) than the one of the strongest part is not yet the real one. */
const QUIETER = 3;
/** A first time shorter than this, or than this much of the strongest, is only a taste of it. */
const SHORTEST = 8, TASTE = 0.6;
/**
 * The first time of a song's catchy part (`time` to `end`): what the analyser kept as the first one good enough, else, for a song
 * analysed before it kept that, the first choruses in its sections. The same part when there is none before it.
 */
export function firstTime(a: Pick<SongAnalysis, 'sections' | 'catchy'>, time: number, end: number): { time: number; end: number } {
  const kept = a.catchy?.first;
  if (kept) return kept[0] < time ? { time: kept[0], end: kept[1] } : { time, end };
  const s = a.sections, own = s.filter((x) => isChorus(x) && Math.min(end, x.end) - Math.max(time, x.start) > 0.5 * Math.min(end - time, x.end - x.start)), loud = Math.max(...own.map((x) => x.loud)), least = Math.max(SHORTEST, TASTE * own.reduce((t, x) => t + x.end - x.start, 0));
  if (!own.length) return { time, end };
  for (let i = 0, j; i < s.length; i = j + 1) {
    j = i;
    if (!isChorus(s[i])) continue;
    while (isChorus(s[j + 1])) j++;
    if (s[j].end > time) break;
    if (s[j].end - s[i].start >= least && s.slice(i, j + 1).some((x) => x.loud >= loud - QUIETER)) return { time: s[i].start, end: s[j].end };
  }
  return { time, end };
}

/** Should the song be listened to again? Its parts were found by an older way, or timed lyrics came since (`words`). */
export const outdated = (a: SongAnalysis, words: boolean) => (a.parts?.by ?? 0) < PARTS_BY || (words && !a.parts?.words);

/**
 * The song's analysis with its hook and its start point put where the catchy part is, by the way chosen in the settings.
 * What is stored never changes, so another choice shows at once.
 */
export function withCatchy<A extends SongAnalysis | null>(a: A, how = prefs.get().catchyPick, which = prefs.get().catchyWhich): A {
  if (!a || how === 'old' || a.catchy === undefined) return a;
  // (too short to have a part worth starting from: it plays whole)
  if (!a.catchy) return { ...a, entry: { time: 0, kind: 'start', conf: 0 } };
  // (no end is stored for one that runs to the end of the song: it has none either way, but a first time of it does)
  const found = a.catchy.ends?.all, best = joinChoruses(a.sections, a.catchy.all[0], found ?? a.durationSec), first = which === 'first' ? firstTime(a, best.time, best.end) : best, part = found || first.time < best.time ? first : null;
  const { time, end } = part ? joinChoruses(a.sections, part.time, part.end) : { time: a.catchy.all[0], end: undefined }, start = Math.max(0, time - BEFORE);
  return { ...a, hook: { start, end: end ?? Math.min(a.durationSec, time + 8), conf: 1 }, entry: { time, kind: 'hook', conf: 1, ...(end ? { end, from: leadUp(a.sections, time) } : {}) } };
}
/** The same for a listening session. Only the host asks: it says where each song starts and gives way, for everybody, so its choice
 * between the strongest and the first time is the session's. The way of finding is the same everywhere. */
export const catchyPart = (a: SongAnalysis, which = prefs.get().catchyWhich): SongAnalysis => withCatchy(a, 'indian', which);
