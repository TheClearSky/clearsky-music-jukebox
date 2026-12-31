import { z } from 'zod';

/**
 * Everybody has everybody's debug log (2027-01-01: "transfer logs from all devices always, so I have logs from everyone").
 * A phone that dropped out cannot be asked any more, so nothing waits for the button: every device sends its new lines to
 * the others every SEND_MS, packed, and each keeps what it got (in memory, until its page closes). "Copy debug log" asks
 * once more for the newest lines and copies everything together.
 *
 *   any -> member   { t: 'log', e, i, w?, m?, h, z }   lines i, i+1, ... of page `e`, and its header as it is now
 *   any -> member   { t: 'ask', e?, i? }           "send me yours now" (from line i on, of page e)
 *
 * The lines leave as clean as the copied log is: no song names, no full addresses, no relay password (session.ts `clean`).
 */
export const LOG_CHANNEL = 'jb.log';
export const SEND_MS = 30_000;
/** What one message may carry (the relays carry 64 KiB). */
const PACKED_MAX = 24_000;
const LINES_AT_ONCE = 250;
export const KEEP_LINES = 2400;
/** Pages of one device that are kept (a phone's reload starts a new one). */
const KEEP_PAGES = 3;
const KEEP_DEVICES = 12;
const UNPACKED_MAX = 600_000;

export const LogMsgSchema = z.union([
  z.object({
    t: z.literal('log'),
    e: z.string().regex(/^[a-z0-9]{4,16}$/),
    i: z.number().int().min(0).max(1e9),
    /** The lines before `i` are gone there. */
    w: z.literal(true).optional(),
    /** More follows at once. */
    m: z.literal(true).optional(),
    h: z.string().max(3000),
    z: z.string().max(PACKED_MAX),
  }),
  z.object({ t: z.literal('ask'), e: z.string().max(16).optional(), i: z.number().int().min(0).max(1e9).optional() }),
]);
export type LogMsg = z.infer<typeof LogMsgSchema>;

/** This page's lines with their numbers, the last KEEP_LINES. */
export function createJournal(max = KEEP_LINES) {
  const lines: string[] = [];
  let first = 0;
  return {
    add(line: string) {
      lines.push(line);
      if (lines.length > max) first += lines.splice(0, lines.length - max).length;
    },
    from: (i: number, n = LINES_AT_ONCE) => {
      const at = Math.max(i, first);
      return { at, lines: lines.slice(at - first, at - first + n) };
    },
    end: () => first + lines.length,
  };
}

const b64 = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
};
/** 'g' + gzip, or 't' + the text where the browser cannot pack. */
export async function pack(text: string): Promise<string> {
  const raw = new TextEncoder().encode(text);
  if (typeof CompressionStream === 'undefined') return `t${b64(raw)}`;
  const out = new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip')));
  return `g${b64(new Uint8Array(await out.arrayBuffer()))}`;
}
export async function unpack(z: string): Promise<string | null> {
  try {
    const raw = Uint8Array.from(atob(z.slice(1)), (c) => c.charCodeAt(0));
    if (z[0] === 't') return new TextDecoder().decode(raw);
    if (z[0] !== 'g' || typeof DecompressionStream === 'undefined') return null;
    const r = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for (let n = 0; ; ) {
      const { done, value } = await r.read();
      if (done) return await new Blob(parts).text();
      if ((n += value.byteLength) > UNPACKED_MAX) return void r.cancel(), null; // (nobody's log is that long)
      parts.push(value as Uint8Array<ArrayBuffer>);
    }
  } catch {
    return null;
  }
}

type Page = { e: string; head: string; lines: string[]; next: number; at: number };

