import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { LibRow, LibSource } from '@/together/library/protocol';
import { adderOf, sessionTrackOf } from '@/together/library/remotePlay';
import { byWords } from '@/together/library/sessionRows';
import { actionOfOp, createGovernor, rowWithSource, type GovernorDeps } from '@/together/library/sync';
import { QROW_CHARS, queueMsg, SYNC_MAX_CHARS, SyncMsgSchema, type QRow, type Timeline } from '@/together/library/timeline';

/**
 * Release 4, the remote mix (made-up songs and devices only): the remote queue as everyone sees it, the changes to it,
 * and "every song has 2 things, who owns it and who added it ... the person who added it decides effects".
 */
const src = (sid: string, owner: string, by?: string): LibSource => ({ sid, owner, hash: 'a'.repeat(64), size: 4, mime: 'audio/mpeg', codec: 'mp3', container: 'mpeg', snd: { ref: `snd-${owner}`, ver: 1 }, ...(by ? { by } : {}) });
const row = (title: string, s: LibSource): LibRow => ({ key: `kestrel vane|${title.toLowerCase()}|45`, title, artist: 'Kestrel Vane', ms: 180_000, src: [s] });
const rows = ['s0001', 's0002', 's0003', 's0004'].map((sid, i) => row(`Song ${i + 1}`, src(sid, i === 3 ? 'maya' : 'host', i === 2 ? 'maya' : undefined)));

function rig(p: Partial<GovernorDeps> = {}) {
  const sent: Timeline[] = [];
  const o = { queued: 0 };
  const g = createGovernor({
    now: () => 1000, me: () => 'host', members: () => [], rowOf: (sid: string) => rowWithSource(rows, sid), publish: (t: Timeline) => void sent.push(t), beat: (t: Timeline) => void sent.push(t),
    media: () => null, queued: () => void o.queued++, knobs: {}, log: () => {}, epoch: 'ep01', ...p,
  } as unknown as GovernorDeps);
  const v = () => { const q = g.queueView(); return q.next.map((x) => x.sid); };
  return { g, sent, o, v, now: () => g.timeline().row?.src[0] };
}

