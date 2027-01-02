import { describe, expect, it, vi } from 'vitest';
import { worth, type Note } from '@/together/recap/note';
import { createWriter, MAX, newNote, sameMe, type Seen } from '@/together/recap/writer';
import { close, createRecapStore, goOn, KEEP, parseKept, sweep } from '@/together/recap/store';
import { buildSession, listed, titleOf } from '@/recap/session/build';

const T0 = Date.parse('2026-06-05T18:00:00');
const P = (id: string, name = id.toUpperCase()) => ({ id, name });
type Song = { sid: string; by: string; ms?: number; a?: string; out?: number; from?: number };
/** A device that looks once a second. */
function device(role: Note['role'] = 'host', me = 'me', code = 'ROOM') {
  let now = T0;
  const w = createWriter(newNote(code, role, me, now));
  const look = (people: Seen['people'], s: Song | null, pos = 0, playing = true) =>
    w.look({ people, line: s && { sid: s.sid, k: `key ${s.sid}`, t: `Song ${s.sid}`, a: s.a ?? `Band ${s.sid}`, ms: s.ms ?? 200_000, by: s.by, byName: s.by.toUpperCase(), playing, pos, out: s.out } }, now);
  return {
    w, note: w.note, look,
    skip: (ms: number) => void (now += ms),
    play(people: Seen['people'], s: Song, secs: number, from = s.from ?? 0) {
      for (let i = 0; i <= secs; i++) (look(people, s, from + i), (now += 1000));
    },
  };
}
const both = [P('me'), P('mia')];

