import type { InfoMap } from './missing';
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { SongAnalysis } from '@/analysis/model';
import type { SongLabels } from '@/analysis/score';
import type { DailyRollup, PlayRow } from '@/player/playLog';
import type { LyricsRecord } from '@/lyrics/cache';
import type { SoundProfile } from '@/understand/profile';
import type { StoredEmbedding } from '@/understand/embedding';
import type { Cover, LinkedFolder, Track } from './model';

/**
 * The library database. Storage keys use the app name so a future rename can migrate them
 * (the Nodestra lesson: renaming orphaned users' data).
 */
export const DB_NAME = 'clearsky-music-jukebox-library';
/** 1: library (tracks, covers, folders, meta). 2: listening log (plays, daily). 3: likes, playlists, events.
 * 4: song analysis (M9 sections / beats / drops) and hand section labels. 5: lyrics cache (M4).
 * 6: sound profiles (M5 signal maths) and CLAP embeddings (M5). */
export const DB_VERSION = 6;

/** `inSession`: liked while it played from another device in Listen together (M13 WP-D, Q6 A: it still lands in this
 *  listener's own likes by trackKey, so on this device's own copy when it has one). */
export type Like = { trackKey: string; at: number; inSession?: true };
export type Playlist = { id: string; name: string; createdAt: number; updatedAt: number; items: string[] /* trackKeys */; /** What is known of its songs, for the ones that are not here (missing.ts). */ info?: InfoMap };
/** UI actions for stats (product.md 4.3 `events`): like/unlike, playlist create/add/remove/rename/delete. */
export type AppEvent = { t: number; type: string; a?: string; b?: string };

export type StoredFolder = LinkedFolder & { handle: FileSystemDirectoryHandle | null };

interface LibraryDB extends DBSchema {
  tracks: {
    key: [string, string]; // [folderId, fileKey]
    value: Track;
    indexes: { byTrackKey: string; byFolder: string; byArtist: string };
  };
  covers: { key: string; value: Cover };
  folders: { key: string; value: StoredFolder };
  /** Small singletons: the serialised search index, scan checkpoints, the play checkpoint, resume state. */
  meta: { key: string; value: unknown };
  /** Append-only listening log (source of truth for stats and Wrapped). */
  plays: { key: number; value: PlayRow; indexes: { byT0: number } };
  /** Per local day rollups, derived from plays (rebuildable). */
  daily: { key: string; value: DailyRollup };
  /** Collections hang off trackKey (not file paths), so they survive moves, renames and rescans. */
  likes: { key: string; value: Like };
  playlists: { key: string; value: Playlist };
  events: { key: number; value: AppEvent; indexes: { byT: number } };
  /** M9: one analysis per song (beats, sections, drops), keyed by trackKey; re-run when ANALYSIS_VERSION changes. */
  analysis: { key: string; value: SongAnalysis };
  /** M9: hand-made section labels (#/label), keyed by trackKey. */
  labels: { key: string; value: SongLabels };
  /** M4: lyrics per song and source ("lrclib|<trackKey>"), including "not found" answers. Rebuildable (a cache). */
  lyrics: { key: string; value: LyricsRecord };
  /** M5: one sound profile per song (tempo, loudness, brightness, timbre, key), keyed by trackKey. Rebuildable. */
  profiles: { key: string; value: SoundProfile };
  /** M5: one CLAP audio embedding per song (512 numbers), keyed by trackKey; `model` says which model made it. Rebuildable. */
  embeddings: { key: string; value: StoredEmbedding };
}

export type LibraryDb = IDBPDatabase<LibraryDB>;

