import { useSyncExternalStore, type ComponentType } from 'react';
import type { PeerRoom } from '@theclearsky/easy-peer-room';
import type { Live } from '../sessionCore';
import type { St } from './protocol';

/** Comes with every session, so it is only this: who says to be in voice, and is the card open. All else is behind
 *  voice.door.tsx, which is opened by the Voice key and by nothing else. */
export type VoiceSession = {
  room: PeerRoom;
  live: Live;
  others(): string[];
  /** What this member last said, while it still counts. */
  of(id: string): St | null;
  refused(id: string): boolean;
  send(st: St, to: string): boolean;
  /** The engine, once the card was opened (voice.ts). */
  run?: { end(): void; leave(): void; on(): boolean; head(): string };
};
export type VoiceHub = {
  s: VoiceSession | null;
  open: boolean;
  /** How many others are in voice. */
  n: number;
  /** This tab was in voice when it was reloaded: as what ('talk', 'muted', 'listen'). */
  was: string | null;
  /** "Join again" was pressed: the engine does it when it is there. Gone with the card: no later press may open the
   *  microphone by it. */
  join: boolean;
  /** Who is heard now ('me': this person). */
  talking: ReadonlySet<string>;
  /** From the door. `Key` stands in the strip while this person is in voice. */
  View: ComponentType | null;
  Key: ComponentType | null;
};
let h: VoiceHub = { s: null, open: false, n: 0, was: null, join: false, talking: new Set(), View: null, Key: null };
const listeners = new Set<() => void>();
export const voiceHub = {
  get: () => h,
  set(p: Partial<VoiceHub>) {
    if (Object.entries(p).every(([k, v]) => h[k as keyof VoiceHub] === v)) return;
    h = { ...h, ...p };
    [...listeners].forEach((l) => l());
  },
  subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
};
export const useVoiceHub = () => useSyncExternalStore(voiceHub.subscribe, voiceHub.get);
const key = (k: string) => `clearsky-music-jukebox-voice-${k}`;
/** What this tab keeps over a reload, until the session ends. */
export const KEYS = { was: key('was'), vols: key('volumes'), secs: key('secs') };