describe('the notebook', () => {
  it('songs in order with who added them, the time together, and a name that stays when its person left', () => {
    const d = device();
    d.play([P('me')], { sid: 'a', by: 'me' }, 60);
    expect(d.note.together).toBe(0);
    d.play(both, { sid: 'b', by: 'mia' }, 100);
    d.play([P('me')], { sid: 'b', by: 'mia' }, 90, 101);
    expect(d.note.songs.map((s) => [s.sid, s.by, Math.round(s.played / 1000)])).toEqual([['a', 'me', 60], ['b', 'mia', 191]]);
    expect(Math.round(d.note.together / 1000)).toBe(101);
    expect(d.note.people.find((p) => p.id === 'mia')).toMatchObject({ name: 'MIA' });
  });
  it('a paused song gathers no time, and a page that slept makes none up', () => {
    const d = device();
    d.look(both, { sid: 'a', by: 'me' }, 0);
    d.skip(1000);
    d.look(both, { sid: 'a', by: 'me' }, 1, false);
    d.skip(120_000);
    d.look(both, { sid: 'a', by: 'me' }, 121);
    expect(d.note.songs[0].played).toBe(2000);
    expect(d.note.gaps).toBe(118_000);
  });
  it('cut short: only when it made way early, also against the place Catchy mode gives; never after a hole, never the last one', () => {
    const d = device();
    d.play(both, { sid: 'a', by: 'me' }, 196); // to its end
    d.play(both, { sid: 'b', by: 'me' }, 40); // next was pressed
    d.play(both, { sid: 'c', by: 'me', out: 66, from: 26 }, 38); // its catchy part, whole
    d.play(both, { sid: 'd', by: 'me' }, 2); // passed by
    d.play(both, { sid: 'e', by: 'me' }, 40);
    d.skip(60_000);
    d.play(both, { sid: 'f', by: 'me' }, 40); // the session ends here
    expect(d.note.songs.filter((s) => s.cut).map((s) => s.sid)).toEqual(['b']);
  });
  it('the same song again is another play; a jump back in it is not', () => {
    const d = device();
    d.play(both, { sid: 'a', by: 'me' }, 190);
    d.play(both, { sid: 'a', by: 'me' }, 60);
    expect(d.note.songs).toHaveLength(2);
    d.play(both, { sid: 'a', by: 'me' }, 20, 30);
    expect(d.note.songs).toHaveLength(2);
  });
  it('goes on after a reload in the same play, and does not call it cut short', () => {
    const d = device();
    d.play(both, { sid: 'a', by: 'me' }, 50);
    const w = createWriter(structuredClone(d.note));
    const line = { sid: 'a', k: 'key a', t: 'Song a', a: 'x', ms: 200_000, by: 'me', byName: '', playing: true, pos: 60 };
    w.look({ people: both, line }, T0 + 60_000);
    expect(w.note.songs).toHaveLength(1);
    const other = createWriter(structuredClone(d.note));
    other.look({ people: both, line: { ...line, sid: 'b', k: 'key b' } }, T0 + 60_000);
    expect(other.note.songs.map((s) => !!s.cut)).toEqual([false, false]);
  });
  it('back with a new id, this person is still one person', () => {
    const d = device();
    d.play(both, { sid: 'a', by: 'me' }, 20);
    const r = buildSession(sameMe(d.note, 'new'));
    expect([r.people.length, r.others, r.brought]).toEqual([2, ['MIA'], [{ name: 'You', n: 1 }]]);
  });
  it('a guest who comes when a song is under way sees "While you were here"; one from the start does not', () => {
    const late = (role: Note['role'], pos: number) => { const d = device(role); d.look(both, { sid: 'a', by: 'mia' }, pos); return !!d.note.late; };
    expect([late('guest', 90), late('guest', 3), late('host', 90)]).toEqual([true, false, false]);
  });
  it('one who comes in the first seconds of a later song is late too; one who waits for the first song is not', () => {
    const at = (pos: number, place: number, wait = 0) => {
      const d = device('guest');
      for (let i = 0; i < wait; i++) (d.look(both, null), d.skip(1000));
      d.w.look({ people: both, line: { sid: 'a', k: 'a', t: 'Song a', a: 'x', ms: 200_000, by: 'mia', byName: 'MIA', playing: true, pos, at: place } }, T0 + wait * 1000);
      return !!d.note.late;
    };
    // (the fourth song, second 5; the same when the session's song comes two seconds after the person; the first song)
    expect([at(5, 3), at(5, 3, 2), at(5, 0), at(0, 3, 60)]).toEqual([true, true, false, false]);
    const note = device('guest');
    for (const sid of ['a', 'b', 'c']) note.play(both, { sid, by: 'mia' }, 40);
    const why = (late?: true) => buildSession({ ...note.note, late }).awards.find((x) => x.id === 'open')!.why;
    expect([why(true), why()]).toEqual(['“Song a” was the first song you heard together', '“Song a” started it all']);
  });
  it('another device takes over the song: still one play, and its reactions stay with it', () => {
    const d = device(), at = (sid: string, from: number, secs: number) => { for (let i = 0; i <= secs; i++) (d.w.look({ people: both, line: { sid, k: 'key a', t: 'Song a', a: 'x', ms: 200_000, by: 'mia', byName: '', playing: true, pos: from + i } }, now), (now += 1000)); };
    let now = T0;
    at('one', 0, 90);
    at('two', 91, 105);
    d.w.react({ sid: 'two', sec: 120, from: 'me', what: 'heart', n: 3 });
    expect(d.note.songs.map((s) => [s.sid, s.cut, Math.round(s.played / 1000)])).toEqual([['one', undefined, 196]]);
    expect(buildSession(d.note)).toMatchObject({ again: 0, cut: 0, moments: [{ sec: 120, n: 3 }] });
    // (from its start again: that is another play)
    at('two', 0, 60);
    expect(d.note.songs).toHaveLength(2);
  });
  it('is bounded', () => {
    const d = device();
    for (let i = 0; i < MAX.songs + 20; i++) (d.look(both, { sid: `s${i}`, by: `p${i % 80}` }, 0), d.skip(1000));
    for (let i = 0; i < MAX.moments + 50; i++) d.w.react({ sid: 's1', sec: i * 5, from: 'mia', what: 'heart', n: 1 });
    expect([d.note.songs.length, d.note.more, d.note.people.length, d.note.moments.length]).toEqual([MAX.songs, 20, MAX.people, MAX.moments]);
  });
  it('worth a recap: three songs of half a minute, ten minutes together, somebody else', () => {
    const d = device();
    for (const sid of ['a', 'b']) d.play(both, { sid, by: 'me', ms: 400_000 }, 320);
    expect(worth(d.note)).toBe(false);
    d.play(both, { sid: 'c', by: 'mia' }, 31);
    expect(worth(d.note)).toBe(true);
    expect(worth({ ...d.note, together: 599_000 })).toBe(false);
    const alone = device();
    for (const sid of ['a', 'b', 'c']) alone.play([P('me')], { sid, by: 'me', ms: 400_000 }, 300);
    expect(worth(alone.note)).toBe(false);
  });
});

