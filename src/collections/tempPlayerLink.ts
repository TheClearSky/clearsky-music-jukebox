import { useMemo } from 'react';
import type { Track } from '@/library/model';
import { trackId } from '@/library/search';
import { libraryStore } from '@/library/store';
import { player, playerStore, useOwnQueue } from '@/player/player';
import { useCollections } from './collections';
import { useFolderPlaylists } from './folderPlaylists';
import { useFilterPresets } from './filterPresets';
import type { ListRef } from './playlistsView';
import { playingTemp, tempPlaylists, useTempPlaylists, type TempPlaylists } from './tempPlaylists';
import { remoteName, useRemote } from '@/together/remote';

/**
 * Ties temporary playlists to the player: every queue change is checked (`reconcile`): the List changed or finished =
 * the current temporary playlist ends; a radio's new songs join it. Call once at boot (after `tempPlaylists().load()`
 * has started; checks wait until it has loaded). Returns an unsubscribe.
 */
let linked: (() => void) | null = null;
export function linkTempPlaylists(store: TempPlaylists = tempPlaylists()): () => void {
  if (linked) return linked;
  let lastTracks: readonly Track[] | null = null;
  let byId = new Map<string, string>();
  let lastSource: readonly string[] | null = null;
  let lastKeys: string[] = [];
  const keysOf = (ids: readonly string[]) => {
    const tracks = libraryStore.get().tracks;
    if (tracks !== lastTracks) (lastTracks = tracks, byId = new Map(tracks.map((t) => [trackId(t), t.trackKey])), (lastSource = null));
    if (ids !== lastSource) (lastSource = ids, (lastKeys = ids.map((id) => byId.get(id)).filter((k): k is string => !!k)));
    return lastKeys;
  };
  let lastQ: unknown = null;
  const run = () => {
    const q = player.ownQueue(); // (a session song in front of it does not end the playlist)
    const s = store.get();
    if (!s.ready) return;
    // The player emits ~4x a second for the position: only a queue change (or a playlist still waiting to start,
    // which may time out) needs a look.
    if (q === lastQ && !(s.current && !s.current.bound)) return;
    lastQ = q;
    store.reconcile({ active: q.current !== null, label: q.label, origin: q.origin, ended: q.ended, keys: () => keysOf(q.source) });
  };
  const offPlayer = playerStore.subscribe(run);
  // Loading may finish after the queue was restored, and a new playlist must be checked against the queue as it is.
  const offStore = store.subscribe(run);
  run();
  linked = () => (offPlayer(), offStore(), (linked = null));
  return linked;
}

/** The playlist the player is playing, temporary or saved (by queue label), for the Queue card's "Playing from". */
export type PlayingPlaylist = { ref: ListRef; name: string; temporary: boolean };
export function usePlayingPlaylist(): PlayingPlaylist | null {
  const q = useOwnQueue();
  const temps = useTempPlaylists();
  const { playlists } = useCollections();
  const folders = useFolderPlaylists();
  const presets = useFilterPresets();
  // M12 WP4 (D1): a Listen together guest hearing the session plays from the host's remote playlist.
  const rm = useRemote();
  const remoteOn = rm.active && rm.heard && !rm.demo;
  const remoteHost = rm.host;
  return useMemo(() => {
    if (remoteOn) return { ref: { kind: 'remote', id: 'host' }, name: remoteName(remoteHost), temporary: true };
    const active = q.current !== null;
    const t = playingTemp(temps, { active, label: q.label, origin: q.origin });
    if (t) return t.savedAs ? { ref: { kind: 'saved', id: t.savedAs.id }, name: t.savedAs.name, temporary: false } : { ref: { kind: 'temp', id: t.id }, name: t.name, temporary: true };
    if (!active || q.origin !== 'playlist') return null;
    const p = playlists.find((x) => x.name === q.label);
    if (p) return { ref: { kind: 'saved', id: p.id }, name: p.name, temporary: false };
    // M11 WP5: a folder playlist plays under the folder's name.
    const f = folders.find((x) => x.name === q.label);
    if (f) return { ref: { kind: 'folder', id: f.id }, name: f.name, temporary: false };
    // M11b: a smart playlist (saved filters shown in Playlists) plays under its name.
    const sp = presets.presets.find((x) => x.show && x.name === q.label);
    return sp ? { ref: { kind: 'smart', id: sp.id }, name: sp.name, temporary: false } : null;
  }, [q, temps, playlists, folders, presets, remoteOn, remoteHost]);
}
