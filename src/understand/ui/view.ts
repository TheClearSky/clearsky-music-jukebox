import { useSyncExternalStore } from 'react';
import type { Track } from '@/library/model';

/**
 * Which M5 results panel is open: "More like this" for a song, or "Sounds like your words" for a description. Kept
 * apart from the panel (SoundResults.tsx) so the song menu can open it without importing the panel.
 */
/** `deck` (M5-R2 notes, 2026-12-12): the page's layout in the main screen's style ("make it look like the main screen,
 * keep layout same, change style"); `page` stays as m5r1-c / m5r2 showed it. */
export type SoundLook = 'card' | 'sheet' | 'page' | 'deck';
export type SoundView = { kind: 'similar'; seedKey: string } | { kind: 'describe'; text: string } | null;

let view: SoundView = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
export const soundView = {
  get: () => view,
  subscribe: (l: () => void) => (listeners.add(l), () => listeners.delete(l)),
  openSimilar(t: Pick<Track, 'trackKey'>) {
    view = { kind: 'similar', seedKey: t.trackKey };
    emit();
  },
  openDescribe(text: string) {
    view = { kind: 'describe', text: text.trim() };
    emit();
  },
  close() {
    view = null;
    emit();
  },
};
export const useSoundView = () => useSyncExternalStore(soundView.subscribe, soundView.get);
