import { pickCover, sha256Hex } from './covers';
import { KEPT_ID, METADATA_VERSION, isAudioFile, type Cover, type Track } from './model';
import { MAX_TAG_READ_BYTES, readTags, type ReadResult } from './readTags';
import { normKey } from './identity';
import { tagsToTrack } from './tagsToTrack';

/** The slice of the File System Access API the scanner needs; an in-memory fake implements it in tests. */
export type DirLike = {
  kind: 'directory';
  name: string;
  entries(): AsyncIterable<[string, DirLike | FileLike]>;
};
export type FileLike = { kind: 'file'; name: string; getFile(): Promise<File> };

export type ScanProgress = { phase: 'listing' | 'reading' | 'saving' | 'done'; found: number; done: number; added: number; updated: number; unchanged: number; failed: number; removed: number };

export type ScanSink = {
  /** Existing tracks for this folder, by fileKey (for the incremental decision). */
  existing: ReadonlyMap<string, Pick<Track, 'lastModified' | 'sizeBytes' | 'metadataVersion' | 'scannedAt' | 'trackKey'> & Partial<Pick<Track, 'title' | 'artist' | 'durationMs'>>>;
  saveBatch(tracks: Track[], covers: Cover[]): Promise<void>;
  removeMissing(keep: ReadonlySet<string>): Promise<number>;
  progress(p: ScanProgress): void;
  /** Keys songs had before their folder was removed (fresh key -> the one their likes hang on). */
  keptKeys?: ReadonlyMap<string, string>;
  /** Keys that likes, playlists or measurements hang on: a song read under another name by an older version is known by them. */
  usedKeys?: ReadonlySet<string>;
  /** Files whose song is known already (kept from a session), by fileKey: their key, and their words where a tag is missing. */
  named?: ReadonlyMap<string, { key: string; title?: string; artist?: string }>;
  /** Return true to stop early (user cancelled). */
  cancelled?(): boolean;
};

const same = (a: string, b: string) => normKey(a) === normKey(b);
const replaced = (prev: Partial<Pick<Track, 'title' | 'artist' | 'durationMs'>>, now: { title: string; artist: string }, ms: number) =>
  ms > 0 && !!prev.durationMs && Math.abs(prev.durationMs - ms) >= 3000 && (!same(prev.title ?? '', now.title) || !same(prev.artist ?? '', now.artist));

type Found = { fileKey: string; handle: FileLike; siblings: string[]; dir: DirLike };

/** Hidden/system entries never scanned. */
const SKIP = /^(\.|\$recycle\.bin$|system volume information$|@eadir$|node_modules$)/i;

async function list(root: DirLike, onFound: (n: number) => void): Promise<{ files: Found[]; unreadable: string[] }> {
  const files: Found[] = [];
  /** Paths that could not be listed ('' = the folder itself). */
  const unreadable: string[] = [];
  const walk = async (dir: DirLike, prefix: string) => {
    const entries: [string, DirLike | FileLike][] = [];
    try {
      for await (const e of dir.entries()) entries.push(e);
    } catch {
      unreadable.push(prefix);
      return;
    }
    const names = entries.map(([n]) => n);
    for (const [name, handle] of entries) {
      if (SKIP.test(name)) continue;
      if (handle.kind === 'directory') await walk(handle, `${prefix}${name}/`);
      else if (isAudioFile(name)) {
        files.push({ fileKey: `${prefix}${name}`, handle, siblings: names, dir });
        if (files.length % 50 === 0) onFound(files.length);
      }
    }
  };
  await walk(root, '');
  return { files, unreadable };
}

async function fileIn(dir: DirLike, name: string): Promise<File | null> {
  for await (const [n, h] of dir.entries()) if (n === name && h.kind === 'file') return h.getFile();
  return null;
}

/**
 * Scan a linked folder: list audio files, re-read only new or changed ones (size, lastModified, or an
 * older METADATA_VERSION), store covers by content hash, then drop tracks whose files are gone.
 * Batches of BATCH tracks are saved as they finish, so a cancelled or crashed scan keeps its progress.
 */
