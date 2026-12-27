import { describe, expect, it } from 'vitest';
import { createQueueHistory, dropSongs, HISTORY_MAX, HISTORY_SONGS, parseHistory, pushQueue, type OldQueue } from '@/collections/queueHistory';
import { isReplaced } from '@/collections/queueHistoryLink';
import { infoFromKey, isMissing, withMissing } from '@/library/missing';
import { freeName } from '@/library/keptSongs';
import { trackKeyOf } from '@/library/identity';
import type { Track } from '@/library/model';
import { addUpNext, clearQueue, emptyQueue, playFrom, removeSongs, setShuffle } from '@/player/queue';
import { goOnAt, isOtherMix, readMix, type MixSong } from '@/together/leftover';
import { mixName } from '@/together/mixName';

const q = (id: string, keys: string[], more: Partial<OldQueue> = {}): OldQueue => ({ id, name: id, kind: 'local', at: 1, i: 0, songs: keys.map((k) => ({ k, t: k.toUpperCase(), a: 'Ida Lune', ms: 1000 })), ...more });
const keys = (x: OldQueue) => x.songs.map((s) => s.k).join('');

describe('queue history', () => {
  it('keeps the newest first and at most the last ones', () => {
    let l: OldQueue[] = [];
    for (let n = 0; n < HISTORY_MAX + 5; n++) l = pushQueue(l, q(`q${n}`, ['a', `s${n}`]));
    expect(l).toHaveLength(HISTORY_MAX);
    expect(l[0].id).toBe(`q${HISTORY_MAX + 4}`);
  });
  it('the same songs again take the old place in the list, not a second one', () => {
    const l = pushQueue(pushQueue(pushQueue([], q('one', ['a', 'b'])), q('two', ['c', 'd'])), q('three', ['b', 'a'], { i: 1 }));
    expect(l.map((x) => [x.id, x.name, keys(x), x.i])).toEqual([['one', 'one', 'ba', 1], ['two', 'two', 'cd', 0]]);
  });
  it('a running session writes one entry, however its queue changes', () => {
    let l = pushQueue([], q('mix:abc', ['a'], { kind: 'remote' }));
    l = pushQueue(l, q('mix:abc', ['a', 'b', 'c'], { kind: 'remote', i: 2 }));
    expect(l).toHaveLength(1);
    expect(l[0].i).toBe(2);
  });
  it('a very long queue is cut around the song it was at', () => {
    const many = Array.from({ length: HISTORY_SONGS + 500 }, (_, i) => `k${i}`);
    const [x] = pushQueue([], q('long', many, { i: 2400 }));
    expect(x.songs).toHaveLength(HISTORY_SONGS);
    expect(x.songs[x.i].k).toBe('k2400');
  });
  it('taking songs out keeps the place, and an empty one goes', () => {
    const l = [q('one', ['a', 'b', 'c', 'd'], { i: 2 })];
    expect(dropSongs(l, 'one', ['a'])[0]).toMatchObject({ i: 1 });
    expect(dropSongs(l, 'one', ['c', 'd'])[0]).toMatchObject({ i: 1 });
    expect(dropSongs(l, 'one', ['a', 'b', 'c', 'd'])).toEqual([]);
  });
  it('broken stored data reads as nothing', () => {
    expect(parseHistory(null)).toEqual([]);
    expect(parseHistory({ list: [null, { id: 1 }, { id: 'x', name: 'x', songs: [{}] }] })).toEqual([]);
  });
  it('two tabs do not write over each other', async () => {
    let stored: unknown = null;
    const d = { read: async () => stored, update: async (f: (x: unknown) => unknown) => void (stored = f(stored)) };
    const [a, b] = [createQueueHistory(d), createQueueHistory(d)];
    await a.push(q('one', ['a', 'b']));
    await b.push(q('two', ['c', 'd'], { at: 2 }));
    await a.load();
    expect(a.get().list.map((x) => x.id)).toEqual(['two', 'one']);
    const was = a.get().list;
    await a.remove('one');
    await a.restore(was.filter((x) => x.id === 'one'));
    expect(a.get().list.map((x) => x.id)).toEqual(['two', 'one']);
  });
});

