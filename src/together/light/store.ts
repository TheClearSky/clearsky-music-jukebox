import { useSyncExternalStore } from 'react';
import { QUALITIES, type Level, type Quality } from './level';

/** "Sound quality in sessions" (this device's own choice, kept), and what the song that plays now plays in. */
export const QUALITY_KEY = 'clearsky-music-jukebox-session-quality';
type State = { quality: Quality; playing: Level };
const read = (): Quality => {
  try {
    const v = localStorage.getItem(QUALITY_KEY) as Quality | null;
    return v && QUALITIES.includes(v) ? v : 'auto';
  } catch {
    return 'auto';
  }
};
let state: State | null = null;
const listeners = new Set<() => void>();
const get = () => (state ??= { quality: read(), playing: 0 });
const set = (s: Partial<State>) => {
  state = { ...get(), ...s };
  for (const l of [...listeners]) l();
};
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
export const lightStore = {
  get,
  subscribe,
  choose(quality: Quality) {
    try {
      localStorage.setItem(QUALITY_KEY, quality);
    } catch {
      // private mode: this page only
    }
    set({ quality });
  },
  playing: (playing: Level) => void (playing !== get().playing && set({ playing })),
};
export const useLight = () => useSyncExternalStore(subscribe, get);
