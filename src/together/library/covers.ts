import type { LibSnd } from './protocol';

/**
 * The pictures of songs on other devices (2026-12-20: "the song album images load almost never"): a session row carries
 * no picture, so the device that draws one asks the device that has the song, once, when the picture comes on screen.
 *
 *   `what`   a source id of the remote mix, or `<member>|<trackKey>` (a song in the host's own playlist, or in a library
 *            this device may search)
 *   get      this library's own copy of the song first (full size, no network); else ask an owner that is here. No
 *            answer: ask again (another owner if there is one); the promise stays open meanwhile, so the picture simply
 *            appears. An owner's "none" is final; giving up is not (the next time it is drawn it asks again).
 *   answer   only for songs the asker may know about (`pictureOf` decides), one small picture at a time, slower over the
 *            relays than over a direct link.
 *
 * Pure apart from timers; wired in attach.ts, tested in src/__tests__/session-covers.test.ts.
 */
export type CoverAsk = Extract<LibSnd, { t: 'cg' }>;
export type CoverAnswer = Extract<LibSnd, { t: 'cv' }>;
export type CoverDeps = {
  /** Owners that can be asked now for a mix song, best first. */
  ownersOf: (sid: string) => string[];
  /** Is this member here (for `<member>|<key>`)? */
  here: (member: string) => boolean;
  /** This device's own picture of the same song, if it has one. */
  own: (what: string) => Promise<string | null> | null;
  send: (m: CoverAsk | CoverAnswer, to: string) => boolean;
  /** The small picture `asker` may have: undefined = not for it (no answer), null = the song has none. */
  pictureOf: (what: string, asker: string) => Promise<string | null> | undefined;
  direct: (member: string) => boolean;
};
export const COVER_PX = 192;
export const COVER_MAX = 15_000;
const BATCH_MS = 40;
const ASK_MAX = 20;
const RETRY_MS = [4000, 8000, 15_000, 30_000, 60_000];
const KEEP = 600;
const WAITING_MAX = 400;

export function createCovers(d: CoverDeps) {
  let ended = false;
  const known = new Map<string, string | null>();
  type Want = { p: Promise<string | null>; done: (u: string | null) => void; tries: number; timer: ReturnType<typeof setTimeout> | null };
  const wants = new Map<string, Want>();
  const batch = new Map<string, Set<string>>();
  let batchTimer: ReturnType<typeof setTimeout> | null = null;
  const split = (what: string) => {
    const i = what.indexOf('|');
    return i < 0 ? null : { member: what.slice(0, i), key: what.slice(i + 1) };
  };

  function settle(what: string, url: string | null, keep: boolean) {
    if (keep) {
      known.set(what, url);
      if (known.size > KEEP) known.delete(known.keys().next().value!);
    }
    const w = wants.get(what);
    if (!w) return;
    wants.delete(what);
    if (w.timer) clearTimeout(w.timer);
    w.done(url);
  }
  function flush() {
    batchTimer = null;
    for (const [to, set] of batch) {
      const all = [...set];
      for (let i = 0; i < all.length; i += ASK_MAX) d.send({ t: 'cg', v: 1, of: all.slice(i, i + ASK_MAX) }, to);
    }
    batch.clear();
  }
  function ask(what: string, w: Want) {
    const m = split(what);
    const from = m ? (d.here(m.member) ? [m.member] : []) : d.ownersOf(what);
    if (from.length) {
      const to = from[w.tries % from.length];
      batch.set(to, (batch.get(to) ?? new Set()).add(m ? `|${m.key}` : what));
      batchTimer ??= setTimeout(flush, BATCH_MS);
    }
    const wait = RETRY_MS[w.tries++];
    w.timer = setTimeout(() => (wait === undefined || w.tries >= RETRY_MS.length ? settle(what, null, false) : ask(what, w)), wait ?? 0);
  }

  /* ---- answering ---- */
  const queue: { of: string; to: string }[] = [];
  let busy = false;
  async function work() {
    if (busy) return;
    busy = true;
    while (queue.length && !ended) {
      const { of, to } = queue.shift()!;
      const pic = d.pictureOf(of, to);
      if (!pic) continue;
      const url = await pic.catch(() => null);
      if (ended) break;
      d.send({ t: 'cv', v: 1, of, url }, to);
      await new Promise((r) => setTimeout(r, d.direct(to) ? 8 : 150));
    }
    busy = false;
  }

  return {
    get(what: string): Promise<string | null> {
      if (ended) return Promise.resolve(null);
      const mine = d.own(what);
      if (mine) return mine;
      const hit = known.get(what);
      if (hit !== undefined) return Promise.resolve(hit);
      const open = wants.get(what);
      if (open) return open.p;
      let done: Want['done'] = () => {};
      const p = new Promise<string | null>((r) => (done = r));
      const w: Want = { p, done, tries: 0, timer: null };
      wants.set(what, w);
      ask(what, w);
      return p;
    },
    heard(m: CoverAsk | CoverAnswer, from: string) {
      if (ended) return;
      if (m.t === 'cg') {
        for (const of of m.of) if (queue.length < WAITING_MAX && !queue.some((q) => q.of === of && q.to === from)) queue.push({ of, to: from });
        return void work();
      }
      // (Only an answer to a question, and only from a device that was asked: a song's owner, or that member.)
      const what = m.of.startsWith('|') ? from + m.of : m.of;
      if (!wants.has(what) || (what === m.of && !d.ownersOf(what).includes(from))) return;
      settle(what, m.url, true);
    },
    stats: () => ({ known: known.size, waiting: wants.size, queue: queue.length }),
    end() {
      ended = true;
      if (batchTimer) clearTimeout(batchTimer);
      queue.length = 0;
      for (const what of [...wants.keys()]) settle(what, null, false);
    },
  };
}
export type Covers = ReturnType<typeof createCovers>;