describe('reactions in the notebook', () => {
  it('five seconds are one moment; who sent them is not written down; the adder does not count for the song', () => {
    const d = device();
    d.play(both, { sid: 'a', by: 'mia' }, 30);
    for (const from of ['me', 'mia', 'mia']) d.w.react({ sid: 'a', sec: 21, from, what: 'heart', n: 2 });
    d.w.react({ sid: 'a', sec: 24.9, from: 'me', what: 'star', n: 1 });
    expect(d.note.moments).toEqual([{ sid: 'a', slot: 4, n: 7, people: 2, others: 1, kinds: { heart: 6, star: 1 } }]);
    expect(JSON.stringify(d.note.moments)).not.toMatch(/"(me|mia)"/);
  });
  it('a most loved moment takes two people, or three reactions when only two were there', () => {
    const d = device();
    d.play(both, { sid: 'a', by: 'mia' }, 60);
    d.w.react({ sid: 'a', sec: 5, from: 'me', what: 'heart', n: 2 });
    expect(buildSession(d.note).moments).toEqual([]);
    d.w.react({ sid: 'a', sec: 6, from: 'me', what: 'heart', n: 1 });
    expect(buildSession(d.note).moments).toMatchObject([{ sec: 5, n: 3 }]);
    d.play([...both, P('jo')], { sid: 'a', by: 'mia' }, 5, 61);
    expect(buildSession(d.note).moments).toEqual([]);
  });
});

describe('what the cards say', () => {
  it('a person who came back with a new id is one person; two of the same name at once are two', () => {
    const d = device();
    d.play(both, { sid: 'a', by: 'mia' }, 60);
    d.play([P('me')], { sid: 'a', by: 'mia' }, 10, 61);
    d.play([P('me'), P('m2', 'MIA')], { sid: 'b', by: 'm2' }, 60);
    d.note.people.find((p) => p.id === 'm2')!.name = 'MIA';
    const r = buildSession(d.note);
    expect(r.people.map((p) => p.name)).toEqual(['ME', 'MIA']);
    expect(r.brought).toEqual([{ name: 'MIA', n: 2 }]);
    const two = device();
    two.play([...both, P('m2', 'MIA')], { sid: 'a', by: 'm2' }, 20);
    expect(buildSession(two.note).people).toHaveLength(3);
  });
  it('songs without a tag are by nobody: no artist is named, none is counted', () => {
    const d = device();
    d.play(both, { sid: 'a', by: 'me', a: 'Unknown artist' }, 190);
    d.play(both, { sid: 'b', by: 'mia', a: 'Unknown artist' }, 190);
    expect(buildSession(d.note)).toMatchObject({ artist: null, songs: [{ a: '' }, { a: '' }], longest: { sid: 'a' } });
    d.play(both, { sid: 'c', by: 'mia' }, 30);
    expect(buildSession(d.note).artist?.name).toBe('Band c');
  });
  it('names itself by the hour and the people', () => {
    const note = newNote('R', 'host', 'me', T0);
    expect(titleOf({ note, others: ['Mia', 'Jo'] })).toBe('An evening with Mia and Jo');
    expect(titleOf({ note, others: ['Mia', 'Jo'] }, false)).toBe('An evening together');
    expect(listed(['A', 'B', 'C', 'D', 'E'])).toBe('A, B and 3 others');
  });
});

