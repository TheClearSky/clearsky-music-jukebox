import { useSyncExternalStore } from 'react';

/**
 * M5 Playlists tab: which playlist page is open (a temporary one or a saved one), kept apart from the tab so any
 * screen can open one: the "More like this" results (a play action makes a temporary playlist and opens it), the
 * Queue card's "Playing from ‹name›". A shell listens for `seq` changes and switches to its Playlists tab.
 */
export type ListRef = { kind: 'temp' | 'saved'; id: string };
export type PlaylistsViewState = { open: ListRef | null; seq: number };

let view: PlaylistsViewState = { open: null, seq: 0 };
/** Mounted playlist page hosts: only a shell with the Playlists tab can open one (older boards keep the plain line). */
let hosts = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const playlistsView = {
  get: () => view,
  subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  /** Open a playlist's page (and ask the shell for the Playlists tab: `seq` moves on every call). */
  open(ref: ListRef) {
    view = { open: ref, seq: view.seq + 1 };
    emit();
  },
  /** A PlaylistPageHost mounts (returns its unmount). */
  host: () => (hosts++, () => void hosts--),
  canOpen: () => hosts > 0,
  /** Back to the list of playlists. */
  close() {
    if (!view.open) return;
    view = { ...view, open: null };
    emit();
  },
};

export const usePlaylistsView = () => useSyncExternalStore(playlistsView.subscribe, playlistsView.get);