describe('the remote queue', () => {
  it('shows what waits after the playing song', () => {
    const r = rig();
    r.g.setQueue(rows, 1);
    expect(r.v()).toEqual(['s0003', 's0004']);
    expect(r.g.queueView().next[0]).toMatchObject({ ti: 'Song 3', ar: 'Kestrel Vane', ow: 'host', by: 'maya' });
    expect(r.o.queued).toBeGreaterThan(0);
  });
  it('with nothing on, a queued song starts for everyone; the next ones wait behind it', () => {
    const r = rig();
    r.g.enqueue([rows[0]], 'next', 'maya');
    expect([r.now()?.sid, r.g.timeline().phase]).toEqual(['s0001', 'gate']);
    r.g.enqueue([rows[1]], 'end', 'host');
    r.g.enqueue([rows[2]], 'next', 'host');
    expect(r.v()).toEqual(['s0003', 's0002']); // (s0002 was only added to the end)
    expect(r.g.queueView().next.map((x) => !!x.h)).toEqual([true, false]);
  });
  it('a list goes in piece by piece; what was queued by hand stays in front; a song already there is not doubled', () => {
    const r = rig();
    r.g.setQueue([rows[0]], 0);
    r.g.enqueue([rows[3]], 'next', 'maya');
    r.g.reconcile([rows[0], rows[3], rows[1]]);
    r.g.reconcile(rows);
    expect(r.v()).toEqual(['s0004', 's0002', 's0003']);
    expect(r.g.timeline().n).toBe(4);
  });
  it('next / out / clear change only what waits', () => {
    const r = rig();
    r.g.setQueue(rows, 0);
    expect(r.g.editQueue('next', ['s0004'])).toBe(true);
    expect(r.v()).toEqual(['s0004', 's0002', 's0003']);
    expect(r.g.editQueue('out', ['s0002'])).toBe(true);
    expect(r.v()).toEqual(['s0004', 's0003']);
    expect(r.g.editQueue('out', ['s0001'])).toBe(false); // it plays: not a waiting song
    expect(r.g.editQueue('next', ['nope0'])).toBe(false);
    expect(r.g.editQueue('clear')).toBe(true);
    expect(r.v()).toEqual([]);
    expect(r.now()?.sid).toBe('s0001');
  });
  it('now plays the song at once and the others keep waiting', () => {
    const r = rig();
    r.g.setQueue(rows, 0);
    r.g.editQueue('now', ['s0003']);
    expect(r.now()?.sid).toBe('s0003');
    expect(r.v()).toEqual(['s0002', 's0004']);
  });
  // 2026-12-24: songs queued with Play next are their own part of the queue, and songs can be dragged in and between both.
  const parts = (r: ReturnType<typeof rig>) => r.g.queueView().next.map((x) => (x.h ? '+' : '') + x.sid);
  it('says which songs were queued by hand', () => {
    const r = rig();
    r.g.setQueue(rows.slice(0, 3), 0);
    r.g.enqueue([rows[3]], 'next', 'maya');
    expect(parts(r)).toEqual(['+s0004', 's0002', 's0003']);
  });
  it('move: within a part, into Play next, and back into the list', () => {
    const r = rig();
    r.g.setQueue(rows, 0);
    expect(r.g.editQueue('move', ['s0002'], { after: 's0004', next: false })).toBe(true);
    expect(parts(r)).toEqual(['s0003', 's0004', 's0002']);
    r.g.editQueue('move', ['s0002'], { after: null, next: true });
    r.g.editQueue('move', ['s0004'], { after: 's0002', next: true });
    expect(parts(r)).toEqual(['+s0002', '+s0004', 's0003']);
    r.g.editQueue('move', ['s0002'], { after: 's0004', next: true });
    expect(parts(r)).toEqual(['+s0004', '+s0002', 's0003']);
    r.g.editQueue('move', ['s0004'], { after: 's0002', next: false });
    expect(parts(r)).toEqual(['+s0002', 's0004', 's0003']); // (first of the list, not the last of Play next)
    expect(r.now()?.sid).toBe('s0001');
    r.g.request('next');
    expect(r.now()?.sid).toBe('s0002');
  });
  it('move: a song that is gone, plays, or was to go behind one that is gone changes nothing', () => {
    const r = rig();
    r.g.setQueue(rows, 0);
    const before = parts(r);
    expect(r.g.editQueue('move', ['s0001'], { after: null, next: true })).toBe(false);
    expect(r.g.editQueue('move', ['nope0'], { after: null, next: true })).toBe(false);
    expect(r.g.editQueue('move', ['s0002'], { after: 'nope0', next: true })).toBe(false);
    expect(r.g.editQueue('move', ['s0002'], { after: 's0002', next: false })).toBe(false);
    expect(parts(r)).toEqual(before);
  });
  it('move: a song put back into the list keeps its new place when shuffle goes on and off', () => {
    const r = rig();
    r.g.setQueue(rows.slice(0, 3), 0);
    r.g.enqueue([rows[3]], 'next', 'maya');
    r.g.editQueue('move', ['s0004'], { after: 's0002', next: false });
    r.g.setModes({ shuffle: true });
    r.g.setModes({ shuffle: false });
    expect(parts(r)).toEqual(['s0002', 's0004', 's0003']);
  });
  it('a guest’s move is a message every device can read, and needs the Reorder permission', () => {
    expect(SyncMsgSchema.safeParse({ t: 'ctl', v: 1, id: 1, op: 'qmove', sids: ['s0002', 's0004'], after: 's0003', on: true }).success).toBe(true);
    expect(actionOfOp('qmove')).toBe('move');
  });
  it('needs the same permissions as the own queue', () => {
    expect(['qnow', 'qnext', 'qout', 'qclear'].map((x) => actionOfOp(x as 'qnow'))).toEqual(['now', 'next', 'remove', 'clear']);
  });
  it('a long queue fits one message; the rest is counted', () => {
    const many: QRow[] = Array.from({ length: 200 }, (_, i) => ({ sid: `sid-${i}-${'x'.repeat(20)}`, ti: 'T'.repeat(QROW_CHARS), ar: 'A'.repeat(QROW_CHARS), ms: 1, ow: 'host' }));
    const m = queueMsg('ep01', 3, { ord: many.map((x) => x.sid), i: 0, next: [...many, ...many.slice(0, 5)] });
    expect(JSON.stringify(m).length).toBeLessThanOrEqual(SYNC_MAX_CHARS);
    expect(m.next.length + m.more).toBe(205);
    expect(SyncMsgSchema.safeParse(m).success).toBe(true);
  });
});

