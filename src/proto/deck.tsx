import { useSyncExternalStore } from 'react';

/**
 * What the bottom bar (and Now Playing) shows while listening together (2026-12-20: "guests and everyone including host
 * should see the current song playing on their main player at the bottom regardless of it being remote or local, going to
 * the queue and switching decides whether bottom bar shows local or remote").
 *
 *   side     'local' | 'remote': the device's mode in the remote mix (its player follows the mix, or plays its own
 *            list). Both sides are the player itself: the bar always shows and drives this device's own player.
 *
 * Small on purpose (main chunk); src/together/ui/deckLink.tsx fills it while a session runs. With no session nothing is
 * ever set. (2026-12-22: the stream-only session and its separate "remote" / "local" decks are gone, option A.)
 */
/** Shuffle and repeat of a list that is not (only) this device's own. */
export type DeckModes = { shuffle: boolean; repeat: 'off' | 'all' | 'one'; may: boolean; set(m: { shuffle?: boolean; repeat?: 'off' | 'all' | 'one' }): void };
export type Side = 'local' | 'remote';
type Next = { id: string; coverId: string | null; title: string }[] | null;
/**
 * One device's sides, in one of three shapes (2026-12-21, bug-prevention P6: a combination that cannot happen cannot be
 * written; 2026-12-22: four became three with the stream-only session gone). Every shape has every field.
 *   off      no session: Local, nothing else.
 *   opening  a session starts, joins or comes back: the switch is there, on the side it will be on.
 *   mix      the side IS the device's mode (its player follows the mix or not); only the mix changes it
 *            (`decks.setSide` asks it).
 * The rules in src/together/invariants.ts check that `side` matches what the device does.
 */
export type DeckState =
  | { connected: false; via: 'off'; side: 'local'; modes: null; next: null }
  | { connected: true; via: 'opening'; side: Side; modes: null; next: Next }
  | { connected: true; via: 'mix'; side: Side; /** The session's shuffle and repeat. */ modes: DeckModes | null; /** The next songs everyone hears (the Queue button's fan on the Remote side). */ next: Next };
const empty: DeckState = { connected: false, via: 'off', side: 'local', modes: null, next: null };
let state: DeckState = empty;
const listeners = new Set<() => void>();
/** The mix's own side change (set by src/together/ui/deckLink.tsx; this file stays small, in the main chunk). */
let toMix: ((side: Side) => void) | null = null;
const tell = () => listeners.forEach((l) => l());
export const decks = {
  get: (): DeckState => state,
  subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  /** The whole state at once (the only writer: deckLink.tsx). */
  put(next: DeckState) {
    if (next === state) return;
    state = next;
    tell();
  },
  /** The mix's side change. */
  mixChooser(f: ((side: Side) => void) | null) {
    toMix = f;
  },
  /** The switch: on the mix the device changes over; while it opens, the side it will be on. */
  setSide(side: Side) {
    if (state.via === 'mix') return void toMix?.(side);
    if (state.via === 'off' || state.side === side) return;
    state = { ...state, side };
    tell();
  },
  end: () => state !== empty && ((state = empty), tell()),
};
export const useDecks = () => useSyncExternalStore(decks.subscribe, decks.get);
