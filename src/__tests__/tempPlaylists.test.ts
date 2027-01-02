import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  PENDING_MS, RECENT_MAX, TEMP_META_KEY, createTempPlaylists, emptyTempState, endCurrent, grow, markSaved, parsePersisted, playingTemp, pushRecent, reconcile, reopenTemp,
  startTemp, type PlayingList, type TempPlaylist, type TempState,
} from '@/collections/tempPlaylists';
import { createCollections } from '@/collections/collections';
import { openLibraryDb } from '@/library/db';
import { ORIGINS } from '@/player/queue';

const temp = (id: string, over: Partial<TempPlaylist> = {}): TempPlaylist => ({
  id, name: `More like ${id}`, label: `More like ${id}`, origin: 'other', kind: 'similar', items: [`${id}|a`, `${id}|b`], createdAt: 1, bound: false, ...over,
});
const ready = (over: Partial<TempState> = {}): TempState => ({ ...emptyTempState(), ready: true, ...over });
const playing = (label: string, keys: string[] = [], over: Partial<PlayingList> = {}): PlayingList => ({ active: true, label, origin: 'other', ended: false, keys: () => keys, ...over });

describe('temporary playlists: pure rules', () => {
  it('start makes it current and pending; the previous current moves to the front of Recent', () => {
    let s = startTemp(ready(), temp('x'), 10).state;
    expect(s.current).toMatchObject({ id: 'x', bound: false, pendingSince: 10 });
    s = reconcile(s, playing('More like x', ['x|a', 'x|b']), 11);
    expect(s.current?.bound).toBe(true);
    s = startTemp(s, temp('y'), 20).state;
    expect(s.current?.id).toBe('y');
    expect(s.recent.map((r) => r.id)).toEqual(['x']);
    expect(s.recent[0]).toMatchObject({ endedAt: 20, endedBy: 'switch' });
  });

  it('every kind of list keeps its origin over a reload (a planned set too), nonsense becomes `other`', () => {
    for (const origin of ORIGINS) expect(parsePersisted({ v: 1, current: temp('x', { origin }), recent: [] })?.current?.origin).toBe(origin);
    expect(ORIGINS).toContain('set');
    expect(parsePersisted({ v: 1, current: { ...temp('x'), origin: 'nonsense' }, recent: [] })?.current?.origin).toBe('other');
  });

  it('the same list again is not duplicated: identical current stays, identical recent comes back', () => {
    let s = startTemp(ready(), temp('x'), 10).state;
    const again = startTemp(s, temp('x2', { name: 'More like x', label: 'More like x', items: ['x|a', 'x|b'] }), 11);
    expect(again.id).toBe('x');
    expect(again.state).toBe(s);
    s = startTemp(s, temp('y'), 12).state; // x -> recent
    const back = startTemp(s, temp('x3', { label: 'More like x', items: ['x|a', 'x|b'] }), 13);
    expect(back.id).toBe('x');
    expect(back.state.current).toMatchObject({ id: 'x', bound: false, endedAt: undefined });
    expect(back.state.recent.map((r) => r.id)).toEqual(['y']);
  });

  it('Recent keeps the newest 20, no duplicates', () => {
    let recent: TempPlaylist[] = [];
    for (let i = 0; i < 25; i++) recent = pushRecent(recent, temp(`t${i}`));
    expect(recent).toHaveLength(RECENT_MAX);
    expect(recent[0].id).toBe('t24');
    expect(recent[19].id).toBe('t5');
    recent = pushRecent(recent, temp('t10'));
    expect(recent).toHaveLength(RECENT_MAX);
    expect(recent.filter((r) => r.id === 't10')).toHaveLength(1);
    expect(recent[0].id).toBe('t10');
  });

  it('a 21st ended playlist pushes the oldest out', () => {
    let s = ready();
    for (let i = 0; i < 22; i++) {
      s = startTemp(s, temp(`t${i}`), i * 10).state;
      s = reconcile(s, playing(`More like t${i}`), i * 10 + 1);
    }
    expect(s.current?.id).toBe('t21');
    expect(s.recent).toHaveLength(20);
    expect(s.recent[0].id).toBe('t20');
    expect(s.recent.at(-1)!.id).toBe('t1'); // t0 dropped off
  });

  it('nothing loaded says nothing (boot, before the queue is restored)', () => {
    const s = reconcile(startTemp(ready(), temp('x'), 0).state, playing('More like x'), 1);
    expect(reconcile(s, playing('This list', [], { active: false }), 2)).toBe(s);
  });

  it('a pending playlist waits for its List while the old one is still on, then gives up after PENDING_MS', () => {
    const s = startTemp(ready(), temp('x'), 1000).state;
    expect(reconcile(s, playing('All songs'), 1000 + PENDING_MS - 1)).toBe(s);
    const gone = reconcile(s, playing('All songs'), 1000 + PENDING_MS + 1);
    expect(gone.current).toBeNull();
    expect(gone.recent.map((r) => r.id)).toEqual(['x']);
  });

  it('ends when the player switches List; changing tabs (no queue change) never ends it', () => {
    let s = reconcile(startTemp(ready(), temp('x'), 0).state, playing('More like x'), 1);
    const same = reconcile(s, playing('More like x', ['x|a', 'x|b']), 5);
    expect(same).toBe(s);
    s = reconcile(s, playing('All songs'), 6);
    expect(s.current).toBeNull();
    expect(s.recent[0]).toMatchObject({ id: 'x', endedBy: 'switch' });
  });

  it('a different origin with the same label is a different List', () => {
    const s = reconcile(startTemp(ready(), temp('x'), 0).state, playing('More like x'), 1);
    expect(reconcile(s, playing('More like x', [], { origin: 'playlist' }), 2).current).toBeNull();
  });

  it('ends when the List finishes; "Play again" brings it back', () => {
    let s = reconcile(startTemp(ready(), temp('x'), 0).state, playing('More like x'), 1);
    s = reconcile(s, playing('More like x', [], { ended: true }), 2);
    expect(s.current).toBeNull();
    expect(s.recent[0]).toMatchObject({ id: 'x', endedBy: 'finished' });
    s = reconcile(s, playing('More like x', ['x|a', 'x|b']), 3);
    expect(s.current).toMatchObject({ id: 'x', bound: true });
    expect(s.recent).toHaveLength(0);
  });

  it('a radio grows as songs join; nothing is removed or reordered', () => {
    let s = startTemp(ready(), temp('r', { label: 'Radio · r', origin: 'radio', kind: 'radio', items: ['seed'] }), 0).state;
    s = reconcile(s, playing('Radio · r', ['seed', 'a', 'b'], { origin: 'radio' }), 1);
    expect(s.current?.items).toEqual(['seed', 'a', 'b']);
    s = reconcile(s, playing('Radio · r', ['seed', 'a', 'b', 'c', 'd'], { origin: 'radio' }), 2);
    expect(s.current?.items).toEqual(['seed', 'a', 'b', 'c', 'd']);
    expect(grow(['a', 'b'], ['b', 'a'])).toEqual(['a', 'b']);
  });

  it('reopen makes a recent one current (playing it from its page)', () => {
    let s = reconcile(startTemp(ready(), temp('x'), 0).state, playing('More like x'), 1);
    s = startTemp(s, temp('y'), 2).state;
    s = reopenTemp(s, 'x', 3);
    expect(s.current).toMatchObject({ id: 'x', bound: false });
    expect(s.recent.map((r) => r.id)).toEqual(['y']);
    expect(reopenTemp(s, 'nope', 4)).toBe(s);
    const gone = { ...s.current!, id: 'old', bound: true, endedAt: 1 }; // (it fell off the end of Recent while the session asked)
    expect(reopenTemp(s, 'old', 5, gone).current).toMatchObject({ id: 'old', bound: false, endedAt: undefined });
  });

  it('saving: the current stays current (marked); a recent one leaves Recent; a saved current is not added to Recent when it ends', () => {
    let s = reconcile(startTemp(ready(), temp('x'), 0).state, playing('More like x'), 1);
    s = startTemp(s, temp('y'), 2).state;
    s = reconcile(s, playing('More like y'), 3);
    s = markSaved(s, 'x', { id: 'p1', name: 'Saved x' });
    expect(s.recent).toHaveLength(0);
    s = markSaved(s, 'y', { id: 'p2', name: 'Saved y' });
    expect(s.current?.savedAs).toEqual({ id: 'p2', name: 'Saved y' });
    expect(playingTemp(s, { active: true, label: 'More like y', origin: 'other' })?.id).toBe('y');
    s = endCurrent(s, 4);
    expect(s.current).toBeNull();
    expect(s.recent).toHaveLength(0);
  });

  it('stored junk becomes a valid state', () => {
    expect(parsePersisted(undefined)).toEqual({ current: null, recent: [] });
    expect(parsePersisted({ current: { id: 3 }, recent: 'x' })).toEqual({ current: null, recent: [] });
    const p = parsePersisted({ current: { id: 'a', name: 'A', items: ['k', 'k', 2], origin: 'weird' }, recent: [{ id: 'a', name: 'dup', items: [] }, { id: 'b', name: 'B', items: ['z'], bound: false }] });
    expect(p.current).toMatchObject({ id: 'a', label: 'A', items: ['k'], origin: 'other', kind: 'other', bound: true });
    expect(p.recent.map((r) => r.id)).toEqual(['b']);
    expect(p.recent[0].bound).toBe(true);
  });
});