export function openLibraryDb(name = DB_NAME): Promise<LibraryDb> {
  return openDB<LibraryDB>(name, DB_VERSION, {
    upgrade(db, oldVersion) {
      // Each step runs only for databases older than it, so existing libraries are kept.
      if (oldVersion < 1) {
        const tracks = db.createObjectStore('tracks', { keyPath: ['folderId', 'fileKey'] });
        tracks.createIndex('byTrackKey', 'trackKey');
        tracks.createIndex('byFolder', 'folderId');
        tracks.createIndex('byArtist', 'artist');
        db.createObjectStore('covers', { keyPath: 'id' });
        db.createObjectStore('folders', { keyPath: 'id' });
        db.createObjectStore('meta');
      }
      if (oldVersion < 2) {
        const plays = db.createObjectStore('plays', { autoIncrement: true });
        plays.createIndex('byT0', 't0');
        db.createObjectStore('daily', { keyPath: 'day' });
      }
      if (oldVersion < 3) {
        db.createObjectStore('likes', { keyPath: 'trackKey' });
        db.createObjectStore('playlists', { keyPath: 'id' });
        db.createObjectStore('events', { autoIncrement: true }).createIndex('byT', 't');
      }
      if (oldVersion < 4) {
        db.createObjectStore('analysis', { keyPath: 'trackKey' });
        db.createObjectStore('labels', { keyPath: 'trackKey' });
      }
      // Guarded by name too, so this step stays safe if another milestone's store lands in the same version.
      if (oldVersion < 5 && !db.objectStoreNames.contains('lyrics')) {
        db.createObjectStore('lyrics', { keyPath: 'id' });
      }
      if (oldVersion < 6) {
        if (!db.objectStoreNames.contains('profiles')) db.createObjectStore('profiles', { keyPath: 'trackKey' });
        if (!db.objectStoreNames.contains('embeddings')) db.createObjectStore('embeddings', { keyPath: 'trackKey' });
      }
    },
    // A newer version of the app (another tab, or this one after an update) wants to upgrade the database. An open
    // older connection blocks it forever, and that tab showed "0 songs" (2026-12-12). The old tab steps aside:
    // close, and reload so it runs the new code too. Workers just close.
    blocking(_current, _blocked, event) {
      (event.target as IDBDatabase).close();
      if (typeof window !== 'undefined') window.location.reload();
    },
    // This tab is the one waiting: say why instead of showing an empty library.
    blocked() {
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('jukebox:db-blocked'));
    },
  });
}

/** Append a play and update its day's rollup in ONE transaction (the rollup can never drift from the log). */
export async function logPlay(db: LibraryDb, row: PlayRow, addToRollup: (prev: DailyRollup | undefined, row: PlayRow) => DailyRollup, day: string): Promise<void> {
  const tx = db.transaction(['plays', 'daily'], 'readwrite');
  await tx.objectStore('plays').add(row);
  const daily = tx.objectStore('daily');
  await daily.put(addToRollup(await daily.get(day), row));
  await tx.done;
}

export async function tracksInFolder(db: LibraryDb, folderId: string): Promise<Track[]> {
  return db.getAllFromIndex('tracks', 'byFolder', folderId);
}

/** Write a batch of tracks (and any new covers) in one transaction. */
export async function putBatch(db: LibraryDb, tracks: Track[], covers: Cover[]): Promise<void> {
  const tx = db.transaction(['tracks', 'covers'], 'readwrite');
  const coverStore = tx.objectStore('covers');
  for (const cover of covers) {
    if (!(await coverStore.getKey(cover.id))) await coverStore.put(cover);
  }
  const trackStore = tx.objectStore('tracks');
  for (const t of tracks) await trackStore.put(t);
  await tx.done;
}

/** Remove tracks whose files are gone, and covers no track uses any more. Returns counts. */
export async function removeMissing(db: LibraryDb, folderId: string, keep: ReadonlySet<string>): Promise<{ tracks: number; covers: number }> {
  const tx = db.transaction(['tracks', 'covers'], 'readwrite');
  const trackStore = tx.objectStore('tracks');
  let removedTracks = 0;
  for (const t of await trackStore.index('byFolder').getAll(folderId)) {
    if (!keep.has(t.fileKey)) {
      await trackStore.delete([folderId, t.fileKey]);
      removedTracks++;
    }
  }
  const used = new Set((await trackStore.getAll()).map((t) => t.coverId).filter(Boolean));
  const coverStore = tx.objectStore('covers');
  let removedCovers = 0;
  for (const id of await coverStore.getAllKeys()) {
    if (!used.has(id)) {
      await coverStore.delete(id);
      removedCovers++;
    }
  }
  await tx.done;
  return { tracks: removedTracks, covers: removedCovers };
}