/* 2026-12-26: "remote playlist and queue are the same thing": one queue, with the rules of player/line.ts. */
describe('the remote mix is the remote queue', () => {
  const ord = (r: ReturnType<typeof rig>) => { const q = r.g.queueView(); return q.ord.map((s, i) => (i === q.i ? '>' : '') + s.slice(-1)).join(' '); };
  it('says every song: the previous ones, the playing one, what comes', () => {
    const r = rig();
    r.g.setQueue(rows, 0);
    r.g.request('next');
    r.g.request('next');
    expect(ord(r)).toBe('1 2 >3 4');
    r.g.request('prev');
    expect(ord(r)).toBe('1 >2 3 4');
  });
  it('a song that comes into the library goes to the end, and starts nothing; one that goes out leaves; the playing one when it is over', () => {
    const r = rig();
    r.g.reconcile(rows.slice(0, 2));
    expect([ord(r), r.g.timeline().phase]).toEqual(['1 2', 'idle']);
    r.g.request('play');
    r.g.reconcile(rows);
    expect(ord(r)).toBe('>1 2 3 4');
    r.g.reconcile(rows.slice(2));
    expect(ord(r)).toBe('>1 3 4');
    r.g.request('next');
    r.g.reconcile(rows.slice(2));
    expect(ord(r)).toBe('>3 4');
  });
  it('the owner’s copy went and somebody else has the same song: it keeps its place', () => {
    const r = rig();
    r.g.setQueue(rows, 0);
    r.g.reconcile([rows[0], { ...rows[1], src: [{ ...rows[1].src[0], sid: 's0009' }] }, rows[2], rows[3]]);
    expect(ord(r)).toBe('>1 9 3 4');
  });
  it('taking songs out, or clearing, says which ones went (they leave the library too)', () => {
    const out: string[][] = [];
    const r = rig({ removed: (s) => void out.push(s) });
    r.g.setQueue(rows, 0);
    r.g.editQueue('out', ['s0002', 's0001', 's0004']);
    r.g.editQueue('clear');
    expect([out, ord(r)]).toEqual([[['s0002', 's0004'], ['s0003']], '>1']);
  });
  it('several songs move together, in the order they wait', () => {
    const r = rig();
    r.g.setQueue(rows, 0);
    r.g.editQueue('move', ['s0004', 's0003'], { after: null, next: true });
    expect([ord(r), r.g.queueView().next.map((x) => !!x.h)]).toEqual(['>1 3 4 2', [true, true, false]]);
  });
  it('a tap in the list goes there and the order stays; Play now keeps the others waiting', () => {
    const a = rig();
    a.g.setQueue(rows, 0);
    a.g.editQueue('go', ['s0003']);
    expect(ord(a)).toBe('1 2 >3 4');
    const b = rig();
    b.g.setQueue(rows, 0);
    b.g.editQueue('now', ['s0003']);
    expect(ord(b)).toBe('1 >3 2 4');
  });
  it('part of the mix played: nothing leaves the queue; `fresh`: these are the whole queue', () => {
    const r = rig();
    r.g.setQueue(rows, 0);
    r.g.setQueue([rows[2], rows[3]], 0);
    expect(ord(r)).toBe('1 >3 4 2');
    r.g.setQueue([rows[1], rows[2]], 1, false, { fresh: true });
    expect(ord(r)).toBe('2 >3');
  });
  it('an import that is complete puts the order right and the song plays on', () => {
    const r = rig();
    r.g.setQueue([rows[2]], 0, false, { fresh: true });
    r.g.reconcile([rows[2], rows[0], rows[1], rows[3]]);
    const seq = r.g.timeline().seq;
    r.g.setQueue(rows, 2, false, { fresh: true, keep: true });
    expect([ord(r), r.g.timeline().seq]).toEqual(['1 2 >3 4', seq]);
    // (somebody chose another song meanwhile: it is not interrupted either)
    r.g.setQueue([rows[0], rows[1]], 0, false, { fresh: true, keep: true });
    expect([ord(r), r.g.timeline().seq]).toEqual(['>3 1 2', seq]);
  });
  it('added songs play in every round, once', () => {
    const r = rig({ repeat: 'all' });
    r.g.setQueue(rows.slice(0, 2), 0);
    r.g.enqueue([rows[2]], 'end');
    r.g.enqueue([rows[0]], 'end'); // (it plays now: nothing changes)
    const heard: string[] = [];
    for (let i = 0; i < 7; i++) (heard.push(r.now()!.sid.slice(-1)), r.g.request('next'));
    expect(heard.join('')).toBe('1231231');
  });
  it('shuffle off part way: the next round is in order again', () => {
    const r = rig({ repeat: 'all' });
    r.g.setQueue(rows, 0);
    r.g.setModes({ shuffle: true });
    r.g.request('next');
    r.g.setModes({ shuffle: false });
    for (let i = 0; i < 9 && r.g.queueView().i < 3; i++) r.g.request('next');
    r.g.request('next');
    expect(ord(r)).toBe('>1 2 3 4');
  });
  it('a queue with nothing on survives a host reload; one saved by the version before is read', () => {
    const r = rig();
    r.g.reconcile(rows);
    const b = rig();
    expect(b.g.resume(JSON.parse(JSON.stringify(r.g.dump())))).toBe(false); // (nothing plays)
    expect(ord(b)).toBe('1 2 3 4');
    const p = rig();
    p.g.setQueue(rows, 1);
    const { nexts: _, ...old } = p.g.dump();
    const c = rig();
    c.g.resume(JSON.parse(JSON.stringify({ ...old, places: [0, 1, null, 2] })));
    expect(ord(c)).toBe('1 >2 3 4');
  });
});

