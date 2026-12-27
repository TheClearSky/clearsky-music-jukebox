import { describe, expect, it } from 'vitest';
import { parsePlace } from '@/lib/place';

/* The page a reload comes back to (2026-12-20). */
describe('parsePlace', () => {
  it('nothing stored, or not JSON: nothing', () => {
    expect([parsePlace(null), parsePlace('{'), parsePlace('[1]'), parsePlace('3')]).toEqual([{}, {}, {}, {}]);
  });
  it('a whole record comes back as it was', () => {
    const p = { tab: 'playlists', artist: null, open: { kind: 'saved', id: 'p1' }, q: 'rain', filters: { artist: ['siv'] }, list: { id: 'saved:p1', q: 'x', f: { vibe: ['chill'] } }, np: false, sentence: true, scroll: 840, side: 'remote', heard: 'local', where: 'm1', mixQ: 'tin', view: { kind: 'similar', seedKey: 'k1' } };
    expect(parsePlace(JSON.stringify(p))).toEqual(p);
  });
  it('bad fields are dropped one by one', () => {
    expect(parsePlace(JSON.stringify({ tab: 4, open: { kind: 'saved' }, filters: { artist: 'siv', genre: ['folk', 2], vibe: ['sad'] }, side: 'up', scroll: -3 }))).toMatchObject({ tab: undefined, open: null, filters: { vibe: ['sad'] }, side: undefined, scroll: undefined });
  });
});
