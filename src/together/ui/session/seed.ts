import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Track } from '@/library/model';
import { trackId } from '@/library/search';
import { libraryStore, useLibrary } from '@/library/store';
import { player, useOwnQueue } from '@/player/player';
import type { QueueState } from '@/player/queue';
import { runShare } from '../../library/shareFlow';
import { togetherLog } from '../../debugLog';
import { useSessionLib } from '../../sessionLib';

/**
 * 2026-12-20: "host should also create a temp playlist and should operate it just like one ... It will just show most
 * songs are by you". The playlist the host is playing goes into the remote mix by itself, from the playing song on, one
 * song at a time (each is read and hashed once), after the host agreed to adding songs once (ShareDialog's consent, whose
 * words say so). Before that the empty mix offers the same as one key.
 */
export const SEED_MAX = 100;
let seed: { done: number; total: number } | null = null;
const listeners = new Set<() => void>();
const put = (s: typeof seed) => ((seed = s), listeners.forEach((l) => l()));
export const putSeed = put;
export const useMixSeed = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => seed);

/** The songs of the list this device plays, from the playing one on (then round to its start), each once. */
export function playlistOf(q: Pick<QueueState, 'current' | 'source'>, byId: ReadonlyMap<string, Track>, max = SEED_MAX): Track[] {
  const at = Math.max(0, q.current ? q.source.indexOf(q.current) : 0);
  const ids = [...(q.current ? [q.current] : []), ...q.source.slice(at), ...q.source.slice(0, at)];
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const id of ids) {
    const t = byId.get(id);
    if (!t || t.unplayable || seen.has(t.trackKey)) continue;
    seen.add(t.trackKey);
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
}
const byIdNow = () => new Map(libraryStore.get().tracks.map((t) => [trackId(t), t]));
export function useOwnPlaylist(): Track[] {
  const q = useOwnQueue();
  const { tracks } = useLibrary();
  return useMemo(() => playlistOf(q, new Map(tracks.map((t) => [trackId(t), t]))), [q, tracks]);
}

/** Mounted with the session's pieces: fills the host's mix once per session. */
export function MixSeed() {
  const lib = useSessionLib();
  useEffect(() => {
    if (!lib?.isHost) return;
    let off = false;
    let busy = false;
    const go = async () => {
      if (busy || off || lib.line()) return; // (something plays for everyone already: that is the mix)
      const songs = playlistOf(player.ownQueue(), byIdNow());
      if (songs.length < 2) return;
      const m = await import('./ShareDialog');
      if (busy || off || !m.canAddQuietly(songs)) return;
      busy = true;
      stop();
      const there = lib.shared();
      const left = songs.filter((t) => !there.has(t.trackKey));
      if (!left.length || lib.list().total > 0) return; // (a reload: the mix is back already)
      put({ done: 0, total: left.length });
      const r = await runShare(lib, left, { group: 1, onChange: (x) => !off && put({ done: x.done, total: x.total }), cancelled: () => off || !lib.alive() });
      togetherLog.add('app', 'library: the playlist went into the mix', { took: r.took, refused: r.refused.length });
      put(null);
    };
    const t = setInterval(() => void go(), 1500);
    const stop = () => clearInterval(t);
    return () => ((off = true), stop(), put(null));
  }, [lib]);
  return null;
}

export const mb = (n: number) => (n < 1e5 ? '0 MB' : n < 1e7 ? `${(n / 1e6).toFixed(1)} MB` : n < 1e9 ? `${Math.round(n / 1e6)} MB` : `${(n / 1e9).toFixed(2)} GB`);
