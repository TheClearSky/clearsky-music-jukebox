/**
 * A guest's presses and queue edits, on the host: each one counts once, and a press older than a newer one of the same
 * kind is left out (.claude/research/distortions/ANALYSIS.md X1, X6, X22; 2026-12-21).
 *
 * The relay can hand a message over twice, or again to a host page that reloaded (it re-reads its last seconds), and a
 * message can overtake an older one when the path switches between relay and direct. A guest page stamps each request
 * with its page id `e` and a number that only goes up on that page; the host keeps, per guest page, the numbers it
 * applied lately and the newest number of each kind. That makes a repeat do nothing, and "the newest press of a kind
 * wins" (the Lean theorems `dup_ignored` and `lww_older_ignored`, proofs/Proofs/). An older app sends no `e`: as before.
 */
export type OnceDump = [page: string, ids: number[], top: Record<string, number>][];

const RECENT = 64; // numbers kept per guest page
const PAGES = 32; // guest pages kept (the oldest goes first)

export function createOnce(saved?: unknown) {
  const pages = new Map<string, { ids: number[]; top: Record<string, number> }>();
  if (Array.isArray(saved))
    for (const x of saved.slice(-PAGES)) {
      if (!Array.isArray(x) || typeof x[0] !== 'string' || !Array.isArray(x[1]) || !x[2] || typeof x[2] !== 'object') continue;
      const top = Object.fromEntries(Object.entries(x[2] as Record<string, unknown>).filter((kv): kv is [string, number] => typeof kv[1] === 'number'));
      pages.set(x[0], { ids: x[1].filter((n: unknown): n is number => typeof n === 'number').slice(-RECENT), top });
    }
  return {
    /** True: apply it (it is noted now). False: a copy of one already applied, or older than a newer press of its kind. */
    take(member: string, e: string | undefined, id: number, kind?: string): boolean {
      if (!e) return true;
      const k = `${member}|${e}`;
      let p = pages.get(k);
      if (!p) {
        pages.set(k, (p = { ids: [], top: {} }));
        if (pages.size > PAGES) pages.delete(pages.keys().next().value as string);
      }
      if (p.ids.includes(id)) return false;
      p.ids.push(id);
      if (p.ids.length > RECENT) p.ids.shift();
      if (kind === undefined) return true;
      if ((p.top[kind] ?? -1) > id) return false;
      p.top[kind] = id;
      return true;
    },
    /** The newest number of a kind that this guest page sent and that counted (-1: none). */
    newest: (member: string, e: string | undefined, kind: string): number => (e ? (pages.get(`${member}|${e}`)?.top[kind] ?? -1) : -1),
    /** A press of another kind that says the same as this one too (a Next plays): an older press of this kind that comes later is left out. */
    note(member: string, e: string | undefined, id: number, kind: string) {
      const p = e ? pages.get(`${member}|${e}`) : undefined;
      if (p && (p.top[kind] ?? -1) < id) p.top[kind] = id;
    },
    /** For a reload of the host page (it comes back with what was applied). */
    dump: (): OnceDump => [...pages].map(([k, p]) => [k, [...p.ids], { ...p.top }]),
  };
}

/** Which presses are "the newest wins" among themselves: play/pause, seek, shuffle, repeat, Catchy mode. Next, previous and the
 *  queue edits each count once, in the order they come. */
export function kindOf(op: string): string | undefined {
  if (op === 'play' || op === 'pause' || op === 'toggle') return 'play';
  if (op === 'seek' || op === 'shuffle' || op === 'repeat' || op === 'catchy') return op;
  return undefined;
}

/** This page's id for its requests (a reload is a new page). */
export function pageId(): string {
  const a = new Uint8Array(8);
  crypto.getRandomValues(a);
  return [...a].map((x) => 'abcdefghijklmnopqrstuvwxyz0123456789'[x % 36]).join('');
}
