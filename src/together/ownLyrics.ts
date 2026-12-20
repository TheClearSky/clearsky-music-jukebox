import type { Track } from '@/library/model';
import { libraryDb } from '@/library/store';
import { getRecords, toCandidate } from '@/lyrics/cache';
import { readAudioFile, readEmbedded, readSidecar } from '@/lyrics/files';
import { resolveLyrics } from '@/lyrics/resolve';
import { candidateFromText, chooseLyrics, type ResolvedLyrics } from '@/lyrics/sources';
import { lyricsStore } from '@/lyrics/store';
import { prefs } from '@/prefs/prefs';

/**
 * A song's lyrics for the others, never looked up online by the session: this device's own lyrics view when it has
 * resolved this song (M4 store); else the M4 resolver with `online: false` (it reads the .lrc sidecar and the timed tags
 * from the local file, once per file version, and writes them to the M4 lyrics cache), then the cache's best: sidecar /
 * tag / auto-transcribed records, plus an LRCLIB record only while "Look up lyrics online" is on (as the view would).
 */
export async function ownLyrics(t: Track): Promise<ResolvedLyrics> {
  const st = lyricsStore.get();
  if (st.trackKey === t.trackKey && st.status === 'ready' && st.lyrics.kind !== 'none') return st.lyrics;
  const db = await libraryDb();
  await resolveLyrics(t, { db, online: false, readSidecar, readAudioFile, readEmbedded, lookup: () => Promise.reject(new Error('offline')) }).catch(() => null);
  const recs = await getRecords(db, t.trackKey);
  const embedded = toCandidate(recs.embedded) ?? candidateFromText('embedded', t.plainLyrics);
  return chooseLyrics([toCandidate(recs.sidecar), embedded, prefs.get().lyricsOnline ? toCandidate(recs.lrclib) : null, toCandidate(recs.whisper)]);
}
