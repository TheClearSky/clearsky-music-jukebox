import type { LibraryDb } from '@/library/db';
import { ANALYSIS_VERSION, type SongAnalysis } from './model';
import type { SongLabels } from './score';

/** M9 persistence: analyses and hand labels in the library database, keyed by trackKey (survives moves and rescans). */
export async function getAnalysis(db: LibraryDb, trackKey: string): Promise<SongAnalysis | null> {
  const a = await db.get('analysis', trackKey);
  return a && a.version === ANALYSIS_VERSION ? a : null;
}
export const putAnalysis = (db: LibraryDb, a: SongAnalysis) => db.put('analysis', a).then(() => undefined);
/** trackKeys that already have a current analysis (to skip them in the queue). */
export async function analysedKeys(db: LibraryDb): Promise<Set<string>> {
  const out = new Set<string>();
  let cursor = await db.transaction('analysis').store.openCursor();
  while (cursor) {
    if (cursor.value.version === ANALYSIS_VERSION) out.add(cursor.key);
    cursor = await cursor.continue();
  }
  return out;
}

export const getLabels = (db: LibraryDb, trackKey: string) => db.get('labels', trackKey).then((l) => l ?? null);
export const putLabels = (db: LibraryDb, l: SongLabels) => db.put('labels', { ...l, marks: [...l.marks].sort((a, b) => a.t - b.t) }).then(() => undefined);
export const deleteLabels = (db: LibraryDb, trackKey: string) => db.delete('labels', trackKey);
export const allLabels = (db: LibraryDb) => db.getAll('labels');

/** The JSON file the label page exports (and imports): every labelled song, plus the analyser's result for each. */
export type LabelsExport = { app: 'clearsky-music-jukebox'; kind: 'section-labels'; version: 1; exportedAt: string; songs: (SongLabels & { analysis?: SongAnalysis | null })[] };
export async function exportLabels(db: LibraryDb, withAnalysis = true): Promise<LabelsExport> {
  const songs = await allLabels(db);
  return {
    app: 'clearsky-music-jukebox',
    kind: 'section-labels',
    version: 1,
    exportedAt: new Date().toISOString(),
    songs: await Promise.all(songs.map(async (s) => (withAnalysis ? { ...s, analysis: await getAnalysis(db, s.trackKey) } : s))),
  };
}
/** Import labels from an export; existing songs are overwritten only when the file's copy is newer. Returns the count written. */
export async function importLabels(db: LibraryDb, data: unknown): Promise<number> {
  const d = data as Partial<LabelsExport>;
  if (d?.kind !== 'section-labels' || !Array.isArray(d.songs)) throw new Error('Not a section-labels file.');
  let n = 0;
  for (const raw of d.songs) {
    if (!raw?.trackKey || !Array.isArray(raw.marks)) continue;
    const { analysis: _drop, ...s } = raw;
    void _drop;
    const cur = await getLabels(db, s.trackKey);
    if (!cur || cur.updatedAt < s.updatedAt) (await putLabels(db, s), n++);
  }
  return n;
}
