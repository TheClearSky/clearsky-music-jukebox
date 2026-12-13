import type { LibraryDb } from '@/library/db';
import type { Candidate, LyricsSource } from './sources';

/**
 * The lyrics cache (IndexedDB store `lyrics`, DB v5). One record per song AND source, so an online answer never
 * overwrites a local one. Keyed by trackKey (survives moves and renames, like likes and stats).
 *   found: false            "looked, nothing there" (LRCLIB not found; no tags; no sidecar); retried later
 *   sig                     for local sources: fileKey|size|lastModified of what was read (re-read when it changes)
 *   model                   for auto-transcribed lyrics: which model made them
 */
export type LyricsRecord = {
  id: string;
  trackKey: string;
  source: LyricsSource;
  found: boolean;
  synced: string | null;
  plain: string | null;
  instrumental?: boolean;
  /** Word timings present in `synced` (enhanced LRC). */
  words?: boolean;
  sig?: string;
  model?: string;
  at: number;
};

export const recordId = (source: LyricsSource, trackKey: string) => `${source}|${trackKey}`;
/** A cached "not found" from LRCLIB is asked again after this long (LRCLIB adds missing songs over time). */
export const NOT_FOUND_RETRY_MS = 14 * 24 * 3600 * 1000;

export async function getRecords(db: LibraryDb, trackKey: string): Promise<Partial<Record<LyricsSource, LyricsRecord>>> {
  const out: Partial<Record<LyricsSource, LyricsRecord>> = {};
  const tx = db.transaction('lyrics');
  for (const s of ['sidecar', 'embedded', 'lrclib', 'whisper'] as const) {
    const r = await tx.store.get(recordId(s, trackKey));
    if (r) out[s] = r;
  }
  await tx.done;
  return out;
}

export async function putRecord(db: LibraryDb, r: Omit<LyricsRecord, 'id' | 'at'> & { at?: number }): Promise<LyricsRecord> {
  const rec: LyricsRecord = { ...r, id: recordId(r.source, r.trackKey), at: r.at ?? Date.now() };
  await db.put('lyrics', rec);
  return rec;
}

export async function deleteRecord(db: LibraryDb, source: LyricsSource, trackKey: string): Promise<void> {
  await db.delete('lyrics', recordId(source, trackKey));
}

export const toCandidate = (r: LyricsRecord | undefined): Candidate | null =>
  r && r.found ? { source: r.source, synced: r.synced, plain: r.plain, instrumental: r.instrumental } : null;
