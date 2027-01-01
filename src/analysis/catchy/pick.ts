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

/** Should the song be listened to again? Its parts were found by an older way, or timed lyrics came since (`words`). */
export const outdated = (a: SongAnalysis, words: boolean) => (a.parts?.by ?? 0) < PARTS_BY || (words && !a.parts?.words);

/**
 * The song's analysis with its hook and its start point put where the catchy part is, by the way chosen in the settings.
 * What is stored never changes, so another choice shows at once.
 */
export function withCatchy<A extends SongAnalysis | null>(a: A, how = prefs.get().catchyPick): A {
  if (!a || how === 'old' || a.catchy === undefined) return a;
  // (too short to have a part worth starting from: it plays whole)
  if (!a.catchy) return { ...a, entry: { time: 0, kind: 'start', conf: 0 } };
  const found = a.catchy.ends?.all, { time, end } = found ? joinChoruses(a.sections, a.catchy.all[0], found) : { time: a.catchy.all[0], end: undefined }, start = Math.max(0, time - BEFORE);
  return { ...a, hook: { start, end: end ?? Math.min(a.durationSec, time + 8), conf: 1 }, entry: { time, kind: 'hook', conf: 1, ...(end ? { end, from: leadUp(a.sections, time) } : {}) } };
}
/** The same for a listening session, where one way counts for everybody (not this device's setting). */
export const catchyPart = (a: SongAnalysis): SongAnalysis => withCatchy(a, 'indian');