export async function scanFolder(root: DirLike, folderId: string, sink: ScanSink, now = Date.now): Promise<ScanProgress & { unreadable: number }> {
  const BATCH = 25;
  const p: ScanProgress = { phase: 'listing', found: 0, done: 0, added: 0, updated: 0, unchanged: 0, failed: 0, removed: 0 };
  const { files, unreadable } = await list(root, (n) => sink.progress({ ...p, found: n }));
  p.found = files.length;
  p.phase = 'reading';
  sink.progress({ ...p });

  let tracks: Track[] = [];
  let covers: Cover[] = [];
  const coverCache = new Map<string, string | null>(); // sidecar path -> cover id
  const flush = async () => {
    if (!tracks.length && !covers.length) return;
    await sink.saveBatch(tracks, covers);
    tracks = [];
    covers = [];
  };

  for (const f of files) {
    if (sink.cancelled?.()) break;
    try {
      const file = await f.handle.getFile();
      const prev = sink.existing.get(f.fileKey);
      if (prev && prev.sizeBytes === file.size && prev.lastModified === file.lastModified && prev.metadataVersion === METADATA_VERSION) {
        p.unchanged++;
      } else {
        const read: ReadResult | null = file.size <= MAX_TAG_READ_BYTES ? await readTags(file) : null;
        const name = f.fileKey.slice(f.fileKey.lastIndexOf('/') + 1);
        const tags = read?.tags ?? { title: null, artist: null, artists: [], album: null, albumArtist: null, trackNo: null, discNo: null, year: null, date: null, genres: [], lyrics: null, comment: null, purl: null, durationMs: 0 };
        const fields = tagsToTrack(tags, name);
        const before6 = sink.usedKeys?.size ? tagsToTrack(tags, name, { before6: true }).trackKey : fields.trackKey;

        // (a song kept from a session goes on with the names it had there)
        const known = sink.named?.get(f.fileKey) ?? (prev && folderId === KEPT_ID ? { key: prev.trackKey, title: prev.title, artist: prev.artist } : undefined);
        // (a file without tags would be read from its file name, which says title and artist the other way round)
        if (known?.title && !read?.tags.title) Object.assign(fields, { title: known.title, artist: known.artist || fields.artist, featuring: [] });
        else if (known?.artist && !read?.tags.artist) fields.artist = known.artist;

        let coverId: string | null = null;
        let coverSource: Track['coverSource'] = null;
        if (read?.picture) {
          const bytes = read.picture.bytes.slice().buffer as ArrayBuffer;
          coverId = await sha256Hex(bytes);
          coverSource = 'embedded';
          covers.push({ id: coverId, mime: read.picture.mime, bytes: new Blob([bytes], { type: read.picture.mime }), width: null, height: null });
        } else {
          const pick = pickCover(name, f.siblings);
          if (pick) {
            const cacheKey = `${f.fileKey.slice(0, f.fileKey.lastIndexOf('/') + 1)}${pick.name}`;
            if (!coverCache.has(cacheKey)) {
              const img = await fileIn(f.dir, pick.name);
              if (img) {
                const bytes = await img.arrayBuffer();
                const id = await sha256Hex(bytes);
                covers.push({ id, mime: img.type || 'image/jpeg', bytes: new Blob([bytes], { type: img.type || 'image/jpeg' }), width: null, height: null });
                coverCache.set(cacheKey, id);
              } else coverCache.set(cacheKey, null);
            }
            coverId = coverCache.get(cacheKey) ?? null;
            coverSource = coverId ? pick.source : null;
          }
        }

        tracks.push({
          ...fields,
          // A re-read of a file we already know keeps its identity: likes, playlists and stats are keyed on trackKey,
          // and a better artist split (METADATA_VERSION 5: "Lussö x Kaye" -> Lussö + [Kaye]) must not orphan them.
          // (Another song saved over the same file name is not that song: another title or artist AND another length.)
          trackKey: prev && !replaced(prev, fields, read?.tags.durationMs ?? 0) ? prev.trackKey : (known?.key ?? sink.keptKeys?.get(fields.trackKey) ?? sink.keptKeys?.get(before6) ?? (sink.usedKeys?.has(before6) ? before6 : fields.trackKey)),
          fileKey: f.fileKey,
          folderId,
          durationMs: read?.tags.durationMs ?? 0,
          codec: read?.codec ?? null,
          bitrate: read?.bitrate ?? null,
          sampleRate: read?.sampleRate ?? null,
          coverId,
          coverSource,
          raw: { title: read?.tags.title ?? null, artist: read?.tags.artist ?? null, genre: read?.tags.genres[0] ?? null },
          sizeBytes: file.size,
          lastModified: file.lastModified,
          scannedAt: now(),
          metadataVersion: METADATA_VERSION,
          unplayable: false,
        });
        if (prev) p.updated++;
        else p.added++;
      }
    } catch {
      p.failed++;
    }
    p.done++;
    if (tracks.length >= BATCH) {
      p.phase = 'saving';
      await flush();
      p.phase = 'reading';
    }
    if (p.done % 10 === 0 || p.done === files.length) sink.progress({ ...p });
  }
  await flush();
  // Safety: a listing that finds NO audio files while the library holds songs from this folder means the folder was
  // unreachable (permission lost, drive unplugged, a lost "this visit" folder), not that every song was deleted. Keep them.
  const emptyListing = files.length === 0 && sink.existing.size > 0;
  if (!sink.cancelled?.() && !emptyListing) {
    // What could not be listed is not gone: its songs stay.
    const keep = new Set(files.map((f) => f.fileKey));
    if (unreadable.length) for (const key of sink.existing.keys()) if (unreadable.some((dir) => key.startsWith(dir))) keep.add(key);
    p.removed = await sink.removeMissing(keep);
  }
  p.phase = 'done';
  sink.progress({ ...p });
  return { ...p, unreadable: unreadable.length };
}
