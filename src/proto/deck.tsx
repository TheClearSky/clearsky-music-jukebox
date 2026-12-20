import { createContext, useContext, useEffect, useReducer, useSyncExternalStore, type ReactNode } from 'react';
import { usePlayerSel } from '@/player/player';

/**
 * What the bottom bar (and Now Playing) shows while listening together (2026-12-20: "guests and everyone including host
 * should see the current song playing on their main player at the bottom regardless of it being remote or local, going to
 * the queue and switching decides whether bottom bar shows local or remote").
 *
 *   side     'local' | 'remote': one choice, shared by the Queue card's switch and the bar. It follows what is heard (own
 *            music starts: local; the session's song: remote) until the switch is used.
 *   remote   the session's song when this device's own player is NOT the one playing it (a guest hearing the host's
 *            stream). Null: the own player holds it already, and the bar is simply the own player's.
 *   local    this device's own song while the session's one sits in the player (its list is set aside).
 *
 * Small on purpose (main chunk); src/together/ui/deckLink.tsx fills it while a session runs. With no session nothing is
 * ever set and every control below is the own player's, exactly as before.
 */
/** Shuffle and repeat of a list that is not (only) this device's own. */
export type DeckModes = { shuffle: boolean; repeat: 'off' | 'all' | 'one'; may: boolean; set(m: { shuffle?: boolean; repeat?: 'off' | 'all' | 'one' }): void };
export type DeckAct = 'play' | 'pause' | 'next' | 'prev' | 'seek';
export type Deck = {
  kind: 'remote' | 'local';
  /** "With Maya" etc., for the labels. */
  from: string;
  title: string;
  artist: string;
  /** An image address, or a cover id of this library. */
  cover: string | null;
  coverId: string | null;
  durationSec: number;
  playing: boolean;
  position(): number;
  may(a: DeckAct): boolean;
  act(a: DeckAct, sec?: number): void;
  /** Local: this device stops following the session and its own list is in the player again. */
  back?(): Promise<void>;
  /** Its own volume where it has one (the streamed session's). */
  volume?: number;
  setVolume?(v: number): void;
  /** Absent: unknown (an older host), the keys are not shown. */
  modes?: DeckModes | null;
  /** The cover's colours, from the device that has it. */
  tint?: { accent?: string; deep?: string } | null;
};
export type Side = 'local' | 'remote';
type DeckState = {
  connected: boolean;
  side: Side;
  /** With the session library the side is not only what is shown: this device really changes over (its player leaves or
   *  joins the mix). Null: only the view changes. */
  choose: ((side: Side) => void) | null;
  remote: Deck | null;
  local: Deck | null;
  /** The session's, while its song sits in the own player. */
  modes: DeckModes | null;
  /** The next songs everyone hears (the Queue button's fan on the Remote side); null = show the own list's. */
  next: { id: string; coverId: string | null; title: string }[] | null;
};
const empty: DeckState = { connected: false, side: 'local', choose: null, remote: null, local: null, modes: null, next: null };
let state = empty;
const listeners = new Set<() => void>();
export const decks = {
  get: () => state,
  subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  set(patch: Partial<DeckState>) {
    state = { ...state, ...patch };
    for (const l of [...listeners]) l();
  },
  setSide: (side: Side) => (state.choose ? state.choose(side) : state.side !== side && decks.set({ side })),
  end: () => state !== empty && ((state = empty), listeners.forEach((l) => l())),
};
export const useDecks = () => useSyncExternalStore(decks.subscribe, decks.get);

const Ctx = createContext<Deck | null>(null);
/** The deck the controls around here drive; null = the own player. */
export const useDeck = () => useContext(Ctx);
/** Everything inside shows and drives the chosen side. */
export function DeckScope({ children }: { children: ReactNode }) {
  const s = useDecks();
  const empty = usePlayerSel((p) => p.track === null);
  // (Local with nothing of its own on: the session's song stays, a bar must never go away while music plays.)
  return <Ctx.Provider value={s.connected ? (s.side === 'remote' ? s.remote : (s.local ?? (empty ? s.remote : null))) : null}>{children}</Ctx.Provider>;
}
/** A deck's position has no events of its own: look at it 4x a second while it plays. */
export function useDeckPosition(d: Deck | null): number {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const on = !!d?.playing;
  useEffect(() => {
    if (!on) return;
    const t = setInterval(tick, 250);
    return () => clearInterval(t);
  }, [on]);
  return d ? Math.max(0, Math.min(d.position(), d.durationSec || 0)) : 0;
}
