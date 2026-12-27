import type { Track } from './model';

/**
 * Songs a playlist or an old queue knows but this device does not have (now): they stay in their place, shown as
 * unavailable. What is known of them is written down with the list (`SongInfo`); a list from before that has only the
 * song's key, which holds the words in plain letters (identity.ts).
 */
export type SongInfo = { t: string; a: string; ms: number };
export type InfoMap = Record<string, SongInfo>;

/** The folder of songs that are not here (no real folder has this id). */
export const MISSING_FOLDER = '\u0001missing';
export const isMissing = (t: Pick<Track, 'folderId'>) => t.folderId === MISSING_FOLDER;
export const infoOf = (t: Pick<Track, 'title' | 'artist' | 'durationMs'>): SongInfo => ({ t: t.title, a: t.artist, ms: t.durationMs });

const words = (s: string) => s.replace(/(^|\s)(\p{L})/gu, (_, gap: string, c: string) => gap + c.toUpperCase());
export function infoFromKey(key: string): SongInfo {
  const [artist = '', title = '', bucket = ''] = key.split('|');
  return { t: words(title) || 'Unknown song', a: words(artist) || 'Unknown artist', ms: (Number(bucket) || 0) * 4000 };
}

/** A row for a song that is not here. */
export function missingTrack(key: string, info: SongInfo = infoFromKey(key)): Track {
  return {
    fileKey: key, folderId: MISSING_FOLDER, trackKey: key, title: info.t, artist: info.a, featuring: [], album: null, albumArtist: null, trackNo: null, discNo: null, year: null,
    uploadDate: null, genres: [], durationMs: info.ms, codec: null, bitrate: null, sampleRate: null, coverId: null, coverSource: null, plainLyrics: null, sourceUrl: null,
    raw: { title: null, artist: null, genre: null }, sizeBytes: 0, lastModified: 0, scannedAt: 0, metadataVersion: 0, unplayable: true,
  };
}

/** A list's songs in their order, each once: the ones that are here, and a stand-in for each that is not. */
export function withMissing(keys: readonly string[], here: ReadonlyMap<string, Track>, info: InfoMap = {}): { all: Track[]; missing: Track[] } {
  const all = [...new Set(keys)].map((k) => here.get(k) ?? missingTrack(k, info[k]));
  return { all, missing: all.filter(isMissing) };
}
