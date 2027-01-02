import type { Note } from './note';

/**
 * The notebooks that are kept (M24, 3.1): one small record in the library database's `meta` store, on this device only.
 *   open   sessions that run, by their code: written while they run, so a reload or a crash loses little
 *   done   the last five, newest first, for thirty days
 * Every change is made on what is stored: two tabs can be in two sessions.
 */
const KEY = 'sessionRecap';
export const KEEP = 5;
const KEEP_MS = 30 * 86_400_000;
/** A running note this old has lost its page. */
const LOST_MS = 600_000;
/** The same session within this time is the same evening. */
export const SAME_MS = 3 * 3_600_000;

export type Kept = { v: 1; open: Record<string, Note>; done: Note[] };
const isNote = (x: unknown): x is Note => {
  const n = x as Partial<Note> | null;
  return !!n && n.v === 1 && typeof n.id === 'string' && typeof n.code === 'string' && Number.isFinite(n.from) && Number.isFinite(n.until) && [n.people, n.songs, n.moments, n.games].every(Array.isArray);
};
export function parseKept(raw: unknown): Kept {
  const r = (raw ?? {}) as Partial<Kept>;
  return { v: 1, open: Object.fromEntries(Object.entries(r.open && typeof r.open === 'object' ? r.open : {}).filter(([, n]) => isNote(n))), done: Array.isArray(r.done) ? r.done.filter(isNote) : [] };
}
export const limit = (done: readonly Note[], now: number) => done.filter((n) => now - n.until < KEEP_MS).sort((a, b) => b.until - a.until).slice(0, KEEP);
/** The session is over: its note is kept, or (null) nothing of it stays. */
export function close(k: Kept, code: string, n: Note | null, now: number): Kept {
  const { [code]: _, ...open } = k.open;
  const rest = k.done.filter((x) => (n ? x.id !== n.id : x.code !== code));
  return { v: 1, open, done: limit(n ? [n, ...rest] : rest, now) };
}
/** Notes whose page was closed or crashed become recaps, old ones go. */
export function sweep(k: Kept, now: number, worth: (n: Note) => boolean): Kept {
  const lost = Object.values(k.open).filter((n) => now - n.until > LOST_MS);
  return { v: 1, open: Object.fromEntries(Object.entries(k.open).filter(([, n]) => !lost.includes(n))), done: limit([...lost.filter(worth), ...k.done.filter((x) => !lost.some((l) => l.id === x.id))], now) };
}
/** What this session has already, from before a reload or from a stay a short while ago. */
export function goOn(k: Kept, code: string, now: number): Note | null {
  const n = k.open[code] ?? k.done.find((x) => x.code === code);
  return n && now - n.until < SAME_MS ? n : null;
}

export type Deps = { read: () => Promise<unknown>; update: (change: (raw: unknown) => unknown) => Promise<void> };
const real: Deps = {
  read: async () => (await (await import('@/library/store')).libraryDb()).get('meta', KEY),
  async update(change) {
    const tx = (await (await import('@/library/store')).libraryDb()).transaction('meta', 'readwrite');
    await tx.store.put(change(await tx.store.get(KEY)), KEY);
    await tx.done;
  },
};
export function createRecapStore(d: Deps = real) {
  let done: readonly Note[] = [], work: Promise<unknown> = Promise.resolve();
  const listeners = new Set<() => void>();
  const show = (k: Kept) => ((done = k.done), [...listeners].forEach((l) => l()));
  /** (one after the other; storage that is full or closed is no reason to fail: then there is only what is in memory) */
  const change = (f: (k: Kept) => Kept): Promise<void> => {
    const next = work.then(() => d.update((raw) => { const k = f(parseKept(raw)); show(k); return k; })).catch(() => {});
    work = next;
    return next;
  };
  return {
    list: () => done,
    subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
    load: async () => (await work, show(parseKept(await d.read().catch(() => null)))),
    sweep: (worth: (n: Note) => boolean) => change((k) => sweep(k, Date.now(), worth)),
    goOn: async (code: string) => goOn(parseKept(await d.read().catch(() => null)), code, Date.now()),
    save: (n: Note) => change((k) => ({ ...k, open: { ...k.open, [n.code]: n } })),
    /** "No recap": what was being written is dropped, of one session or of all. */
    forget: (code?: string) => change((k) => ({ ...k, open: Object.fromEntries(Object.entries(k.open).filter(([c]) => code && c !== code)) })),
    close: (code: string, n: Note | null) => change((k) => close(k, code, n, Date.now())),
    remove: (id: string) => change((k) => ({ ...k, done: k.done.filter((n) => n.id !== id) })),
    /** Undo of `remove`. */
    put: (n: Note) => change((k) => ({ ...k, done: limit([n, ...k.done.filter((x) => x.id !== n.id)], Date.now()) })),
    /** (also notes of a page that was closed; a session that runs writes its own again) */
    clear: () => change(() => ({ v: 1, open: {}, done: [] })),
  };
}
export const recapStore = createRecapStore();
