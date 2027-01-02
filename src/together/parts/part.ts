import type { Channel, PeerRoom } from '@theclearsky/easy-peer-room';
import type { z, ZodType } from 'zod';
import type { PeoplePower } from '../powers';
import type { Live } from '../sessionCore';
import { VER_WAIT_MS } from '../wire';

/**
 * A part of a session: one file `<name>.part.ts` in this folder, found by itself (list.ts). Nothing else has to know it;
 * with the file gone, its channels, its powers and its rows are gone. Keep the file small and `import()` the rest when it
 * is needed: all parts come with the Together card and every session (not with the page).
 *
 *   export default definePart({
 *     name: 'react', order: 'other', powers: ['P13'],
 *     channels: { 'jb.react': ReactSchema },          // (a new channel raises PROTO: wire.ts)
 *     start: (room, live, ch) => { ch['jb.react'].on((m, from) => …); },
 *     end: ({ how }) => { … },
 *   });
 */
export type SessionPart<C extends Record<string, ZodType> = Record<string, ZodType>> = {
  name: string;
  /** Its room channels, by the name they have on the wire. They are open before `start` and closed after `end`. */
  channels: C;
  /** Its place at the end of a session. */
  order: (typeof END_ORDER)[number];
  /** The people powers that exist because this part does (powers.ts). */
  powers?: readonly PeoplePower[];
  /** The session is made; the room may not be joined yet. */
  start(room: PeerRoom, live: Live, ch: PartChannels<C>): void | Promise<void>;
  /** The session is over for this device. Once per `start`, also when `start` threw. What has to be closed is closed
   *  before this returns: nobody waits for a promise it gives back. */
  end(e: PartEnd): void | Promise<void>;
  /** It makes or takes sound now: the hidden page is kept awake as while music plays. */
  awake?(): boolean;
  /** Lines for the top of the copied debug log. Never a name, a title or a device. */
  logHead?(): Record<string, string | number | boolean | null>;
};
export type PartChannels<C extends Record<string, ZodType>> = { readonly [K in keyof C]: Channel<z.infer<C[K]>> };

/**
 * Who ends first. An open microphone is closed before anything else happens; a game tells its result before the recap's
 * note is closed; all parts are through before the question "Keep listening here?" and before the room is left.
 */
export const END_ORDER = ['microphone', 'game', 'other', 'recap'] as const;

export type PartEnd = {
  /** `left`: by this person, or the host did not come back. `ended`: the host stopped it. `removed`: the host took this
   *  person out. `silent`: another tab of this browser goes on with it. */
  how: 'left' | 'ended' | 'removed' | 'silent';
  /** The room is left and the page is out of the session. NEVER wait for it inside `end` of something that holds the end
   *  up; after `ended` and `removed` it comes only when the person has answered the question. */
  left: Promise<void>;
};

export const definePart = <const C extends Record<string, ZodType>>(p: SessionPart<C>): SessionPart => p as unknown as SessionPart;

/** Does this member's app know what came with this PROTO? null: it has not said yet. An app that lacks a channel drops its
 *  messages, so this is for what must not be tried at all (a stream), and for the words "older version". */
export function speaks(live: Pick<Live, 'verHeard'>, member: string, proto: number, now = Date.now()): boolean | null {
  const h = live.verHeard.get(member);
  if (!h) return null;
  if (h.ver) return h.ver.proto >= proto;
  return now - h.since >= VER_WAIT_MS ? false : null; // (silent for that long: from before the versions)
}

export const inEndOrder = (parts: readonly SessionPart[]): SessionPart[] => [...parts].sort((a, b) => END_ORDER.indexOf(a.order) - END_ORDER.indexOf(b.order) || (a.name < b.name ? -1 : 1));
