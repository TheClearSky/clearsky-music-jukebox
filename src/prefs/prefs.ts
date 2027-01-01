import { saveLocal } from '@/lib/keepStorage';
import { onOtherTabWrite } from '@/lib/tab';
import { useSyncExternalStore } from 'react';
import { z } from 'zod';

/**
 * User preferences (M3 R3). Stored in this browser only. Defaults follow DECISIONS-2026-12-10:
 * Q3 LRCLIB and the lyrics model are OFF; Q4 CLAP audio/text OFF, signal maths ON, and no model downloads unless
 * its toggle is on; Q4b the chat is OFF, and when on it asks before changing the current song or the live queue.
 */
export const STAGES = ['orrery', 'constellation', 'turntable', 'off'] as const;
export type StagePref = (typeof STAGES)[number];

export const PrefsSchema = z.object({
  stage: z.enum(STAGES).default('turntable'),
  motion: z.enum(['system', 'full', 'reduced']).default('system'),
  quality: z.enum(['auto', 'low', 'medium', 'high']).default('auto'),
  lyricsOnline: z.boolean().default(false),
  lyricsModel: z.boolean().default(false),
  signalMaths: z.boolean().default(true),
  /** M9: paint the song's sections on the seek bar (m9r1-a); off = the plain progress line. */
  seekSections: z.boolean().default(true),
  clapAudio: z.boolean().default(false),
  clapText: z.boolean().default(false),
  chat: z.boolean().default(false),
  chatApproval: z.enum(['ask', 'always']).default('ask'),
  /** M10 Listen together: the host's "Let guests control" switch (guests may play/pause/skip/seek the host's player). */
  togetherGuestControl: z.boolean().default(true),
  /** The title card shows one row (title, songs, filters, Listen together) instead of the whole card. */
  headerFolded: z.boolean().default(false),
  /** Drop mode (player/drop): songs start before their drop and cross over to the next one this many bars after it. */
  dropMode: z.boolean().default(false),
  dropBars: z.union([z.literal(8), z.literal(16), z.literal(32)]).default(16),
  /** When the next song comes in: where the catchy part ends, or `dropBars` after its start. */
  dropUntil: z.enum(['end', 'bars']).default('end'),
  /** How the catchy part is found: `old` = the drop, else the first chorus; the other two = what the model hears (one model for all songs; two names from older versions). */
  catchyPick: z.enum(['old', 'all', 'indian']).default('indian'),
  /** Which time of it plays: the strongest, or the first that is nearly as good (analysis/catchy/pick.ts). In a session the host's choice counts for everybody. */
  catchyWhich: z.enum(['best', 'first']).default('best'),
  /** Playlists leave out the songs that are not on this device. */
  hideMissing: z.boolean().default(false),
});
export type Prefs = z.infer<typeof PrefsSchema>;

const KEY = 'clearsky-music-jukebox-prefs-v1';
function read(): Prefs {
  try {
    return PrefsSchema.parse(JSON.parse(localStorage.getItem(KEY) ?? '{}'));
  } catch {
    return PrefsSchema.parse({});
  }
}

let state: Prefs = typeof localStorage === 'undefined' ? PrefsSchema.parse({}) : read();
const listeners = new Set<() => void>();
export const prefs = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  set(patch: Partial<Prefs>) {
    state = { ...state, ...patch };
    saveLocal(KEY, JSON.stringify(state));
    for (const l of listeners) l();
  },
};
// Another tab changed a setting: it holds here too (and the next change here does not undo it).
onOtherTabWrite(KEY, () => {
  state = read();
  for (const l of listeners) l();
});
export const usePrefs = () => useSyncExternalStore(prefs.subscribe, prefs.get);

/** True when animations should jump to their end state. */
export function reducedMotion(p: Prefs = state): boolean {
  if (p.motion === 'reduced') return true;
  if (p.motion === 'full') return false;
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}