describe('owner and adder', () => {
  it('a queued song carries who queued it; their effects play', () => {
    const r = rig();
    r.g.setQueue([rows[0]], 0);
    r.g.enqueue([rows[1]], 'next', 'maya'); // the host's song, queued by Maya
    r.g.request('next');
    expect(r.now()).toMatchObject({ sid: 's0002', owner: 'host', by: 'maya' });
    r.g.heartbeat();
    expect(r.now()?.by).toBe('maya');
    const t = sessionTrackOf(r.g.timeline().row!, r.now()!, 'Desk');
    expect(adderOf(t)).toBe('maya');
  });
  it('queued by its own owner: the owner’s, also when somebody else put it in the mix', () => {
    const r = rig();
    r.g.setQueue([rows[0]], 0);
    r.g.enqueue([rows[2]], 'next', 'host'); // in the mix by Maya, queued by the host that owns it
    r.g.request('next');
    expect(r.now()?.by).toBeUndefined();
  });
  it('a song that starts because nothing is on is known by who queued it; played from the mix, by the mix entry', () => {
    const a = rig();
    a.g.enqueue([rows[0]], 'next', 'maya');
    expect(a.sent.filter((t) => t.row).every((t) => t.row!.src[0].by === 'maya')).toBe(true);
    a.g.setQueue([rows[0], rows[2]], 0, undefined, { fresh: true });
    expect(a.now()?.by).toBeUndefined();
    a.g.request('next');
    expect(a.now()?.by).toBe('maya');
  });
  it('survives a host reload', () => {
    const r = rig();
    r.g.setQueue([rows[0]], 0);
    r.g.enqueue([rows[1]], 'next', 'maya');
    const b = rig();
    expect(b.g.resume(JSON.parse(JSON.stringify(r.g.dump())))).toBe(true);
    expect(b.g.queueView().next[0]).toMatchObject({ sid: 's0002', by: 'maya' });
  });
  it('in words', () => {
    const d = { me: 'host', nameOf: (id: string) => ({ maya: 'Maya', host: 'Desk' })[id] ?? '' };
    expect(byWords('host', 'host', d)).toBe('By you');
    expect(byWords('maya', 'maya', d)).toBe('By Maya');
    expect(byWords('host', 'maya', d)).toBe('Yours, added by Maya');
    expect(byWords('maya', 'host', d)).toBe('Maya’s, added by you');
    expect(byWords('gone', 'maya', d)).toBe('someone’s, added by Maya');
  });
});

