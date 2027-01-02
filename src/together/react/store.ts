import { z } from 'zod';
import { featurePrefs } from '@/prefs/feature';
import { createPlace, type Line, type ReactFact } from './facts';
import { AGE_MS, COUNT_MS, createBucket, createGate, GATHER_MS, SEND_EVERY_MS, type Seen } from './limits';
import { createNo } from '../noList';
import { KINDS, type Kind, type Press, type ReactMsg } from './protocol';

/** "Show reactions" on this device. */
export const reactPrefs = featurePrefs('react', { show: z.boolean().default(true) });
export { NO_EVERY_MS } from '../noList';

export type Tap = 'ok' | 'slow' | 'no';

/** Reactions of one session (protocol.ts says what goes over the line). */
export function createReactions(d: {
  me: () => string;
  host: () => string | null;
  /** The others who can be reached and whose app knows reactions. */
  others: () => string[];
  /** Everybody in the room. */
  isIn: (id: string) => boolean;
  /** May this device's own person? */
  mayI: () => boolean;
  /** Only on the host: who may not. */
  refused: () => string[];
  nextN: () => number;
  send: (m: ReactMsg, to: string) => void;
  /** The session's clock. */
  clock: () => number;
  line: () => Line | null;
  show: (s: Seen & { at: number }) => void;
  fact: (f: ReactFact) => void;
  now?: () => number;
}) {
  const now = d.now ?? Date.now;
  const book = Math.random().toString(36).slice(2, 10).padEnd(8, '0');
  const mayTap = createBucket(), gate = createGate(), place = createPlace();
  let i = 0, sentAt = -Infinity, first = 0, ended = false;
  let waiting = new Map<Kind, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Copies already counted: `member page number`. */
  const had = new Set<string>();
  const counts = { sent: 0, shown: 0, left: 0 };

  const note = (from: string, l: readonly Press[], at: number) => {
    place.look(d.line(), d.clock());
    const where = place.of(Math.min(at, d.clock()));
    if (where) for (const { k, c } of l) d.fact({ kind: 'react', ...where, from, what: k, n: c });
  };
  const flush = () => {
    timer = undefined;
    if (ended || !waiting.size) return;
    const l = [...waiting].map(([k, c]) => ({ k, c }));
    waiting = new Map();
    sentAt = now();
    note(d.me(), l, first);
    counts.sent++;
    for (const id of d.others()) d.send({ t: 'r', e: book, i, l, at: first }, id);
    i++;
  };
  const no = createNo({ isHost: () => d.host() === d.me(), refused: d.refused, others: d.others, nextN: d.nextN, send: (n, r, to) => d.send({ t: 'no', n, r }, to), now });

  return {
    counts,
    tap(k: Kind): Tap {
      if (ended || !d.mayI() || no.has(d.me())) return 'no';
      if (!mayTap(now())) return 'slow';
      if (!waiting.size) first = d.clock();
      waiting.set(k, (waiting.get(k) ?? 0) + 1);
      timer ??= setTimeout(flush, Math.max(GATHER_MS, sentAt + SEND_EVERY_MS - now()));
      d.show({ from: d.me(), name: 'You', me: true, k, c: 1, at: now() });
      return 'ok';
    },
    heard(m: ReactMsg, from: string, name: string) {
      if (ended || from === d.me()) return;
      if (m.t === 'no') {
        if (from === d.host()) no.heard(m.n, m.r);
        return;
      }
      const key = `${from} ${m.e} ${m.i}`;
      if (had.has(key)) return;
      had.add(key);
      if (had.size > 400) had.delete(had.values().next().value as string);
      const age = d.clock() - m.at;
      if (!d.isIn(from) || no.has(from) || age > COUNT_MS) return void counts.left++;
      const l = gate(from, m.l, now());
      if (!l.length) return void counts.left++;
      note(from, l, m.at);
      if (age > AGE_MS) return void counts.left++;
      counts.shown++;
      for (const { k, c } of l) d.show({ from, name: name || 'Someone', me: false, k, c, at: now() });
    },
    /** Once a second, and when the host changes a rule. */
    tick() {
      if (ended) return;
      place.look(d.line(), d.clock());
      no.say();
    },
    end() {
      ended = true;
      clearTimeout(timer);
    },
  };
}
export type Reactions = ReturnType<typeof createReactions>;

/* ---- what the screens see ---- */
/** The last ones, for a layer that is still being loaded when the first of them comes. */
const KEEP_MS = 3000;
let recent: (Seen & { at: number })[] = [];
let live: Reactions | null = null;
const listeners = new Set<(s: Seen) => void>();
export const reactions = {
  use: (r: Reactions | null) => ((live = r), r || (recent = []), undefined),
  tap: (k: Kind): Tap => live?.tap(k) ?? 'no',
  show(s: Seen & { at: number }) {
    recent = [...recent.filter((x) => s.at - x.at < KEEP_MS), s].slice(-KINDS.length * 3);
    for (const l of [...listeners]) l(s);
  },
  /** Also gets what has come just before. */
  on(l: (s: Seen) => void) {
    for (const s of recent) if (Date.now() - s.at < KEEP_MS) l(s);
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};