export function createLogShare(d: {
  page: string;
  journal: Pick<ReturnType<typeof createJournal>, 'from' | 'end'>;
  head: () => string;
  clean: (text: string) => string;
  members: () => string[];
  send: (m: LogMsg, to: string) => boolean;
  now?: () => number;
}) {
  const now = d.now ?? Date.now;
  /** The next line each member gets. */
  const sent = new Map<string, number>();
  const got = new Map<string, Page[]>();
  const busy = new Set<string>();
  const askedAt = new Map<string, number>();
  const waiting = new Set<() => void>();
  /** One after the other: unpacking takes a moment, a longer one longer. */
  let line: Promise<unknown> = Promise.resolve();
  let answers = new Set<string>();
  let ended = false;

  async function sendTo(id: string) {
    if (busy.has(id)) return;
    busy.add(id);
    try {
      for (let n = LINES_AT_ONCE; !ended; ) {
        const want = sent.get(id) ?? 0;
        const { at, lines } = d.journal.from(want, n);
        const z = await pack(d.clean(lines.join('\n')));
        if (z.length > PACKED_MAX && n > 1) {
          n = Math.floor(n / 2);
          continue;
        }
        const i = at + lines.length;
        if (z.length <= PACKED_MAX && !d.send({ t: 'log', e: d.page, i: at, ...(at > want ? { w: true as const } : {}), ...(i < d.journal.end() ? { m: true as const } : {}), h: d.clean(d.head()).slice(0, 3000), z }, id)) return;
        // (asked for again from an earlier line meanwhile: that one counts)
        if ((sent.get(id) ?? 0) === want) sent.set(id, i);
        if ((sent.get(id) ?? 0) >= d.journal.end()) return;
      }
    } finally {
      busy.delete(id);
    }
  }
  const ask = (id: string) => {
    const p = got.get(id)?.at(-1);
    askedAt.set(id, now());
    return d.send({ t: 'ask', ...(p ? { e: p.e, i: p.next } : {}) }, id);
  };

  async function take(m: LogMsg, from: string) {
    if (ended) return;
    if (m.t === 'ask') {
      // (what it says it has: a message to it was lost, or its page is new)
      sent.set(from, m.e === d.page ? (m.i ?? 0) : 0);
      return void sendTo(from);
    }
    const text = await unpack(m.z);
    if (text === null || ended) return;
    const pages = got.get(from) ?? [];
    let p = pages.find((x) => x.e === m.e);
    if (!p) {
      if (!got.has(from) && got.size >= KEEP_DEVICES) got.delete(got.keys().next().value!);
      pages.push((p = { e: m.e, head: '', lines: [], next: 0, at: 0 }));
      if (pages.length > KEEP_PAGES) pages.shift();
      got.set(from, pages);
    }
    const lines = text ? text.split('\n') : [];
    if (m.i > p.next && !m.w) {
      // Some are missing: ask for them, once in a while.
      if (now() - (askedAt.get(from) ?? -Infinity) > 5000) ask(from);
      return;
    }
    const fresh = lines.slice(Math.max(0, p.next - m.i));
    p.lines.push(...fresh);
    if (p.lines.length > KEEP_LINES) p.lines.splice(0, p.lines.length - KEEP_LINES);
    p.next = Math.max(p.next, m.i + lines.length);
    p.head = m.h;
    p.at = now();
    if (!m.m) answers.add(from);
    waiting.forEach((f) => f());
  }

  return {
    /** Every SEND_MS: the new lines to everyone who is reachable. */
    tick: () => Promise.all(d.members().map(sendTo)),
    heard(m: LogMsg, from: string): Promise<void> {
      const p = line.then(() => take(m, from));
      line = p.catch(() => {});
      return p;
    },
    /** The newest lines from everyone who answers within `ms`. */
    async fresh(ms: number) {
      answers = new Set();
      const from = d.members().filter(ask);
      if (!from.length) return;
      await new Promise<void>((res) => {
        const done = () => (clearTimeout(t), waiting.delete(look), res());
        const look = () => void (from.every((id) => answers.has(id)) && done());
        const t = setTimeout(done, ms);
        waiting.add(look);
      });
    },
    count: () => got.size,
    text(): string {
      return [...got].flatMap(([id, pages]) => pages.map((p, k) => `\n===== device ${id.slice(0, 6)}${pages.length > 1 ? `, page ${k + 1} of ${pages.length}` : ''} (last heard ${Math.round((now() - p.at) / 1000)} s ago) =====\n${p.head}\n\n${p.next > p.lines.length ? `(${p.next - p.lines.length} lines are gone)\n` : ''}${p.lines.join('\n')}\n`)).join('');
    },
    end() {
      ended = true;
    },
  };
}
export type LogShare = ReturnType<typeof createLogShare>;
