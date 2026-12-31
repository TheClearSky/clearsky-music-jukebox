import { useSyncExternalStore } from 'react';

/**
 * M13 WP-G: what the session library must TELL its user, as a tiny store in the main chunk (the code that
 * fills it is lazy and only runs with the session-library flag on, so with the flag off nothing is ever set and nothing is drawn).
 *
 *   keep      F8: songs this device shared wait for the folder permission after a reload: "Tap to keep sharing". The
 *             browser's prompt opens only inside that tap (`keepSharing` is called from the click, synchronously).
 *   sound     the session plays, but this browser waits for a tap before it makes sound (after a reload).
 *   alone     the host is not heard: what this device can still play by itself (library/shadow.ts).
 *   otherTab  M12: this session is active in another tab of this browser: "Use this tab".
 */
/** `song`: seconds of the playing song that are here (`rest`: to its end). */
export type AloneNote = { state: 'plays' | 'paused' | 'waits'; rest: boolean; song: number };
export type SessionNotes = { alone: AloneNote | null; keep: { songs: number; busy: boolean } | null; sound: boolean; otherTab: { code: string; busy: boolean; failed: boolean } | null };
let notes: SessionNotes = { alone: null, keep: null, sound: false, otherTab: null };
const listeners = new Set<() => void>();
let keepAction: (() => void) | null = null;

export const sessionNotes = {
  get: () => notes,
  subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  set(patch: Partial<SessionNotes>) {
    notes = { ...notes, ...patch };
    for (const l of [...listeners]) l();
  },
  /** The lazy session code's action behind the tap (null = none). */
  onKeep(f: (() => void) | null) {
    keepAction = f;
  },
};
export const useSessionNotes = () => useSyncExternalStore(sessionNotes.subscribe, sessionNotes.get);
/** The words for it, behind "… is reconnecting". */
export const aloneWords = (a: AloneNote | null): string =>
  !a ? 'please wait' : a.state === 'paused' ? 'paused here' : a.state === 'waits' ? 'waiting for the connection' : a.rest ? 'the music plays on' : `about ${a.song} s of this song are here`;
/** Call from a click handler only. */
export const keepSharing = () => keepAction?.();