describe('temporary playlists: store', () => {
  it('persists current + recent in meta across a reload, and Save makes a normal playlist', async () => {
    const name = `test-temp-${Math.random()}`;
    let t = 1000;
    let n = 0;
    const now = () => (t += 10);
    const cols = createCollections(() => openLibraryDb(name), now);
    await cols.load();
    const mk = () =>
      createTempPlaylists({
        read: async () => (await openLibraryDb(name)).get('meta', TEMP_META_KEY),
        write: async (v) => void (await (await openLibraryDb(name)).put('meta', v, TEMP_META_KEY)),
        createPlaylist: (nm, items) => cols.createPlaylist(nm, items),
        now,
        uid: () => `id${++n}`,
      });
    const a = mk();
    await a.load();
    const seen: number[] = [];
    a.subscribe(() => seen.push(1));
    const x = a.start({ name: 'More like Kumo', kind: 'similar', seedKey: 'kai|kumo|45', items: ['kai|kumo|45', 'b', 'b', 'c'] });
    expect(a.get().current).toMatchObject({ id: x, label: 'More like Kumo', items: ['kai|kumo|45', 'b', 'c'] });
    a.reconcile(playing('More like Kumo'));
    a.start({ name: 'More like Crowns', label: 'Radio · Crowns', origin: 'radio', kind: 'radio', items: ['ida|crowns|40'] });
    a.reconcile(playing('Radio · Crowns', ['ida|crowns|40', 'q'], { origin: 'radio' }));
    expect(seen.length).toBeGreaterThan(0);
    await a.flush();

    const b = mk(); // a reload
    await b.load();
    expect(b.get().current).toMatchObject({ name: 'More like Crowns', items: ['ida|crowns|40', 'q'], bound: true });
    expect(b.get().recent.map((r) => r.id)).toEqual([x]);

    const saved = await b.save(x, '  Night drive ');
    expect(saved?.name).toBe('Night drive');
    expect(cols.get().playlists[0]).toMatchObject({ name: 'Night drive', items: ['kai|kumo|45', 'b', 'c'] });
    expect(b.get().recent).toHaveLength(0);
    // Blank name = the temporary name.
    const cur = b.get().current!.id;
    expect((await b.save(cur, ''))?.name).toBe('More like Crowns');
    await b.flush();
    const c = mk();
    await c.load();
    expect(c.get().current?.savedAs?.name).toBe('More like Crowns');
  });

  it('picker boards: demo lists are shown, never written, never replaced by a later load, and wait for their List', async () => {
    const writes: unknown[] = [];
    const s = createTempPlaylists({ read: async () => ({ current: temp('stored', { bound: true }), recent: [] }), write: async (v) => void writes.push(v), createPlaylist: async (nm) => ({ id: 'p', name: nm }) });
    s.seedDemo({ current: temp('demo', { bound: true }), recent: [temp('r1'), temp('r2')] });
    await s.load();
    expect(s.get().current?.id).toBe('demo');
    s.reconcile(playing('Something else'));
    expect(s.get().current?.id).toBe('demo'); // a board opens over whatever plays
    s.reconcile(playing('More like demo'));
    expect(s.get().current?.bound).toBe(true);
    s.reconcile(playing('Something else'));
    expect(s.get().recent.map((r) => r.id)).toEqual(['demo', 'r1', 'r2']);
    await s.flush();
    expect(writes).toHaveLength(0);
  });

  it('checks wait until loaded; a playlist started before loading is kept', async () => {
    let stored: unknown = { v: 1, current: temp('old', { bound: true }), recent: [] };
    const s = createTempPlaylists({ read: async () => stored, write: async (v) => void (stored = v), createPlaylist: async (nm) => ({ id: 'p', name: nm }), uid: () => 'early' });
    s.reconcile(playing('x'));
    expect(s.get().ready).toBe(false);
    s.start({ name: 'More like Early', kind: 'similar', items: ['e'] });
    await s.load();
    expect(s.get().current?.id).toBe('early');
    expect(s.get().recent.map((r) => r.id)).toEqual(['old']);
  });
});
