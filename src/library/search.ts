import MiniSearch, { type SearchResult } from 'minisearch';
import type { Track } from './model';

/** One search document per track; `id` is "<folderId>\u0000<fileKey>". */
type Doc = { id: string; title: string; artist: string; featuring: string; album: string; genres: string; folder: string };

export const trackId = (t: Pick<Track, 'folderId' | 'fileKey'>) => `${t.folderId}\u0000${t.fileKey}`;

/** Lower-case, accent-free, so "beyonce" finds "Beyoncé" and full-width text matches half-width. */
function normalise(term: string): string {
  return term.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
}

const OPTIONS = {
  fields: ['title', 'artist', 'featuring', 'album', 'genres', 'folder'],
  storeFields: [] as string[],
  processTerm: (term: string) => normalise(term) || null,
  searchOptions: {
    boost: { title: 3, artist: 2.5, album: 1.5, featuring: 1.2 },
    prefix: true,
    fuzzy: (term: string) => (term.length >= 5 ? 0.2 : false),
    combineWith: 'AND' as const,
  },
};

function toDoc(t: Track): Doc {
  const folder = t.fileKey.split('/').slice(0, -1).join(' ');
  return { id: trackId(t), title: t.title, artist: t.artist, featuring: t.featuring.join(' '), album: t.album ?? '', genres: t.genres.join(' '), folder };
}

export function buildIndex(tracks: readonly Track[]): MiniSearch<Doc> {
  const index = new MiniSearch<Doc>(OPTIONS);
  index.addAll(tracks.map(toDoc));
  return index;
}

/**
 * Bring an index in line with a list that changed a little (songs found by a running scan): drop documents of songs
 * no longer in `after`, add or replace those that are new or changed (by object identity against `before`). Mutates
 * and returns `index`; costs about the size of the change, not of the library.
 */
export function patchIndex(index: MiniSearch, before: readonly Track[], after: readonly Track[]): MiniSearch {
  const prev = new Map(before.map((t) => [trackId(t), t]));
  const next = new Set<string>();
  for (const t of after) {
    const id = trackId(t);
    next.add(id);
    if (prev.get(id) === t) continue;
    if (index.has(id)) index.replace(toDoc(t));
    else index.add(toDoc(t));
  }
  for (const id of prev.keys()) if (!next.has(id) && index.has(id)) index.discard(id);
  return index;
}

export function serialiseIndex(index: MiniSearch<Doc>): string {
  return JSON.stringify(index);
}
export function loadIndex(json: string): MiniSearch<Doc> {
  return MiniSearch.loadJSON<Doc>(json, OPTIONS);
}

export function searchTracks(index: MiniSearch<Doc>, query: string, limit = 50): SearchResult[] {
  const q = query.trim();
  return q ? index.search(q).slice(0, limit) : [];
}

/** Facet counts (genre, decade, format) for a set of tracks; cheap enough to recompute per query. */
export function facets(tracks: readonly Track[]): { genres: Map<string, number>; decades: Map<string, number>; formats: Map<string, number> } {
  const genres = new Map<string, number>();
  const decades = new Map<string, number>();
  const formats = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const t of tracks) {
    for (const g of t.genres) bump(genres, g);
    if (t.year) bump(decades, `${Math.floor(t.year / 10) * 10}s`);
    bump(formats, t.fileKey.slice(t.fileKey.lastIndexOf('.') + 1).toLowerCase());
  }
  return { genres, decades, formats };
}
