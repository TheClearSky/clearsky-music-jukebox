import { prefs } from '@/prefs/prefs';
import type { SongAnalysis } from '../model';
import { isIndian } from './indian';

/** A jump to the catchy part lands this much before it: it is heard coming. */
export const BEFORE = 1.5;
type Named = { title: string; artist?: string | null; album?: string | null };

/** Has the song been through the catchy-part scorer, as far as the settings need it? */
export const pickMissing = (a: SongAnalysis) => a.catchy === undefined && prefs.get().catchyPick !== 'old';

/**
 * The song's analysis with its hook and its start point put where the catchy part is, by the way chosen in the settings.
 * What is stored never changes, so another choice shows at once.
 */
export function withCatchy<A extends SongAnalysis | null>(a: A, t: Named): A {
  const how = prefs.get().catchyPick;
  if (!a || how === 'old' || a.catchy === undefined) return a;
  // (too short to have a part worth starting from: it plays whole)
  if (!a.catchy) return { ...a, entry: { time: 0, kind: 'start', conf: 0 } };
  const time = a.catchy[how === 'indian' && isIndian(t) ? 'indian' : 'all'][0], start = Math.max(0, time - BEFORE);
  return { ...a, hook: { start, end: Math.min(a.durationSec, time + 8), conf: 1 }, entry: { time, kind: 'hook', conf: 1 } };
}
