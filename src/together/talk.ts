import { useSyncExternalStore } from 'react';
import { z } from 'zod';

/**
 * The chat of a session: short lines between the people in it. Each device sends its own lines to each member, and again
 * every RESEND_MS until that member says it has them, so a phone that was away gets what it missed; whoever comes later
 * gets everybody's lines from the start. Nobody passes on the words of somebody else.
 *
 *   any -> member   { t: 'say', e, i, l }    lines i, i+1, ... of the writer's book `e`
 *   member -> any   { t: 'have', e, i }      "I have yours up to i" (also said first, to somebody who was not there before)
 *
 * The lines live in memory and in this tab's sessionStorage (a reload keeps them) and go when the session ends. They
 * never go into the debug log.
 */
export const TALK_CHANNEL = 'jb.talk';
export const RESEND_MS = 3000;
/** Somebody who is here and has answered nothing for this long does not get the chat: an app from before it (protocol 14). */
export const MUTE_MS = 12_000;
/** ...and is then tried only this often. */
const MUTE_RESEND_MS = 30_000;
export const TEXT_MAX = 500;
/** Lines of one person that are kept. */
export const KEEP = 300;
const AT_ONCE = 40;
const BOOKS_MAX = 24;

const Book = z.string().regex(/^[a-z0-9]{4,16}$/);
const Said = z.object({ at: z.number().min(0).max(1e14), x: z.string().min(1).max(TEXT_MAX) });
/** `seen`: when this device got it. `raw`: its time was not held against the session's clock yet. */
const Kept = Said.extend({ seen: z.number(), raw: z.boolean().optional() });
export const TalkMsgSchema = z.union([
  z.object({ t: z.literal('say'), e: Book, i: z.number().int().min(0).max(1e9), l: z.array(Said).min(1).max(AT_ONCE) }),
  z.object({ t: z.literal('have'), e: Book.or(z.literal('')), i: z.number().int().min(0).max(1e9) }),
]);
export type TalkMsg = z.infer<typeof TalkMsgSchema>;

/** One person's lines: `first` = the number of lines[0]. */
const PageSchema = z.object({ who: z.string().max(200), name: z.string().max(80), e: Book, first: z.number().int().min(0), lines: z.array(Kept) });
type Page = z.infer<typeof PageSchema>;
const SavedSchema = z.object({ room: z.string(), mine: PageSchema, theirs: z.array(PageSchema), read: z.number() });

export type TalkLine = { key: string; who: string; name: string; me: boolean; at: number; text: string; /** Mine, and nobody has it yet. */ waits: boolean };
export type Person = { id: string; name: string };
export type TalkState = { on: boolean; lines: readonly TalkLine[]; unread: number; /** The others who are here now. */ here: readonly Person[]; /** Those of them who do not answer: they do not get the lines. */ mute: readonly Person[] };
const nothing: TalkState = { on: false, lines: [], unread: 0, here: [], mute: [] };

const list = (names: readonly string[]) => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
/** What to say about the people who do not get the chat (`old`: known to run an older app). Null: everybody gets it. */
export function muteLine(mute: readonly Person[], old: (id: string) => boolean): string | null {
  const say = (who: readonly Person[], why: (one: boolean) => string) => (who.length ? `${list(who.map((m) => m.name || 'Someone'))} can’t see this chat: ${why(who.length === 1)}` : '');
  return [say(mute.filter((m) => old(m.id)), (one) => `the app there is an older version. Ask ${one ? 'them' : 'them all'} to reload it.`), say(mute.filter((m) => !old(m.id)), () => 'no answer from there yet.')].filter(Boolean).join(' ') || null;
}

/** A text as it may be sent: no control characters or tricks with the writing direction, one empty line at most between two, not longer than TEXT_MAX. */
export const tidy = (text: string): string =>
  text
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^[\s\u200b-\u200f\u2060\ufeff]+$/, '') // (nothing to see in it)
    .trim()
    .slice(0, TEXT_MAX)
    .replace(/[\ud800-\udbff]$/, '');

