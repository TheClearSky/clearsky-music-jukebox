import type { Channel, PeerRoom } from '@theclearsky/easy-peer-room';
import { sized, slog, type Live } from '../sessionCore';
import type { PartEnd, SessionPart } from './part';

/** The parts of one session while it runs. */
export type RunningParts = {
  /** In their fixed order (part.ts END_ORDER), once; a second call does nothing. */
  end(how: PartEnd['how']): void;
  /** The room is left: `PartEnd.left`. */
  left(): void;
  awake(): boolean;
  logHead(): Record<string, string | number | boolean | null>;
};

/** What has failed already, by part: `awake` is asked every second, one line in the log is enough. */
const said = new WeakMap<SessionPart, Set<string>>();
/** One part's mistake is its own: it is logged, and the session and the other parts go on. */
function guard<T>(part: SessionPart, what: string, run: () => T): T | undefined {
  const failed = (e: unknown) => {
    const before = said.get(part) ?? new Set();
    if (before.has(what)) return;
    said.set(part, before.add(what));
    slog('a part of the session failed', { part: part.name, what, error: e instanceof Error ? e.message : String(e) });
  };
  try {
    const r = run();
    if (r instanceof Promise) r.catch(failed);
    return r;
  } catch (e) {
    return void failed(e);
  }
}

/** `parts`: list.ts PARTS. It is not imported here: this file is in the start files, the parts are not (session.ts). */
export function startParts(room: PeerRoom, live: Live, parts: readonly SessionPart[]): RunningParts {
  const on: { part: SessionPart; ch: Record<string, Channel<unknown>> }[] = [];
  const close = (ch: Record<string, Channel<unknown>>) => Object.values(ch).forEach((c) => c.close());
  for (const part of parts) {
    const ch: Record<string, Channel<unknown>> = {};
    const open = guard(part, 'channels', () => {
      for (const [name, schema] of Object.entries(part.channels)) {
        const c = sized(room.channel<unknown>(name, schema));
        // (a listener that throws must not stop the room's other listeners)
        ch[name] = { ...c, on: (h) => c.on((d, from) => void guard(part, 'message', () => h(d, from))) };
      }
      return true;
    });
    if (open) on.push({ part, ch });
    else close(ch);
  }
  // (the last to end starts first: the recap listens before a game can tell it anything)
  for (const { part, ch } of [...on].reverse()) guard(part, 'start', () => part.start(room, live, ch as never));
  let over = false;
  let left = () => {};
  const gone = new Promise<void>((r) => (left = r));
  return {
    end(how) {
      if (over) return;
      over = true;
      for (const { part, ch } of on) {
        guard(part, 'end', () => part.end({ how, left: gone }));
        guard(part, 'close', () => close(ch));
      }
    },
    left: () => left(),
    awake: () => !over && on.some(({ part }) => guard(part, 'awake', () => part.awake?.()) ?? false),
    logHead: () => Object.assign({}, ...on.map(({ part }) => guard(part, 'log', () => part.logHead?.()) ?? {})),
  };
}
