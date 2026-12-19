import type { Track } from '../model';

export type AlbumGroup = { key: string; album: string; artist: string; tracks: Track[]; coverId: string | null };
export type ArtistGroup = { key: string; artist: string; tracks: Track[]; coverId: string | null; albums: number };
export type FolderGroup = { key: string; path: string; tracks: Track[] };

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Sort by the first letter or digit, so a title starting with a quote or bracket does not jump to the top. */
const sortKey = (s: string) => s.replace(/^[^\p{L}\p{N}]+/u, '');
export function byTitle(a: Track, b: Track): number {
  return collator.compare(sortKey(a.title), sortKey(b.title)) || collator.compare(a.artist, b.artist);
}

/** `[...tracks].sort(byTitle)`, same order, with each title's sort key worked out once instead of at every comparison. */
export function sortByTitle(tracks: readonly Track[]): Track[] {
  const rows = tracks.map((t) => ({ t, k: sortKey(t.title) }));
  rows.sort((a, b) => collator.compare(a.k, b.k) || collator.compare(a.t.artist, b.t.artist));
  return rows.map((r) => r.t);
}

/** Albums need a real album tag or hint; loose singles are not shown as one-track albums. */
export function groupAlbums(tracks: readonly Track[]): AlbumGroup[] {
  const map = new Map<string, AlbumGroup>();
  for (const t of tracks) {
    if (!t.album) continue;
    const artist = t.albumArtist ?? t.artist;
    const key = `${artist.toLowerCase()}\u0000${t.album.toLowerCase()}`;
    let g = map.get(key);
    if (!g) map.set(key, (g = { key, album: t.album, artist, tracks: [], coverId: t.coverId }));
    g.tracks.push(t);
    g.coverId ??= t.coverId;
  }
  for (const g of map.values()) g.tracks.sort((a, b) => (a.discNo ?? 0) - (b.discNo ?? 0) || (a.trackNo ?? 0) - (b.trackNo ?? 0) || byTitle(a, b));
  return [...map.values()].sort((a, b) => collator.compare(a.album, b.album));
}

/** Main artists and featured artists both get a page; a featured appearance counts towards it. */
export function groupArtists(tracks: readonly Track[]): ArtistGroup[] {
  const map = new Map<string, ArtistGroup>();
  const add = (name: string, t: Track) => {
    const key = name.toLowerCase();
    let g = map.get(key);
    if (!g) map.set(key, (g = { key, artist: name, tracks: [], coverId: t.coverId, albums: 0 }));
    g.tracks.push(t);
    g.coverId ??= t.coverId;
  };
  for (const t of tracks) {
    add(t.artist, t);
    for (const f of t.featuring) add(f, t);
  }
  for (const g of map.values()) g.albums = new Set(g.tracks.map((t) => t.album).filter(Boolean)).size;
  return [...map.values()].sort((a, b) => b.tracks.length - a.tracks.length || collator.compare(a.artist, b.artist));
}

export function groupFolders(tracks: readonly Track[], folderNames: ReadonlyMap<string, string>): FolderGroup[] {
  const map = new Map<string, FolderGroup>();
  for (const t of tracks) {
    const dir = t.fileKey.includes('/') ? t.fileKey.slice(0, t.fileKey.lastIndexOf('/')) : '';
    const path = [folderNames.get(t.folderId) ?? 'Folder', dir].filter(Boolean).join(' / ');
    const key = `${t.folderId}\u0000${dir}`;
    let g = map.get(key);
    if (!g) map.set(key, (g = { key, path, tracks: [] }));
    g.tracks.push(t);
  }
  return [...map.values()].sort((a, b) => collator.compare(a.path, b.path));
}