describe('what is kept', () => {
  const note = (code: string, until = T0, more: Partial<Note> = {}): Note => ({ ...newNote(code, 'guest', 'me', until - 1000), until, ...more });
  it('five recaps, thirty days', () => {
    let k = parseKept(null);
    for (let i = 0; i < 7; i++) k = close(k, `R${i}`, note(`R${i}`, T0 + i), T0 + 10);
    expect(k.done.map((n) => n.code)).toEqual(['R6', 'R5', 'R4', 'R3', 'R2']);
    expect(k.done).toHaveLength(KEEP);
    expect(sweep(k, T0 + 31 * 86_400_000, () => true).done).toEqual([]);
  });
  it('a removed person keeps nothing of that session', () => {
    const k = close({ v: 1, open: { A: note('A') }, done: [note('A', T0 - 5000), note('B')] }, 'A', null, T0);
    expect(k.open).toEqual({});
    expect(k.done.map((n) => n.code)).toEqual(['B']);
  });
  it('a lost page: its note becomes a recap after ten minutes when it is worth one; a running one stays', () => {
    const was = { v: 1 as const, open: { A: note('A', T0), B: note('B', T0 + 590_000), C: note('C', T0, { talk: 9 }) }, done: [] };
    const k = sweep(was, T0 + 601_000, (n) => n.talk === 9);
    expect(k.done.map((n) => n.code)).toEqual(['C']);
    expect(Object.keys(k.open)).toEqual(['B']);
  });
  it('the same session within three hours goes on, later it is a new one', () => {
    const k = { v: 1 as const, open: {}, done: [note('A')] };
    expect(goOn(k, 'A', T0 + 3_600_000)?.code).toBe('A');
    expect(goOn(k, 'A', T0 + 4 * 3_600_000)).toBeNull();
    expect(goOn(k, 'B', T0)).toBeNull();
  });
  it('"No recap": a note is dropped, and deleting all takes those of closed pages too', async () => {
    let raw: unknown = { v: 1, open: { A: note('A'), B: note('B') }, done: [note('C', Date.now())] };
    const s = createRecapStore({ read: async () => raw, update: async (f) => void (raw = f(raw)) }), kept = () => { const k = parseKept(raw); return [Object.keys(k.open), k.done.map((n) => n.code)]; };
    await s.forget('A');
    expect(kept()).toEqual([['B'], ['C']]);
    await s.forget();
    expect(kept()).toEqual([[], ['C']]);
    await s.save(note('B'));
    await s.clear();
    expect(kept()).toEqual([[], []]);
  });
  it('damaged storage reads as empty; storage that fails is no error', async () => {
    expect(parseKept({ open: [1, { v: 1 }], done: 'x' })).toEqual({ v: 1, open: {}, done: [] });
    const s = createRecapStore({ read: async () => { throw new Error('closed'); }, update: async () => { throw new Error('full'); } });
    await s.save(note('A'));
    await s.load();
    expect(s.list()).toEqual([]);
  });
});

describe('the feed', () => {
  it('takes facts only while a notebook runs, and drops wrong ones', async () => {
    const { recapFeed } = await import('@/together/recap/feed');
    const got = vi.fn(), ok = { kind: 'react' as const, sid: 'a', sec: 3, from: 'x', what: 'heart', n: 2 };
    recapFeed.add(ok);
    recapFeed.use(got);
    recapFeed.add(ok);
    recapFeed.add({ ...ok, n: 21 });
    recapFeed.add({ kind: 'game', game: 'guess', name: 'Guess', at: 1, table: [{ who: 'a', name: 'x'.repeat(41), points: '3' }] });
    recapFeed.use(null);
    recapFeed.add(ok);
    expect(got.mock.calls).toEqual([[ok]]);
  });
});
