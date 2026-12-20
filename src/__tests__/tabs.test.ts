import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTempPlaylists, mergeTemps, settleTabs, type PersistedTemps, type TempPlaylist } from '@/collections/tempPlaylists';

/* Two tabs of the app at once (2026-12-20). */

const temp = (id: string, over: Partial<TempPlaylist> = {}): TempPlaylist => ({ id, name: id, label: id, origin: 'other', kind: 'similar', items: [`${id}-1`], createdAt: 1, bound: true, ...over });
const playing = (label: string) => ({ active: true, label, origin: 'other' as const, ended: false, keys: () => [] });

/** Tabs over one stored record. */
function world() {
  const w = { raw: undefined as unknown, last: undefined as string | undefined, t: 1000, n: 0 };
  const tab = (id: string) =>
    createTempPlaylists({
      read: async () => structuredClone(w.raw),
      write: async () => void expect.fail('a tab with an id never overwrites the record'),
      update: async (change) => void (w.raw = structuredClone(change(structuredClone(w.raw)) ?? w.raw)),
      createPlaylist: async (name) => ({ id: 'p', name }),
      tab: id,
      lastTab: async () => w.last,
      now: () => ++w.t,
      uid: () => `t${++w.n}`,
    });
  return { w, tab };
}

describe('two tabs: temporary playlists', () => {
  it('each tab keeps its own current list, also after a reload; Recent holds what both ended', async () => {
    const { tab } = world();
    const a = tab('A'), b = tab('B');
    await Promise.all([a.load(), b.load()]);
    a.start({ name: 'a one', kind: 'similar', items: ['1'] });
    b.start({ name: 'b one', kind: 'similar', items: ['2'] });
    a.reconcile(playing('a one'));
    b.reconcile(playing('b one'));
    await Promise.all([a.flush(), b.flush()]);
    a.reconcile(playing('All songs'));
    await a.flush();
    b.reconcile(playing('All songs'));
    await b.flush();
    const a2 = tab('A');
    await a2.load();
    expect(a2.get().current).toBeNull();
    expect(a2.get().recent.map((r) => r.name)).toEqual(['b one', 'a one']);
    await a.reread();
    expect(a.get().recent.map((r) => r.name)).toEqual(['b one', 'a one']);
  });

  it('a reload of one tab finds its own list, not the other tab’s; a new tab starts from the last one', async () => {
    const { w, tab } = world();
    const a = tab('A'), b = tab('B');
    await Promise.all([a.load(), b.load()]);
    a.start({ name: 'a one', kind: 'similar', items: ['1'] });
    b.start({ name: 'b one', kind: 'similar', items: ['2'] });
    await Promise.all([a.flush(), b.flush()]);
    const a2 = tab('A');
    await a2.load();
    expect(a2.get().current?.name).toBe('a one');
    w.last = 'B';
    const c = tab('C');
    await c.load();
    expect(c.get().current?.name).toBe('b one');
  });

  it('removing a recent list in one tab removes it in the other; a list the other still plays is left alone there', async () => {
    const { w, tab } = world();
    w.raw = { v: 1, current: null, recent: [temp('x'), temp('y')] } satisfies PersistedTemps;
    const a = tab('A'), b = tab('B');
    await Promise.all([a.load(), b.load()]);
    b.reopen('y');
    await b.flush();
    a.remove('x');
    await a.flush();
    await a.reread();
    await b.reread();
    expect(a.get().recent).toEqual([]);
    expect(b.get().recent).toEqual([]);
    expect(b.get().current?.id).toBe('y');
  });

  it('a change made while the other tab’s is being read is not lost', async () => {
    const { tab } = world();
    const a = tab('A'), b = tab('B');
    await Promise.all([a.load(), b.load()]);
    a.start({ name: 'a one', kind: 'similar', items: ['1'] });
    a.reconcile(playing('a one'));
    const read = b.reread();
    b.start({ name: 'b one', kind: 'similar', items: ['2'] });
    a.reconcile(playing('All songs'));
    await Promise.all([read, a.flush(), b.flush()]);
    await b.reread();
    expect(b.get().current?.name).toBe('b one');
    expect(b.get().recent.map((r) => r.name)).toEqual(['a one']);
  });

  it('a list one tab ended stays in Recent while another tab still plays and grows it', () => {
    const x = temp('x');
    const raw: PersistedTemps = { v: 1, current: null, recent: [{ ...x, endedAt: 5 }], tabs: { A: { at: 1, current: x }, B: { at: 1, current: null } } };
    const out = mergeTemps(raw, { recent: [] }, { current: { ...x, items: ['x-1', 'x-2'] }, recent: [] }, 'A', 9);
    expect(out.recent.map((r) => r.id)).toEqual(['x']);
    expect(out.tabs!.A.current?.items).toHaveLength(2);
    expect(out.tabs!.B).toEqual({ at: 1, current: null });
  });

  it('a closed tab: its list goes to Recent once, its entry is forgotten after a week', () => {
    const raw: PersistedTemps = { v: 1, current: null, recent: [], tabs: { A: { at: 100, current: temp('a') }, B: { at: 100, current: temp('b') }, C: { at: 100, current: temp('b') } } };
    const out = settleTabs(raw, new Set(['B']), 200)!;
    expect(out.recent.map((r) => r.id)).toEqual(['a']); // (b still plays in an open tab)
    expect(Object.keys(out.tabs!)).toEqual(['A', 'B', 'C']);
    expect(settleTabs(out, new Set(['B']), 200)).toBeNull(); // nothing more to do
    expect(Object.keys(settleTabs(out, new Set(['B']), 100 + 8 * 86_400_000)!.tabs!)).toEqual(['B']);
  });
});

