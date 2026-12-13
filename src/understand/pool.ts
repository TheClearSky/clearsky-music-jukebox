import type { Track } from '@/library/model';
import { trackId } from '@/library/search';
import { libraryStore } from '@/library/store';
import { prefs } from '@/prefs/prefs';
import { featureStats, type Item, type Stats } from './similar';
import { understandIndex, type IndexSnapshot } from './soundIndex';

/**
 * The library as ranking items: one per song (trackKey) that is playable, with whatever M5 knows about it. Cached
 * per library + index version (rebuilding 860 items is cheap, but the stats pass is not free on a phone).
 */
export type Pool = { items: Item[]; byKey: Map<string, Item>; tracks: Map<string, Track>; stats: Stats; withVec: number; withProfile: number };

let cache: { tracks: readonly Track[]; v: number; vecs: boolean; profiles: boolean; pool: Pool } | null = null;

/** `use`: which measurements the switches allow (a switch that is off is not used, even when its data is stored). */
export function buildPool(tracks: readonly Track[], snap: IndexSnapshot, use = { vecs: true, profiles: true }): Pool {
  const items: Item[] = [];
  const byKey = new Map<string, Item>();
  const byTrack = new Map<string, Track>();
  let withVec = 0, withProfile = 0;
  for (const t of tracks) {
    if (t.unplayable || byKey.has(t.trackKey)) continue;
    const it: Item = {
      key: t.trackKey, artist: t.artist, title: t.title,
      profile: use.profiles ? (snap.profiles.get(t.trackKey) ?? null) : null,
      vec: use.vecs ? (snap.vecs.get(t.trackKey) ?? null) : null,
    };
    if (it.vec) withVec++;
    if (it.profile) withProfile++;
    items.push(it);
    byKey.set(it.key, it);
    byTrack.set(it.key, t);
  }
  const stats = featureStats(items.flatMap((i) => (i.profile ? [i.profile] : [])));
  return { items, byKey, tracks: byTrack, stats, withVec, withProfile };
}

/** The current pool (loads the index on first use). */
export async function currentPool(): Promise<Pool> {
  const snap = await understandIndex().load();
  const tracks = libraryStore.get().tracks;
  const s = understandIndex().snapshot();
  const p = prefs.get();
  const use = { vecs: p.clapAudio, profiles: p.signalMaths };
  if (cache && cache.tracks === tracks && cache.v === s.v && cache.vecs === use.vecs && cache.profiles === use.profiles) return cache.pool;
  const pool = buildPool(tracks, s.loaded ? s : snap, use);
  cache = { tracks, v: s.v, ...use, pool };
  return pool;
}

/** A trackKey or a queue trackId ("<folderId>\0<fileKey>") to the library song. */
export function resolveTrack(ref: string): Track | null {
  const tracks = libraryStore.get().tracks;
  return tracks.find((t) => t.trackKey === ref && !t.unplayable) ?? tracks.find((t) => trackId(t) === ref) ?? null;
}