export function createTalk(d: {
  room: string;
  me: string;
  members: () => { id: string; name: string }[];
  send: (m: TalkMsg, to: string) => boolean;
  /** The session's clock (the host's), the same on every device. */
  clock: () => number;
  /** Is that the host's clock already, or still this device's own? */
  sure?: () => boolean;
  changed: (s: TalkState) => void;
  store?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  now?: () => number;
}) {
  const now = d.now ?? Date.now;
  const KEY = 'jb.talk';
  const book = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');
  let mine: Page = { who: d.me, name: '', e: book(), first: 0, lines: [] };
  let theirs: Page[] = [];
  let read = 0;
  let looking = false;
  let ended = false;
  /** The next line each member wants, and when it was last sent something. */
  const want = new Map<string, number>();
  const sentAt = new Map<string, number>();
  const greeted = new Set<string>();
  /** Who has ever answered here, and since when the others owe an answer. */
  const spoke = new Set<string>();
  const owes = new Map<string, number>();
  let wasHere = '';
  const muted = (id: string) => !spoke.has(id) && now() - (owes.get(id) ?? Infinity) >= MUTE_MS;
  try {
    const s = SavedSchema.safeParse(JSON.parse(d.store?.getItem(KEY) ?? 'null'));
    if (s.success && s.data.room === d.room && s.data.mine.who === d.me) ({ mine, theirs, read } = s.data);
  } catch {
    // nothing kept
  }

  const end = (p: Page) => p.first + p.lines.length;
  const cut = (p: Page) => void (p.lines.length > KEEP && (p.first += p.lines.splice(0, p.lines.length - KEEP).length));
  const tell = () => {
    const has = Math.max(0, ...want.values());
    // A clock that is wrong does not put a line into tomorrow. (Only once the session's clock is known: held against a device's own clock
    // that is behind, all of them got the same time, and lost their order.)
    if (d.sure?.() ?? true) {
      const latest = d.clock() + 2000;
      for (const l of theirs.flatMap((p) => p.lines)) if (l.raw) (l.at = Math.min(l.at, latest)), delete l.raw;
    }
    const all = [mine, ...theirs].flatMap((p) => p.lines.map((l, k) => ({ book: p.e, n: p.first + k, key: `${p.e}${p.first + k}`, who: p.who, name: p.name, me: p === mine, at: l.at, text: l.x, waits: p === mine && p.first + k >= has, seen: l.seen })));
    all.sort((a, b) => a.at - b.at || (a.book === b.book ? a.n - b.n : a.book < b.book ? -1 : 1)); // (the same order on every device)
    if (looking) read = Math.max(read, ...all.map((l) => l.seen));
    const here = d.members(), mute = here.filter((m) => muted(m.id));
    wasHere = JSON.stringify([here, mute]);
    d.changed({ on: true, lines: all, unread: all.filter((l) => !l.me && l.seen > read).length, here, mute });
    try {
      d.store?.setItem(KEY, JSON.stringify({ room: d.room, mine, theirs, read }));
    } catch {
      // full, or none: the lines stay in memory
    }
  };
  const sendTo = (id: string) => {
    const from = Math.max(want.get(id) ?? 0, mine.first);
    const l = mine.lines.slice(from - mine.first, from - mine.first + AT_ONCE).map(({ at, x }) => ({ at, x }));
    if (!l.length) return;
    sentAt.set(id, now());
    if (!spoke.has(id) && !owes.has(id)) owes.set(id, now());
    d.send({ t: 'say', e: mine.e, i: from, l }, id);
  };
  const have = (id: string) => {
    const p = theirs.filter((x) => x.who === id).at(-1);
    return d.send({ t: 'have', e: p?.e ?? '', i: p ? end(p) : 0 }, id);
  };

  return {
    say(text: string): boolean {
      const x = tidy(text);
      if (!x || ended) return false;
      // (never before the newest line here: an answer stands under what it answers)
      const last = Math.max(0, ...[mine, ...theirs].map((p) => p.lines.at(-1)?.at ?? 0));
      mine.lines.push({ at: Math.max(d.clock(), last + 1), x, seen: now() });
      cut(mine);
      for (const m of d.members()) sendTo(m.id);
      tell();
      return true;
    },
    heard(m: TalkMsg, from: string) {
      if (ended) return;
      spoke.add(from);
      owes.delete(from);
      if (m.t === 'have') {
        const i = m.e === mine.e ? Math.min(m.i, end(mine)) : 0;
        const more = i > (want.get(from) ?? 0);
        want.set(from, i);
        // (it has some of it, and there is more; or it came back with nothing)
        // (never to somebody who was removed, whatever that device asks)
        if (i < end(mine) && d.members().some((x) => x.id === from) && (more || !sentAt.has(from) || m.e !== mine.e)) sendTo(from);
        return tell();
      }
      let p = theirs.find((x) => x.who === from && x.e === m.e);
      if (!p) {
        theirs.push((p = { who: from, name: '', e: m.e, first: m.i, lines: [] }));
        if (theirs.length > BOOKS_MAX) theirs.shift();
      }
      const next = end(p);
      // (a hole: the writer no longer has what is missing when it starts later, so it is taken as it is)
      if (m.i > next) p.lines = [...p.lines], (p.first += m.i - next);
      const seen = now();
      p.lines.push(...m.l.slice(Math.max(0, end(p) - m.i)).map((l) => ({ at: l.at, x: tidy(l.x), seen, raw: true })).filter((l) => l.x));
      p.name = d.members().find((x) => x.id === from)?.name ?? p.name;
      const upTo = m.i + m.l.length;
      if (end(p) < upTo) p.first += upTo - end(p); // (an empty one fell out)
      cut(p);
      d.send({ t: 'have', e: p.e, i: end(p) }, from);
      tell();
    },
    /** Once a second. */
    tick() {
      if (ended) return;
      const here = d.members();
      for (const id of [...greeted]) if (!here.some((m) => m.id === id)) greeted.delete(id);
      for (const id of [...owes.keys()]) if (!here.some((m) => m.id === id)) owes.delete(id);
      // (a name that came after the first lines; it stays when its person leaves)
      let named = false;
      for (const p of theirs) {
        const name = here.find((m) => m.id === p.who)?.name;
        if (name && name !== p.name) (p.name = name), (named = true);
      }
      for (const m of here) {
        if (!greeted.has(m.id) && have(m.id)) greeted.add(m.id);
        if ((want.get(m.id) ?? 0) < end(mine) && now() - (sentAt.get(m.id) ?? -Infinity) >= (muted(m.id) ? MUTE_RESEND_MS : RESEND_MS)) sendTo(m.id);
      }
      if (named || wasHere !== JSON.stringify([here, here.filter((m) => muted(m.id))])) tell();
    },
    /** The chat is open on the screen: what comes is read. */
    look(on: boolean) {
      looking = on;
      if (!ended) tell();
    },
    /** `keep`: another tab or a reload goes on with it. */
    end(keep = false) {
      if (ended) return;
      ended = true;
      if (!keep)
        try {
          d.store?.removeItem(KEY);
        } catch {
          // none
        }
      d.changed(nothing);
    },
    start: tell,
  };
}
export type Talk = ReturnType<typeof createTalk>;

/* ---- what the screens see ---- */
let state = nothing;
let live: Talk | null = null;
const listeners = new Set<() => void>();
export const talk = {
  get: () => state,
  subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  set(s: TalkState) {
    state = s;
    for (const l of [...listeners]) l();
  },
  use(t: Talk | null) {
    live = t;
  },
  say: (text: string) => live?.say(text) ?? false,
  look: (on: boolean) => live?.look(on),
};
export const useTalk = () => useSyncExternalStore(talk.subscribe, talk.get);
