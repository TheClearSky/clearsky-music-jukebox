import { describe, expect, it } from 'vitest';
import type { Track } from '@/library/model';
import { groupSongs, parseOrders, sortSongs } from '@/library/listOrder';
import { asideBy, placeAt } from '@/library/ui/listDrag';
import { nameQueue, queueNameText } from '@/player/queueName';
import { spotOf } from '@/proto/QueueList';
import { partOf } from '@/together/ui/session/ImportQueue';

const t = (title: string, p: Partial<Track> = {}) => ({ folderId: 'f', fileKey: title, trackKey: title.toLowerCase(), title, artist: 'Kestrel Vane', album: null, discNo: null, trackNo: null, durationMs: 1000, lastModified: 0, unplayable: false, raw: {}, genres: [], ...p }) as Track;
const names = (l: readonly Track[]) => l.map((x) => x.title).join(' ');

describe('sorting a list', () => {
  const songs = [t('Cinder', { artist: 'Ada', durationMs: 3, lastModified: 5 }), t('Amber', { artist: 'Zed', durationMs: 9, album: 'Two', trackNo: 2 }), t('Birch', { artist: 'Ada', durationMs: 1, lastModified: 9, album: 'Two', trackNo: 1 })];
  it('by title, artist, album, newest files, length', () => {
    expect((['list', 'title', 'artist', 'album', 'new', 'length'] as const).map((by) => names(sortSongs(songs, by)))).toEqual(['Cinder Amber Birch', 'Amber Birch Cinder', 'Birch Cinder Amber', 'Birch Amber Cinder', 'Birch Cinder Amber', 'Birch Cinder Amber']);
  });
  it('User picked: the picked order; songs added since come after it; songs that are gone are no matter', () => {
    expect(names(sortSongs(songs, 'user', ['birch', 'gone', 'cinder']))).toBe('Birch Cinder Amber');
  });
  it('what is stored is read carefully', () => {
    expect(parseOrders({ songs: { by: 'user', order: ['a', 7], at: 3 }, x: { by: 'nope' }, y: null })).toEqual({ songs: { by: 'user', order: ['a'], at: 3 } });
    expect(parseOrders('x')).toEqual({});
    expect(parseOrders({ a: { by: 'title', group: 'vibe', at: 1 }, b: { by: 'title', group: 'nope', at: 1 } })).toEqual({ a: { by: 'title', group: 'vibe', at: 1 }, b: { by: 'title', at: 1 } });
  });
});

describe('groups', () => {
  const songs = [
    t('Quick', { durationMs: 1, artist: 'Zed', fileKey: 'Road/Slow/Quick', album: 'One' }),
    t('Lost Love Remix', { durationMs: 2, artist: 'Ada', fileKey: 'Lost' }),
    t('Long', { durationMs: 3, artist: 'zed', fileKey: 'Road/Long', album: 'One', albumArtist: 'Ada' }),
    t('Dance', { durationMs: 4, artist: 'Ada', fileKey: 'Road/Dance' }),
  ];
  const of = (by: 'artist' | 'album' | 'folder' | 'vibe') => {
    const g = groupSongs(songs, by, { folders: [{ value: 'f', label: 'Music', depth: 0 }, { value: 'f/Road', label: 'Road', depth: 1 }, { value: 'f/Road/Slow', label: 'Road › Slow', depth: 2 }] });
    expect(g.tracks).toHaveLength(songs.length); // (each song once)
    return g.heads.map((h) => `${h.name}: ${names(g.tracks.slice(h.at, h.at + h.n))}`);
  };
  it('one header each, the sort holds inside a group, songs without one come last', () => {
    expect(of('artist')).toEqual(['Ada: Lost Love Remix Dance', 'Zed: Quick Long']);
    expect(of('album')).toEqual(['One: Quick', 'One: Long', 'No album: Lost Love Remix Dance']); // (two albums of that name)
    expect(of('folder')).toEqual(['Music: Lost Love Remix', 'Road: Long Dance', 'Road › Slow: Quick']);
    expect(of('vibe')).toEqual(['Party: Lost Love Remix Dance', 'No vibe found: Quick Long']);
  });
  it('none: the list as it is', () => expect(groupSongs(songs, 'none')).toEqual({ tracks: songs, heads: [] }));
});

describe('the name of a queue', () => {
  const lists = [{ name: 'Rain', keys: ['a', 'b', 'c'] }, { name: 'Road', keys: ['d', 'e'] }, { name: 'Dawn', keys: ['e', 'f'] }];
  const name = (k: string) => queueNameText(nameQueue([...k], lists));
  it('exactly a playlist, in any order: its name', () => expect([name('abc'), name('cab'), name('ed')]).toEqual(['Rain', 'Rain', 'Road']));
  it('parts of playlists that hold every song: a custom mix of them', () => expect([name('ab'), name('abd'), name('abcdef')]).toEqual(['Custom mix of Rain', 'Custom mix of Rain, Road', 'Custom mix of Rain, Road, Dawn']));
  it('a song that is in none of them: just a custom mix', () => expect([name('abx'), name('')]).toEqual(['Custom mix', 'Custom mix']));
});

describe('dragging', () => {
  it('a row of a page: where it lands, and who makes room', () => {
    expect([-30, 20, 30, 140, 9000].map((y) => placeAt(y, 56, 10))).toEqual([0, 0, 1, 3, 9]);
    expect([0, 1, 2, 3, 4].map((i) => asideBy(i, { from: 1, to: 3 }, 56))).toEqual([0, 0, -56, -56, 0]);
    expect([0, 1, 2, 3, 4].map((i) => asideBy(i, { from: 3, to: 1 }, 56))).toEqual([0, 56, 56, 0, 0]);
  });
  it('several songs of the queue: behind the nearest song that is not one of them', () => {
    const order = ['head:next', 'a', 'b', 'head:rest', 'c', 'd', 'e'];
    expect(spotOf(order, 'b', new Set(['a', 'b']))).toEqual({ after: null, next: true });
    expect(spotOf(order, 'e', new Set(['e', 'd']))).toEqual({ after: 'c', next: false });
    expect(spotOf(order, 'c', new Set(['c']))).toEqual({ after: 'b', next: false });
  });
});

describe('Import local queue', () => {
  const byId = new Map(['A', 'B', 'C', 'D'].map((n) => [`f\u0000${n}`, t(n, n === 'D' ? { unplayable: true } : {})]));
  const q = { items: ['A', 'B', 'C', 'D', 'gone'].map((n, at) => ({ id: `f\u0000${n}`, at })), index: 1, current: 'f\u0000B' };
  it('the entire queue, the current song only, the current and future songs', () => {
    expect((['all', 'one', 'rest'] as const).map((p) => { const x = partOf(q, byId, p); return [names(x.songs), x.at]; })).toEqual([['A B C', 1], ['B', 0], ['B C', 0]]);
  });
  it('nothing plays yet: from the top', () => expect(partOf({ items: q.items, index: -1, current: null }, byId, 'rest')).toMatchObject({ at: -1, songs: { length: 3 } }));
});
