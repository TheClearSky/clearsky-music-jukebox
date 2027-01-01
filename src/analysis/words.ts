import type { LibraryDb } from '@/library/db';
import type { Track } from '@/library/model';
import { getRecords, toCandidate } from '@/lyrics/cache';
import { chooseLyrics } from '@/lyrics/sources';
import type { SongWords } from './analyse';
import { enoughLines } from './parts/lyrics';

/** The song's timed lyrics as far as this device has them already (never asks anybody); null: none, or too few to help.
 *  Lyrics the app wrote down itself are left out: their times are too rough. */
export async function wordsOf(db: LibraryDb, t: Pick<Track, 'trackKey' | 'title'>): Promise<SongWords | null> {
  const r = await getRecords(db, t.trackKey).catch(() => null), ly = r && chooseLyrics([toCandidate(r.sidecar), toCandidate(r.embedded), toCandidate(r.lrclib)]);
  if (ly?.kind !== 'synced') return null;
  const lines = ly.lines.map((l) => ({ t: l.t, text: l.text }));
  return enoughLines(lines) ? { lines, title: t.title } : null;
}
