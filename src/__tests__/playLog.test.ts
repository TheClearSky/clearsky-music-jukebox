import { describe, expect, it } from 'vitest';
import { addToRollup, localDay, PlayTracker, type PlayContext } from '@/player/playLog';

const ctx = (d: number): PlayContext => ({ trackKey: 'tove lo|blood in your eyes|40', d, src: 'songs', shuffle: false, repeat: 'off', vol: 80, device: 'desktop', installed: false, session: 1 });
const T0 = Date.UTC(2026, 11, 10, 20, 0, 0); // 20:00 UTC

describe('PlayTracker', () => {
  it('counts real playing time, not position: a seek to the end is not listening', () => {
    const t = new PlayTracker(ctx(200_000), T0, 0, 0);
    t.playing(T0);
    t.seeked(T0 + 10_000, 190_000); // 10 s heard, then jump near the end
    t.position(195_000);
    const row = t.end(T0 + 15_000, 'completed'); // 5 more seconds
    expect(row.heard).toBe(15_000);
    expect(row.maxPos).toBe(195_000);
    expect(row.seeks).toBe(1);
    expect(row.counted).toBe(false); // 15 s of a 200 s track is not a play
  });

  it('pauses stop the clock and are counted', () => {
    const t = new PlayTracker(ctx(180_000), T0, 0, 0);
    t.playing(T0);
    t.paused(T0 + 60_000, true);
    t.playing(T0 + 600_000); // resumed 9 minutes later
    const row = t.end(T0 + 660_000, 'completed');
    expect(row.heard).toBe(120_000);
    expect(row.wall).toBe(660_000);
    expect(row.pauses).toBe(1);
    expect(row.counted).toBe(true); // 120 s >= 50 % of 180 s
  });

  it('a user skip before min(30 s, 50 %) is a skip; a natural end is not', () => {
    const a = new PlayTracker(ctx(200_000), T0, 0, 0);
    a.playing(T0);
    expect(a.end(T0 + 12_000, 'next').skip).toBe(true);
    const b = new PlayTracker(ctx(200_000), T0, 0, 0);
    b.playing(T0);
    expect(b.end(T0 + 12_000, 'error').skip).toBe(false);
  });

  it('playback rate scales heard time; background time is tracked', () => {
    const t = new PlayTracker(ctx(300_000), T0, 0, 0);
    t.rateChanged(T0, 1.5);
    t.playing(T0);
    t.visibility(T0 + 20_000, true);
    const row = t.end(T0 + 40_000, 'stopped');
    expect(row.heard).toBe(60_000);
    expect(row.bg).toBe(30_000);
    expect(row.rate).toBe(150);
  });
});

describe('daily rollup', () => {
  it('buckets by LOCAL day and hour (IST +05:30 turns 20:00 UTC into 01:30 the next day)', () => {
    expect(localDay(T0, -330)).toEqual({ day: '2026-12-11', hour: 1 });
    const t = new PlayTracker(ctx(180_000), T0, 0, -330);
    t.playing(T0);
    const row = t.end(T0 + 120_000, 'completed');
    let r = addToRollup(undefined, row);
    r = addToRollup(r, row);
    expect(r).toMatchObject({ day: '2026-12-11', heard: 240_000, plays: 2, skips: 0 });
    expect(r.hours[1]).toBe(240_000);
    expect(r.byTrack['tove lo|blood in your eyes|40']).toEqual([240_000, 2, 0]);
  });
});