describe('shuffle and repeat of the remote mix (2026-12-20: "guest doesnt see shuffle and loop settings")', () => {
  const ids = (r: ReturnType<typeof rig>) => r.v();
  it('shuffle reorders only the list songs still to come, and off puts them back in order', () => {
    const r = rig();
    r.g.setQueue(rows.slice(0, 3), 0);
    r.g.enqueue([rows[3]], 'next', 'maya');
    r.g.setModes({ shuffle: true });
    expect(r.now()?.sid).toBe('s0001');
    expect(ids(r)[0]).toBe('s0004'); // queued by hand: it keeps its place
    expect([...ids(r)].sort()).toEqual(['s0002', 's0003', 's0004']);
    expect(r.sent.at(-1)).toMatchObject({ sh: true, rp: 'off' });
    r.g.setModes({ shuffle: false });
    expect(ids(r)).toEqual(['s0004', 's0002', 's0003']);
  });
  it('repeat all starts the list again; off stops', () => {
    const r = rig();
    r.g.setQueue(rows, 3);
    r.g.setModes({ repeat: 'all' });
    r.g.request('next');
    expect(r.now()?.sid).toBe('s0001');
    r.g.setModes({ repeat: 'off' });
    for (let i = 0; i < 4; i++) r.g.request('next');
    expect(r.g.timeline().phase).toBe('idle');
  });
  it('a session starts with the mix on repeat; turned off, a host reload keeps it off', async () => {
    const src = readFileSync('src/together/library/sync.ts', 'utf8');
    expect(src).toMatch(/createGovernor\(\{\s*repeat: 'all'/);
    const r = rig({ repeat: 'all' });
    expect(r.g.modes().repeat).toBe('all');
    r.g.setQueue(rows, 3);
    r.g.request('next');
    expect(r.now()?.sid).toBe('s0001');
    r.g.setModes({ repeat: 'off' });
    const b = rig({ repeat: 'all' });
    b.g.resume(JSON.parse(JSON.stringify(r.g.dump())));
    expect(b.g.modes().repeat).toBe('off');
  });
  it('a list that says its order wins over shuffle; a tapped song plays first and the rest is shuffled', () => {
    const r = rig();
    r.g.setQueue(rows, 0, true);
    expect(r.g.modes().shuffle).toBe(true);
    expect(ids(r)).toEqual(['s0002', 's0003', 's0004']); // (already shuffled by whoever sent it)
    r.g.setQueue(rows, 2, undefined, { fresh: true });
    expect(r.now()?.sid).toBe('s0003');
    expect([...ids(r)].sort()).toEqual(['s0001', 's0002', 's0004']);
    r.g.setQueue(rows, 0, false);
    expect(r.g.modes().shuffle).toBe(false);
  });
  it('survives a host reload', () => {
    const a = rig();
    a.g.setQueue(rows, 0);
    a.g.setModes({ shuffle: true, repeat: 'one' });
    const b = rig();
    expect(b.g.resume(JSON.parse(JSON.stringify(a.g.dump())))).toBe(true);
    expect(b.g.modes()).toEqual({ shuffle: true, repeat: 'one', catchy: 'off' });
    b.g.setModes({ shuffle: false });
    expect(ids(b)).toEqual(['s0002', 's0003', 's0004']);
  });
});
