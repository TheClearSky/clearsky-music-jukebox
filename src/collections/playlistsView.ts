import { useSyncExternalStore } from 'react';

/**
 * M5 Playlists tab: which playlist page is open (a temporary one or a saved one), kept apart from the tab so any
 * screen can open one: the "More like this" results (a play action makes a temporary playlist and opens it), the
 * Queue card's "Playing from ‹name›". A shell listens for `seq` changes and switches to its Playlists tab.
 */
/** `folder` (M11 WP5): a linked folder's generated playlist; `id` is the folder's id. `smart` (M11b): a saved filter
 * preset shown as a live playlist; `id` is the preset's id. `remote` (M12 WP4): a Listen together guest's remote
 * temporary playlist (the host's queue; `id` 'host'), drawn by src/together/ui/RemotePage.tsx. `session` (M13 WP-H): the
 * session library's songs (`id` 'songs'), drawn inside the shell like the Songs page (ProtoA3.tsx). */
export type ListRef = { kind: 'temp' | 'saved' | 'folder' | 'smart' | 'remote' | 'session'; id: string };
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
  /** After a reload: the page that was open, before anything is mounted (no `seq`: nobody has to switch). */
  restore(ref: ListRef) {
    if (!view.open && view.seq === 0) view = { ...view, open: ref };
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
