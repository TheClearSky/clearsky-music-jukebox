import { useSyncExternalStore } from 'react';
import type { Track } from '@/library/model';
import { playlistsView } from '@/collections/playlistsView';
import type { SessionLibrary } from './library/attach';

/**
 * M13 WP-H: the open session library, for the screens. A tiny store in the main chunk (types only: the library itself
 * and its screens are lazy and load only with the session-library flag on, in a session). With the flag off nothing is
 * ever set here, and every place that reads it stays exactly as it was.
 *
 *   lib     the live library (session.ts sets it once it is attached, and clears it when the session ends)
 *   menu    the session's lines for a song's "..." menu (library songs: Share to session; session songs: their own menu)
 *   query   the session page's search words (the field sits in the shell's title card, the list in the lazy page)
 */
export type MenuLine = { label: string; run: (from: HTMLElement) => void };
export type SessionUi = {
  /** `only`: these lines ARE the menu (a session song); else they join the normal one. */
  menu(t: Track): { only: boolean; lines: MenuLine[] };
  /** This device's songs into the remote mix; `then`: also next / at the end of the remote queue. */
  add(songs: readonly Track[], then: null | 'next' | 'end', from: HTMLElement | null): void;
};
let lib: SessionLibrary | null = null;
let ui: SessionUi | null = null;
let query = '';
let n = 0;
let off: (() => void) | null = null;
const listeners = new Set<() => void>();
const bump = () => {
  if (lib && !lib.alive()) return sessionLib.set(null); // it ended by itself (removed, the host stopped)
  n++;
  for (const l of [...listeners]) l();
};

export const sessionLib = {
  get: () => lib,
  ui: () => ui,
  query: () => query,
  subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  set(l: SessionLibrary | null, u: SessionUi | null = null) {
    if (l === lib) return;
    off?.();
    off = l ? l.subscribe(bump) : null;
    lib = l;
    ui = u;
    query = '';
    if (!l && playlistsView.get().open?.kind === 'session') playlistsView.close();
    bump();
  },
  setQuery(q: string) {
    if (q === query) return;
    query = q;
    bump();
  },
};
/** Re-renders when the library, its list or its rules change. Null: no session library is open. */
export function useSessionLib(): SessionLibrary | null {
  useSyncExternalStore(sessionLib.subscribe, () => n);
  return lib;
}
/** Only "is it open" (no re-render per list change). */
export const useSessionLibOpen = () => useSyncExternalStore(sessionLib.subscribe, () => lib !== null);
export const useSessionQuery = () => useSyncExternalStore(sessionLib.subscribe, () => query);
/** The "add to remote" keys on this device's own songs. Null: no session library is open (no keys anywhere). */
export function useRemoteKeys() {
  const on = useSyncExternalStore(sessionLib.subscribe, () => (lib && ui ? sharedOf(lib) : null));
  return on && ui ? { inMix: (t: Track) => on.has(t.trackKey), add: ui.add } : null;
}
/** (The same object until it changes, so rows re-render only then.) */
let sharedWas: { l: SessionLibrary; sig: string; m: ReadonlyMap<string, string> } | null = null;
function sharedOf(l: SessionLibrary) {
  const m = l.shared();
  const sig = `${m.size}:${[...m.values()].at(-1) ?? ''}`;
  if (sharedWas?.l === l && sharedWas.sig === sig) return sharedWas.m;
  return (sharedWas = { l, sig, m }).m;
}
/** Songs in the session and who it is with, for the shell's title card and the Playlists tab. */
export function sessionCounts(l: SessionLibrary): { songs: number; people: number; host: string; isHost: boolean } {
  const ps = l.people();
  return { songs: l.list().total, people: ps.length, host: ps.find((p) => p.host)?.name ?? '', isHost: l.isHost };
}