/* ---------------- the tab's id ---------------- */

type Fn = () => void;
function page(session: Map<string, string>, locks: Set<string>) {
  const on = new Map<string, Fn[]>();
  const add = (t: string, f: Fn) => void on.set(t, [...(on.get(t) ?? []), f]);
  const doc = { hidden: false, addEventListener: add };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', { addEventListener: add });
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => void session.set(k, v), removeItem: (k: string) => void session.delete(k) });
  vi.stubGlobal('navigator', { locks: { request: (n: string, f: () => unknown) => (locks.add(n), Promise.resolve(f())), query: async () => ({ held: [...locks].map((name) => ({ name })), pending: [] }) } });
  return { doc, fire: (t: string) => on.get(t)?.forEach((f) => f()) };
}
const fresh = async () => (vi.resetModules(), import('@/lib/tab'));

describe('two tabs: the tab id', () => {
  beforeEach(() => vi.unstubAllGlobals());

  it('a reload keeps the id; a duplicated tab gets its own', async () => {
    const session = new Map<string, string>(), locks = new Set<string>();
    let p = page(session, locks);
    const a = (await fresh()).tabId();
    expect(a).not.toBe('');
    const copy = new Map(session); // "Duplicate tab" copies sessionStorage while the page is open
    p.fire('pagehide');
    p = page(session, locks);
    expect((await fresh()).tabId()).toBe(a);
    page(copy, locks);
    const T = await fresh();
    expect(T.tabId()).not.toBe(a);
    expect([...(await T.otherTabs())]).toEqual([a]);
  });

  it('a tab the phone throws away while hidden comes back with its id', async () => {
    const session = new Map<string, string>(), locks = new Set<string>();
    const p = page(session, locks);
    const a = (await fresh()).tabId();
    p.doc.hidden = true;
    p.fire('visibilitychange'); // (no pagehide comes)
    page(session, locks);
    expect((await fresh()).tabId()).toBe(a);
  });

  it('no Web Locks: no ids, and the plain storage names', async () => {
    page(new Map(), new Set());
    vi.stubGlobal('navigator', {});
    const T = await fresh();
    expect([T.tabId(), T.tabKey('resume'), (await T.otherTabs()).size]).toEqual(['', 'resume', 0]);
  });
});