describe('when a queue counts as replaced', () => {
  const was = playFrom(emptyQueue(), ['a', 'b', 'c'], 0, 1, { label: 'One' });
  it('another list, or a clear', () => {
    expect(isReplaced(was, playFrom(was, ['x', 'y'], 0, 2, { label: 'Two' }))).toBe(true);
    expect(isReplaced(was, clearQueue(was))).toBe(true);
    expect(isReplaced(was, emptyQueue())).toBe(true);
  });
  it('not an edit of the same queue, nor a list that holds all of it', () => {
    expect(isReplaced(was, addUpNext(was, ['x'], true))).toBe(false);
    expect(isReplaced(was, removeSongs(was, ['b']))).toBe(false);
    expect(isReplaced(was, setShuffle(was, true, 3))).toBe(false);
    expect(isReplaced(was, playFrom(was, ['c', 'b', 'a', 'x'], 0, 2, { label: 'Three' }))).toBe(false);
    expect(isReplaced(playFrom(emptyQueue(), ['a'], 0), emptyQueue())).toBe(false); // (one song is no queue)
  });
});

describe('songs that are not here', () => {
  it('stand in their place, with what is known of them', () => {
    const here = new Map([['b', { trackKey: 'b', folderId: 'f', fileKey: 'b.mp3' } as Track]]);
    const { all, missing } = withMissing(['a', 'b', 'a', 'c'], here, { a: { t: 'Paper Lanterns', a: 'Ida Lune', ms: 5000 } });
    expect(all.map((t) => t.trackKey)).toEqual(['a', 'b', 'c']);
    expect(all.map(isMissing)).toEqual([true, false, true]);
    expect(missing[0]).toMatchObject({ title: 'Paper Lanterns', artist: 'Ida Lune', durationMs: 5000 });
  });
  it('an old list without notes still says which song it was', () => {
    expect(infoFromKey(trackKeyOf('Ida Lune', 'Paper Lanterns', 200_000))).toEqual({ t: 'Paper Lanterns', a: 'Ida Lune', ms: 200_000 });
    expect(infoFromKey('')).toEqual({ t: 'Unknown song', a: 'Unknown artist', ms: 0 });
  });
  it('kept files never take each other’s name, and no name breaks the storage', () => {
    expect(freeName('a/b:c?.mp3', new Set())).toBe('a b c .mp3');
    expect(freeName('Song.mp3', new Set(['song.mp3', 'song (2).mp3']))).toBe('Song (3).mp3');
    expect(freeName('', new Set())).toBe('song');
  });
});

describe('the end of a session', () => {
  const s = (key: string): MixSong => ({ key, t: key, a: '', ms: 0, src: [] });
  const mix = ['a', 'b', 'c', 'd'].map(s);
  it('goes on at the same song, else the next one that is here, else the last', () => {
    const at = (i: number, here: string[]) => {
      const r = goOnAt(mix, i, new Set(here));
      return [r.list[r.at]?.key, r.same];
    };
    expect(at(1, ['a', 'b', 'c'])).toEqual(['b', true]);
    expect(at(1, ['a', 'd'])).toEqual(['d', false]);
    expect(at(3, ['a', 'b'])).toEqual(['b', false]);
    expect(at(1, [])).toEqual([undefined, false]);
  });
  it('names it after the people, and tells another mix from the same one changed', () => {
    expect([mixName([]), mixName(['Mira']), mixName(['Mira', 'Tomas']), mixName(['Mira', 'Tomas', 'Zo'])]).toEqual(['Remote mix', 'Remote mix with Mira', 'Remote mix with Mira and Tomas', 'Remote mix with Mira and 2 others']);
    expect(isOtherMix(['a', 'b', 'c'], ['b', 'c', 'x'])).toBe(false);
    expect(isOtherMix(['a', 'b', 'c'], ['x', 'y', 'c'])).toBe(true);
  });
  it('reads the whole remote queue in its order, also songs whose list page is not here', () => {
    const row = (sid: string, key: string) => ({ key, title: key, artist: 'x', ms: 1000, src: [{ sid }] });
    const lib = {
      list: () => ({ rev: 1, total: 3, rows: [row('s2', 'b'), row('s1', 'a')] }),
      queue: () => ({ ord: ['s1', 's2', 's3'], i: 0, next: [{ sid: 's3', ti: 'Three', ar: 'y', ms: 2000, ow: 'm' }] }),
      line: () => ({ row: row('s2', 'b'), playing: true, position: 12, rate: 1 }),
      nowNext: () => ({ now: 's2', next: null }),
      mode: () => 'remote' as const,
      people: () => [{ id: '1', name: 'Me', me: true }, { id: '2', name: 'Mira', me: false }],
    };
    const m = readMix(lib as unknown as Parameters<typeof readMix>[0]);
    expect(m.songs.map((x) => x.t)).toEqual(['a', 'b', 'Three']);
    expect(m).toMatchObject({ i: 1, position: 12, playing: true, heard: true, with: ['Mira'] });
  });
});
