import { useSyncExternalStore } from 'react';
import { lyricsUi } from '@/lyrics/ui';

/**
 * What Now Playing shows besides the stage: nothing, the lyrics, or singing. One at a time: opening one closes the other.
 * Whether lyrics are open is still kept in lyrics/ui.ts (the bar and the chat open them too); this only adds singing.
 */
export type NpMode = 'none' | 'lyrics' | 'singing';
let singing = false;
const listeners = new Set<() => void>();
const tell = () => [...listeners].forEach((l) => l());
function sing(v: boolean) {
  if (v === singing) return;
  singing = v;
  tell();
}
lyricsUi.subscribe(() => lyricsUi.get() && sing(false));

export const npMode = {
  get: (): NpMode => (singing ? 'singing' : lyricsUi.get() ? 'lyrics' : 'none'),
  set(m: NpMode) {
    lyricsUi.set(m === 'lyrics');
    sing(m === 'singing');
  },
  /** A key that opens and closes its own mode. */
  toggle: (m: NpMode) => npMode.set(npMode.get() === m ? 'none' : m),
  subscribe(l: () => void) {
    listeners.add(l);
    const off = lyricsUi.subscribe(l);
    return () => (listeners.delete(l), off());
  },
};
export const useNpMode = () => useSyncExternalStore(npMode.subscribe, npMode.get);
