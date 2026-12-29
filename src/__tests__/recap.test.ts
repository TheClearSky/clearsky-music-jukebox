import { describe, expect, it } from 'vitest';
import { buildRecap, listenerType, recapYears, type RecapInput } from '@/recap/recap';
import { partOf } from '@/recap/words';
import { play, samplePlays, sampleTracks as T } from './recap-sample';

const at = (s: string) => Date.parse(`${s}Z`);
const make = (plays: RecapInput['plays'], more: Partial<RecapInput> = {}) => buildRecap({ year: 2026, today: '2026-12-27', plays, events: [], likes: new Set(), tracks: T, ...more });
const [A, B, C] = T.map((t) => t.trackKey);

describe('your year', () => {
  it('nothing heard: no year, and an empty year is not offered', () => {
    expect(make([])).toBeNull();
    expect(recapYears([play({ t0: at('2025-02-01T10:00:00'), trackKey: A }), play({ t0: at('2026-02-01T10:00:00'), trackKey: A }), play({ t0: at('2024-02-01T10:00:00'), trackKey: A, heard: 2000 })])).toEqual([2026, 2025]);
  });
  it('a play belongs to the year it was locally', () => {
    // 20:00 UTC on New Year's Eve is 01:30 on 1 January in India (offset -330).
    const r = make([play({ t0: at('2025-12-31T20:00:00'), tz: -330, trackKey: A })])!;
    expect([r.plays, r.bestDay.day, r.hours[1], r.since]).toEqual([1, '2026-01-01', 200_000, null]);
    expect(make([play({ t0: at('2026-12-31T20:00:00'), tz: -330, trackKey: A })])).toBeNull();
  });
  it('songs by plays, artists by time, skips are no plays', () => {
    const t0 = at('2026-03-02T10:00:00');
    const r = make([
      play({ t0, trackKey: A }), play({ t0: t0 + 300_000, trackKey: A }),
      play({ t0: t0 + 600_000, trackKey: B, heard: 900_000 }),
      ...[1, 2, 3].map((n) => play({ t0: t0 + 900_000 + n * 10_000, trackKey: C, heard: 5000, wall: 5000, counted: false, skip: true, end: 'next' })),
    ])!;
    expect(r.songs.map((s) => [s.k, s.plays])).toEqual([[A, 2], [B, 1], [C, 0]]);
    expect(r.artists[0].name).toBe(T[1].artist);
    expect([r.skips.n, r.skips.most!.k, r.skips.share]).toEqual([3, C, 0.5]);
    expect(r.songs[0].bestDay).toEqual({ day: '2026-03-02', plays: 2 });
    expect(r.week[0][10]).toBe(r.heard); // (2 March 2026 is a Monday)
  });
  it('the streak crosses a month, the sitting ends at a silence of ten minutes', () => {
    const r = make([
      ...['2026-01-30', '2026-01-31', '2026-02-01', '2026-02-04', '2026-02-05'].map((d) => play({ t0: at(`${d}T09:00:00`), trackKey: A })),
      play({ t0: at('2026-02-04T09:05:00'), trackKey: B }), play({ t0: at('2026-02-04T09:30:00'), trackKey: C }),
    ])!;
    expect(r.streak).toEqual({ days: 3, from: '2026-01-30', to: '2026-02-01' });
    expect(r.sitting).toEqual({ heard: 400_000, songs: 2, at: '2026-02-04' });
    expect(r.days).toBe(5);
  });
  it('a pause of hours inside a song ends the sitting', () => {
    const r = make([play({ t0: at('2026-02-04T09:00:00'), trackKey: A, wall: 9 * 3_600_000 }), play({ t0: at('2026-02-04T18:00:10'), trackKey: B })])!;
    expect(r.sitting.songs).toBe(1);
  });
  it('new songs only against a year before; a song that came back', () => {
    const now = play({ t0: at('2026-08-01T09:00:00'), trackKey: A });
    expect(make([now])!.fresh).toBeNull();
    const r = make([play({ t0: at('2025-11-01T09:00:00'), trackKey: A }), now, play({ t0: at('2026-08-02T09:00:00'), trackKey: B })])!;
    expect([r.fresh!.songs, r.fresh!.top!.k, r.fresh!.share]).toEqual([1, B, 0.5]);
    expect(r.comebacks.map((c) => [c.song.k, c.gapDays])).toEqual([[A, 273]]);
    expect(r.last).toMatchObject({ year: 2025, plays: 1 });
  });
  it('a song that left the library keeps its name; the library counts what is here', () => {
    const r = make([play({ t0: at('2026-05-01T09:00:00'), trackKey: 'lost band|old song|50' }), play({ t0: at('2026-05-01T09:05:00'), trackKey: A })])!;
    expect(r.songs.find((s) => !s.here)).toMatchObject({ t: 'Old Song', a: 'Lost Band' });
    expect(r.library).toEqual({ size: 40, played: 1, never: 39 });
  });
  it('songs left halfway are songs that started; too few plays say nothing about the listener', () => {
    const t = at('2026-05-01T09:00:00'), row = (n: number, more: object) => play({ t0: t + n * 300_000, trackKey: A, ...more });
    const r = make([row(0, {}), row(1, { heard: 5000, counted: false, skip: true, end: 'next' }), ...[2, 3, 4].map((n) => row(n, { heard: 40_000, counted: false, end: 'next' }))])!;
    expect([r.skips.share, r.type]).toEqual([0.2, null]);
  });
  it('one artist, although a song of theirs has left the library', () => {
    const tracks = [{ ...T[0], artist: 'The Lanterns', albumArtist: 'The Lanterns', trackKey: 'lanterns|here|50' }];
    const r = make([play({ t0: at('2026-05-01T09:00:00'), trackKey: 'lanterns|gone|50', heard: 199_000 }), play({ t0: at('2026-05-01T09:05:00'), trackKey: 'lanterns|here|50' })], { tracks })!;
    expect(r.artists.map((a) => [a.name, a.songs])).toEqual([['The Lanterns', 2]]);
    expect(r.race.lines).toEqual([{ name: 'The Lanterns', places: [1] }]);
  });
  it('"counted since" only in the first year; parts of a whole are never 0% or 100% by rounding', () => {
    const feb = play({ t0: at('2026-02-03T09:00:00'), trackKey: A });
    expect(make([feb])!.since).toBe('2026-02-03');
    expect(make([play({ t0: at('2025-06-01T09:00:00'), trackKey: A }), feb])!.since).toBeNull();
    expect([partOf(10, 3000), partOf(2995, 3000), partOf(5, 5), partOf(0, 5)]).toEqual(['less than 1%', '99%', '100%', '0%']);
  });
  it('likes of the year that still stand', () => {
    const t = at('2026-05-01T09:00:00');
    const r = make([play({ t0: t, trackKey: A })], { likes: new Set([A, B]), events: [{ t, type: 'like', a: A }, { t, type: 'like', a: A }, { t, type: 'like', a: C }] })!;
    expect([r.likes.added, r.likes.top!.k, r.likes.silent]).toEqual([1, A, 1]);
  });
  it('sixteen kinds of listener', () => {
    const names = new Set(Array.from({ length: 16 }, (_, i) => listenerType([8, 4, 2, 1].map((b) => ({ left: '', right: '', at: i & b ? 0.9 : 0.1 }))).name));
    expect(names.size).toBe(16);
  });
  it('a whole made-up year adds up', () => {
    const plays = samplePlays(2026), r = make(plays)!;
    const sum = (x: number[]) => x.reduce((a, b) => a + b, 0);
    expect(sum(r.hours)).toBe(r.heard);
    expect(sum(r.week.flat())).toBe(r.heard);
    expect(sum([...r.byDay.values()])).toBe(r.heard);
    expect(sum(r.months.map((m) => m.heard))).toBe(r.heard);
    expect(sum(r.songs.map((s) => s.plays))).toBe(r.plays);
    expect(sum(r.how.sources.map((s) => s.heard))).toBe(r.heard);
    expect(r.race.lines).toHaveLength(5);
    for (let m = 0; m < r.race.months.length; m++) expect(Math.min(...r.race.lines.flatMap((l) => l.places[m] ?? []))).toBe(1);
  });
});
