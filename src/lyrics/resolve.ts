import type { LibraryDb } from '@/library/db';
import type { Track } from '@/library/model';
import { getRecords, NOT_FOUND_RETRY_MS, putRecord, toCandidate, deleteRecord, type LyricsRecord } from './cache';
import type { EmbeddedLyrics } from './embedded';
import type { LrclibQuery, LrclibResult } from './lrclib';
import { candidateFromText, chooseLyrics, needsOnline, type Candidate, type ResolvedLyrics } from './sources';

/**
 * Find the lyrics of one song (M4 WP1), cheapest first, caching every answer:
 *   1. sidecar "Song.lrc"  (re-read each time the folder is readable: cheap, and the user may have just added it)
 *   2. tags in the file    (the scanner's plainLyrics at once; SYLT / LRC tags read once per file version, cached)
 *   3. LRCLIB              (only with `online` on, only when 1-2 gave nothing synced; "not found" cached 14 days)
 *   4. auto-transcribed    (made earlier on this device with Whisper, on request; cached like the rest)
 * Pure apart from the injected deps, so tests run it on fakes.
 */
export type ResolveDeps = {
  db: LibraryDb;
  online: boolean;
  /** Force a fresh LRCLIB lookup ("Look again"). */
  forceOnline?: boolean;
  readSidecar: (t: Track) => Promise<string | null>;
  readAudioFile: (t: Track) => Promise<Blob | null>;
  readEmbedded: (file: Blob) => Promise<EmbeddedLyrics>;
  lookup: (q: LrclibQuery) => Promise<LrclibResult>;
  now?: () => number;
};

export type ResolveInfo = {
  /** LRCLIB was asked (or answered from the cache) for this song. */
  onlineChecked: boolean;
  /** The lookup failed (offline, server error): nothing was cached, it is tried again next time. */
  onlineError: string | null;
  /** The song's folder could be read (else local sources came from the cache or the scan only). */
  localReadable: boolean;
};
export type ResolveResult = { lyrics: ResolvedLyrics; info: ResolveInfo };

export const fileSig = (t: Track) => `${t.fileKey}|${t.sizeBytes}|${t.lastModified}`;

export async function resolveLyrics(t: Track, deps: ResolveDeps): Promise<ResolveResult> {
  const now = deps.now ?? Date.now;
  const recs = await getRecords(deps.db, t.trackKey);
  const info: ResolveInfo = { onlineChecked: false, onlineError: null, localReadable: false };

  // 1. sidecar
  let sidecar: Candidate | null = toCandidate(recs.sidecar);
  const side = await deps.readSidecar(t).catch(() => null);
  if (side !== null) {
    info.localReadable = true;
    sidecar = candidateFromText('sidecar', side);
    if (sidecar) await putRecord(deps.db, { trackKey: t.trackKey, source: 'sidecar', found: true, synced: sidecar.synced, plain: sidecar.plain, sig: fileSig(t) });
    else if (recs.sidecar) await deleteRecord(deps.db, 'sidecar', t.trackKey);
  }

  // 2. embedded: the scan's plain lyrics (or LRC text) now; synced tags from the file once per file version.
  const scanned = candidateFromText('embedded', t.plainLyrics);
  let tagRec: LyricsRecord | undefined = recs.embedded?.sig === fileSig(t) ? recs.embedded : undefined;
  if (!tagRec && !(sidecar?.synced || scanned?.synced)) {
    const file = await deps.readAudioFile(t).catch(() => null);
    if (file) {
      info.localReadable = true;
      const found = await deps.readEmbedded(file).catch((): EmbeddedLyrics => ({ synced: null, plain: null }));
      tagRec = await putRecord(deps.db, { trackKey: t.trackKey, source: 'embedded', found: Boolean(found.synced || found.plain), synced: found.synced, plain: found.plain, sig: fileSig(t) });
    } else tagRec = recs.embedded; // unreadable now: an older read is still better than nothing
  }
  const fromTags = toCandidate(tagRec);
  const embedded: Candidate | null =
    fromTags || scanned ? { source: 'embedded', synced: fromTags?.synced ?? scanned?.synced ?? null, plain: fromTags?.plain ?? scanned?.plain ?? null } : null;

  // 3. LRCLIB (opt-in)
  let online: Candidate | null = null;
  if (deps.online && (needsOnline([sidecar, embedded]) || deps.forceOnline)) {
    const r = recs.lrclib;
    const asked = `${t.artist}|${t.title}`; // (a song whose names were read better since is looked for again)
    const fresh = r && !deps.forceOnline && (r.found || (r.sig === asked && now() - r.at < NOT_FOUND_RETRY_MS));
    if (fresh) {
      online = toCandidate(r);
      info.onlineChecked = true;
    } else {
      try {
        const res = await deps.lookup({ artist: t.artist, title: t.title, album: t.album, durationSec: t.durationMs / 1000 });
        const rec = await putRecord(deps.db, res.found
          ? { trackKey: t.trackKey, source: 'lrclib', found: true, synced: res.synced, plain: res.plain, instrumental: res.instrumental, words: res.words, at: now() }
          : { trackKey: t.trackKey, source: 'lrclib', found: false, synced: null, plain: null, sig: asked, at: now() });
        online = toCandidate(rec);
        info.onlineChecked = true;
      } catch (e) {
        info.onlineError = e instanceof Error ? e.message : String(e);
        online = toCandidate(r);
      }
    }
  }

  // 4. auto-transcribed (local data made on this device; shown only when nothing better exists)
  const auto = toCandidate(recs.whisper);
  return { lyrics: chooseLyrics([sidecar, embedded, online, auto]), info };
}
