import { describe, expect, it, vi } from 'vitest';
import { rekeyTemps, parsePersisted, type TempPlaylist } from '@/collections/tempPlaylists';
import type { Track } from '@/library/model';
import { weave } from '@/proto/SortKey';
import { createPersist, LARGE_CHARS } from '@/together/library/persist';
import { LibUpSchema, type LibRow } from '@/together/library/protocol';
import { createGovernor, type GovernorDeps } from '@/together/library/sync';
import { queueMsg, ROUND_MAX, SyncMsgSchema, type QRow } from '@/together/library/timeline';
import type { SessionLibrary } from '@/together/library/attach';

/** 2026-12-27, found by the review of the round before: long queues, and lists that hold songs that are not here. */
const sid = (n: number) => `s${String(n).padStart(19, '0')}`;
const row = (n: number): LibRow => ({ key: `ida lune|pier ${n}|45`, title: `Pier ${n}`, artist: 'Ida Lune', ms: 180_000, src: [{ sid: sid(n), owner: 'host', hash: 'a'.repeat(64), size: 4000, mime: 'audio/ogg', codec: 'opus', snd: { ref: 'snd-owner1', ver: 1 } }] });

describe('the queue as one message', () => {
  it('fits however long it is, with the next round in it', () => {
    for (const n of [2, 160, 180, 300, 500, 1000]) {
      const ord = Array.from({ length: n }, (_, i) => sid(i));
      const next = ord.slice(1).map((s, i): QRow => ({ sid: s, ti: `Pier number ${i}`, ar: 'Ida Lune', ms: 180_000, ow: 'host', h: true }));
      const m = queueMsg('ep01', 4, { ord, i: 0, next, rd: ord.slice(0, ROUND_MAX), nx: n - 1 });
      expect(SyncMsgSchema.safeParse(m).success, `${n} songs`).toBe(true);
      expect(m.next.length + m.more).toBe(n - 1);
      expect(m.nx).toBe(n - 1);
    }
  });
  it('a mix of 500 songs, some of them twice, can be named whole', () => {
    expect(LibUpSchema.safeParse({ t: 'only', v: 1, id: 1, keep: Array.from({ length: 700 }, (_, i) => sid(i)) }).success).toBe(true);
  });
});

describe('the round after this one', () => {
  const gov = (rows: LibRow[]) => {
    const g = createGovernor({
      now: () => 1000, me: () => 'host', members: () => [], rowOf: (s) => rows.find((r) => r.src[0].sid === s) ?? null, publish: () => {}, beat: () => {}, media: () => null,
      knobs: { syncGateMs: 0 }, log: () => {}, epoch: 'ep01', repeat: 'all',
    } as GovernorDeps);
    g.setQueue(rows, 0, true, { fresh: true });
    return g;
  };
  it('what was told is what plays, whatever is skipped until then', () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(i));
    const g = gov(rows);
    const told = g.queueView().rd!;
    for (let n = 0; n < 9; n++) {
      g.request('next');
      expect(g.queueView().rd).toEqual(told);
    }
    g.request('next');
    expect(g.queueView().ord).toEqual(told);
    expect(g.queueView().rd).not.toEqual(told);
  });
  it('Shuffle on a mix longer than one request mixes all of it', () => {
    const rows = Array.from({ length: 700 }, (_, i) => row(i));
    const g = gov(rows);
    g.setQueue([rows[650]], 0, true);
    const v = g.queueView();
    expect(v.ord).toHaveLength(700);
    expect(v.i).toBe(0);
    expect(v.ord[0]).toBe(sid(650));
    expect(v.nx).toBe(0);
    expect(v.ord.slice(1, 60)).not.toEqual(rows.slice(0, 59).map((r) => r.src[0].sid));
  });
});

