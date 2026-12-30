import { trackKeyOf } from './identity';
import type { Track } from './model';
import { libraryStore } from './store';

/**
 * This library's own key of a song that another device (or the session) names by its words.
 *
 * A song keeps the key it had when the player learns to read its name better (scan.ts: likes, playlists and stats hang
 * on it), so its key can differ from the one its title and artist make today, which is what a session row carries. Every
 * look-up from a session into this library goes through here. A key this library has stays as it is (so asking twice is
 * the same as once), and so does one it knows nothing about.
 */
let known: { tracks: readonly Track[]; has: Set<string>; byWords: Map<string, string> } | null = null;
export function localKeys(tracks: readonly Track[]): (key: string) => string {
  if (known?.tracks !== tracks) {
    known = { tracks, has: new Set(tracks.map((t) => t.trackKey)), byWords: new Map() };
    for (const t of tracks) {
      const words = trackKeyOf(t.artist, t.title, t.durationMs);
      if (words !== t.trackKey && !known.has.has(words) && !known.byWords.has(words)) known.byWords.set(words, t.trackKey);
    }
  }
  const { has, byWords } = known;
  return (key) => (has.has(key) ? key : (byWords.get(key) ?? key));
}
export const localKey = (key: string): string => localKeys(libraryStore.get().tracks)(key);

/** Session rows with this library's own keys (a row whose key is right already is the same object). */
export function withLocalKeys<R extends { key: string }>(rows: readonly R[]): R[] {
  const own = localKeys(libraryStore.get().tracks);
  return rows.map((r) => {
    const key = own(r.key);
    return key === r.key ? r : { ...r, key };
  });
}
