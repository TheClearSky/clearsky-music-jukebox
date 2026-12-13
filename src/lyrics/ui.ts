import { useSyncExternalStore } from 'react';

/**
 * Whether lyrics are showing (M4). One flag shared by the bar button, the Now Playing button and the lyrics views,
 * so they agree without threading state through the shell. Not saved: lyrics start closed on every visit.
 */
let open = false;
const listeners = new Set<() => void>();
export const lyricsUi = {
  get: () => open,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  set(v: boolean) {
    if (v === open) return;
    open = v;
    listeners.forEach((l) => l());
  },
  toggle: () => lyricsUi.set(!open),
};
export const useLyricsOpen = () => useSyncExternalStore(lyricsUi.subscribe, lyricsUi.get);

/** Ask the shell to open or close Now Playing (ProtoA3 listens; additive, no prop threading). */
export function requestNowPlaying(v: boolean) {
  window.dispatchEvent(new CustomEvent('jukebox:now-playing', { detail: { open: v } }));
}