describe('a song taken out and put back (Undo shares it again)', () => {
  it('has its own place again in the rounds after this one; its neighbours too', () => {
    const rows = Array.from({ length: 8 }, (_, i) => row(i));
    const g = createGovernor({ now: () => 1000, me: () => 'host', members: () => [], rowOf: (s) => rows.find((r) => r.src[0].sid === s) ?? null, publish: () => {}, beat: () => {}, media: () => null, knobs: { syncGateMs: 0 }, log: () => {}, epoch: 'ep01', repeat: 'all' } as GovernorDeps);
    g.setQueue(rows, 0, undefined, { fresh: true });
    g.editQueue('next', [sid(5)]);
    g.editQueue('out', [sid(5), sid(6), sid(2)]);
    const again = (n: number) => ({ ...rows[n], src: [{ ...rows[n].src[0], sid: `again-000000000000${n}` }] });
    g.reconcile([rows[0], rows[1], rows[3], rows[4], rows[7], again(5), again(6), again(2)]);
    expect(g.queueView().rd!.map((s) => Number(s.slice(-2).replace('s', '')))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });
});

describe('songs that are not here keep their place', () => {
  it('a drag moves only what is shown', () => {
    expect(weave(['a', 'x', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['c', 'a', 'x', 'b']);
    expect(weave(['x', 'a', 'y', 'z', 'b'], ['b', 'a'])).toEqual(['x', 'b', 'a', 'y', 'z']);
    expect(weave(['a', 'b'], ['b', 'a'])).toEqual(['b', 'a']);
  });
  it('a temporary list learns the new key of a downloaded song, and stays where it was', () => {
    const t = (id: string, items: string[]): TempPlaylist => ({ id, name: id, label: id, origin: 'other', kind: 'chat', items, createdAt: 1, bound: true, endedAt: 2, endedBy: 'switch' });
    const was = { v: 1, current: null, recent: [t('one', ['a']), t('two', ['b', 'old', 'c'])], tabs: { me: { at: 1, current: t('three', ['old', 'new']) } } };
    const now = rekeyTemps(was, new Map([['old', 'new']]));
    expect(now.recent.map((r) => [r.id, r.items])).toEqual([['one', ['a']], ['two', ['b', 'new', 'c']]]);
    expect(parsePersisted(now, ['me']).current!.items).toEqual(['new']);
  });
});

it('what does not fit into the tab storage is saved without its largest part', () => {
  const m = new Map<string, string>();
  const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { if (v.length > 200) throw new DOMException('full', 'QuotaExceededError'); m.set(k, v); }, removeItem: (k: string) => void m.delete(k) };
  const p = createPersist({ code: () => 'ABCD', store });
  const of = (sound: string) => ({ snd: { ref: 'snd-1', ver: 1 }, sound, items: [] });
  p.write('mine', () => of('x'.repeat(500)), () => of('small'));
  p.flush();
  expect(p.read('mine')?.sound).toBe('small');
  // A very large record is saved small although it would fit: the queue and the list share the same storage.
  const wide = createPersist({ code: () => 'ABCD', store: { ...store, setItem: (k: string, v: string) => void m.set(k, v) } });
  wide.write('mine', () => of('x'.repeat(LARGE_CHARS)), () => of('small'));
  wide.flush();
  expect(wide.read('mine')?.sound).toBe('small');
});

/* The queue history while a session runs (leftover.ts). */
vi.mock('@/library/store', async () => {
  const meta = new Map<string, unknown>();
  const st = { get: async (k: string) => meta.get(k), put: async (v: unknown, k: string) => void meta.set(k, structuredClone(v)) };
  return { libraryDb: async () => ({ get: async (_: string, k: string) => meta.get(k), transaction: () => ({ store: st, done: Promise.resolve() }) }), libraryStore: { get: () => ({ tracks: [] as Track[], folders: [] }) }, library: {} };
});
describe('a session that is left and joined again', () => {
  const lib = (ns: number[], more: Record<string, unknown> = {}) =>
    ({ alive: () => true, queue: () => ({ ord: ns.map(sid), i: 0, next: [] }), list: () => ({ rev: 1, total: ns.length, rows: ns.map(row) }), line: () => null, mode: () => 'remote', people: () => [{ me: false, name: 'Desk' }], nowNext: () => ({}), loadAll: async () => {}, ...more }) as unknown as SessionLibrary;
  const settle = () => new Promise((r) => setTimeout(r, 30));
  it('another mix does not take the place of the first; the same one does', async () => {
    const { watchMix } = await import('@/together/leftover');
    const { queueHistory } = await import('@/collections/queueHistory');
    const ids = () => queueHistory().get().list.map((q) => `${q.id} ${q.songs.length}`).sort();
    watchMix('AB12', lib([1, 2, 3, 4]), null);
    await settle();
    expect(ids()).toEqual(['mix:AB12 4']);
    watchMix('AB12', lib([1, 2, 3, 4, 5]), null); // (a reload)
    await settle();
    expect(ids()).toEqual(['mix:AB12 5']);
    watchMix('AB12', lib([11, 12, 13]), null);
    await settle();
    expect(ids()).toEqual(['mix:AB12 5', 'mix:AB12:1 3']);
    // Only the first page of a long mix is here: the whole one that is written down stays.
    watchMix('AB12', lib([11, 12, 13], { list: () => ({ rev: 1, total: 3, rows: [row(11)] }) }), null);
    await settle();
    expect(ids()).toEqual(['mix:AB12 5', 'mix:AB12:1 3']);
  });
});
