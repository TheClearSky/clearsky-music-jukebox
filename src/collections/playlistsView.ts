import { useSyncExternalStore } from 'react';

/**
 * M5 Playlists tab: which playlist page is open (a temporary one or a saved one), kept apart from the tab so any
 * screen can open one: the "More like this" results (a play action makes a temporary playlist and opens it), the
 * Queue card's "Playing from ‹name›". A shell listens for `seq` changes and switches to its Playlists tab.
 */
/** `folder` (M11 WP5): a linked folder's generated playlist; `id` is the folder's id. `smart` (M11b): a saved filter
 * preset shown as a live playlist; `id` is the preset's id. `session` (M13 WP-H): the remote mix, the session library's
 * songs (`id` 'songs'), drawn inside the shell like the Songs page (ProtoA3.tsx). (`remote`, the host's own queue as a
 * guest's page, is gone with the stream-only session, 2026-12-22.) */
export type ListRef = { kind: 'temp' | 'saved' | 'folder' | 'smart' | 'session' | /** An old queue (queueHistory.ts). */ 'queue' | /** Made from the sound (autoLists.ts). */ 'auto'; id: string };
export type PlaylistsViewState = { open: ListRef | null; seq: number };

let view: PlaylistsViewState = { open: null, seq: 0 };
/** Mounted playlist page hosts: only a shell with the Playlists tab can open one (older boards keep the plain line). */
let hosts = 0;
const listeners = new Set<() => void>();
/** How a page change is shown: the shell puts its page transition here (kit.tsx `go`). */
let via = (change: () => void) => change();
const emit = () => listeners.forEach((l) => l());

export const playlistsView = {
  get: () => view,
  subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  /** Open a playlist's page (and ask the shell for the Playlists tab: `seq` moves on every call). */
  open(ref: ListRef) {
    via(() => {
      view = { open: ref, seq: view.seq + 1 };
      emit();
    });
  },
  /** After a reload: the page that was open, before anything is mounted (no `seq`: nobody has to switch). */
  restore(ref: ListRef) {
    if (!view.open && view.seq === 0) view = { ...view, open: ref };
  },
  showVia(f: typeof via) {
    via = f;
    return () => void (via = (change) => change());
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
