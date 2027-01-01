import { describe, expect, it } from 'vitest';
import { HOLD_MS, levelFor, needOf, newLine, stepLevel, type Level, type LineEvent, type LineState } from '@/together/light/level';
import { ENOUGH_BYTES, Meter } from '@/together/light/meter';

const ORIG = 16_000;
/** A line of `kBps` measured every 5 s for `sec` seconds, from `at` s on. */
function run(s: LineState, kBps: number | ((t: number) => number), sec: number, at = 0, o: { line?: boolean; orig?: number } = {}) {
  const changes: string[] = [];
  for (let t = at + 5; t <= at + sec; t += 5) {
    const r = stepLevel(s, { k: 'speed', bps: (typeof kBps === 'number' ? kBps : kBps(t)) * 1000, ms: 5000, at: t * 1000, orig: o.orig ?? ORIG, line: o.line ?? true });
    if (r.why) changes.push(`${t}: ${s.level} > ${r.s.level} ${r.why}`);
    s = r.s;
  }
  return { s, changes };
}
const dry = (s: LineState, at: number, playing: Level = s.level) => stepLevel(s, { k: 'dry', at: at * 1000, orig: ORIG, playing } as LineEvent);

describe('the level a line gets (stepLevel)', () => {
  it('from the original: what each line ends in', () => {
    const ends = (kBps: number) => run(newLine(), kBps, 300).s.level;
    expect([60, 25, 23, 18, 14, 11, 10, 5].map(ends)).toEqual([0, 0, 0, 64, 64, 48, 48, 48]);
  });
  it('one slow moment is not a slow line, two in a row are; a good one in between starts anew', () => {
    expect(run(newLine(), 14, 5).s.level).toBe(0);
    expect(run(newLine(), 14, 10).changes).toEqual(['10: 0 > 64 slow']);
    expect(run(newLine(), (t) => (t % 10 ? 14 : 40), 300).changes).toEqual([]);
  });
  it('slow because of the owner or the other guests is no evidence, in neither direction', () => {
    expect(run(newLine(), 5, 600, 0, { line: false }).changes).toEqual([]);
    // (64: good for most of the time, then the owner is busy for a moment: that does not undo it)
    const r = run(newLine(64), 60, 40);
    const q = stepLevel(r.s, { k: 'speed', bps: 3000, ms: 5000, at: 45_000, orig: ORIG, line: false });
    expect(run(q.s, 60, 30, 45).changes).toEqual(['60: 64 > 0 faster']);
  });
  it('up: one level at a time, and only after a good while', () => {
    const r = run(newLine(48), 100, 300);
    expect(r.changes).toEqual(['60: 48 > 64 faster', '120: 64 > 0 faster']);
    expect(run(newLine(48), 100, 55).changes).toEqual([]);
    // three times what the song needs, but not 2.5 times what the better one needs
    expect(run(newLine(64), 30, 900).changes).toEqual([]);
    expect(run(newLine(48), 19, 900).changes).toEqual([]);
  });
  it('a few quick moments far apart are enough, two are not (a copy is here in a second, then nothing comes for minutes)', () => {
    let s = newLine(64);
    const at = [100, 101, 300];
    const out = at.map((t) => ((s = stepLevel(s, { k: 'speed', bps: 1e6, ms: 300, at: t * 1000, orig: ORIG, line: true }).s), s.level));
    expect(out).toEqual([64, 64, 0]);
  });
  it('a line that wavers does not make the sound waver', () => {
    // between 15 and 45 kB/s, every half minute
    const r = run(newLine(), (t) => 30 + 15 * Math.sin(t / 30), 3600);
    expect(r.changes.length).toBeLessThanOrEqual(1);
    // good for two minutes, bad for one: each time the better level does not hold, it waits longer
    const q = run(newLine(), (t) => (t % 180 < 120 ? 60 : 12), 3600);
    expect(q.changes.length).toBeLessThan(6);
  });
  it('a level that did not hold waits twice as long', () => {
    let s = run(newLine(64), 60, 60).s;
    expect(s.level).toBe(0);
    s = run(s, 12, 10, 60).s;
    expect([s.level, s.hold]).toEqual([64, 2 * HOLD_MS]);
    expect(run(s, 60, 115, 70).changes).toEqual([]);
    expect(run(s, 60, 130, 70).changes).toEqual(['190: 64 > 0 faster']);
  });
  it('a song that ran dry: one level down, but not right after a fast moment, and not for a song from before the change', () => {
    expect(dry(newLine(), 50)).toMatchObject({ why: 'ran out', s: { level: 64 } });
    const s64 = dry(newLine(), 50).s;
    expect(dry(s64, 60, 0).why).toBeUndefined(); // (the original still plays)
    expect(dry(s64, 90, 64).s.level).toBe(48);
    expect(dry(newLine(48), 50).why).toBeUndefined();
    const fast = run(newLine(), 200, 50).s;
    expect(dry(fast, 60).why).toBeUndefined();
    expect(dry(fast, 90).why).toBe('ran out');
  });
  it('a big file needs more, a small one less; faster playing needs more', () => {
    expect(run(newLine(), 60, 30, 0, { orig: 100_000 }).s.level).toBe(64);
    expect(run(newLine(), 10, 30, 0, { orig: 6000 }).s.level).toBe(0);
    const e = (speed: number) => { let s = newLine(); for (const at of [5000, 10_000]) s = stepLevel(s, { k: 'speed', bps: 25_000, ms: 5000, at, orig: ORIG, line: true, speed }).s; return s.level; };
    expect([e(1), e(1.5)]).toEqual([0, 64]);
  });
  it('the user decides over it', () => {
    expect((['auto', 'original', 'light'] as const).map((q) => ([0, 64, 48] as const).map((l) => levelFor(q, l)))).toEqual([[0, 64, 48], [0, 0, 0], [64, 64, 48]]);
    expect(needOf(64)).toBeLessThan(ORIG / 1.5);
  });
});

describe('how fast bytes arrive (Meter)', () => {
  const meter = () => {
    const got: { bps: number; ms: number }[] = [];
    return { got, m: new Meter((x) => got.push({ bps: Math.round(x.bps), ms: x.ms })) };
  };
  it('a slow line, piece by piece', () => {
    const { got, m } = meter();
    for (let t = 0; t <= 40_000; t += 1600) (m.tick(t), m.frame(16_000, t));
    expect(got.length).toBeGreaterThan(4);
    expect(new Set(got.map((x) => x.bps))).toEqual(new Set([10_000]));
  });
  it('the time in which nothing was asked for does not count', () => {
    const { got, m } = meter();
    let t = 0;
    for (let k = 0; k < 6; k++) {
      m.pause(); // (a new request, a minute after the last byte)
      for (let i = 0; i < 9; i++, t += 20) (m.tick(t), m.frame(16_000, t));
      for (const end = t + 60_000; t < end; t += 500) m.tick(t);
    }
    expect(got.length).toBeGreaterThan(0);
    for (const x of got) expect(x.bps).toBe(800_000);
  });
  it('what comes at once after the page stood still is no fast line', () => {
    const { got, m } = meter();
    m.tick(0);
    for (let i = 0; i < 40; i++) m.frame(16_000, 20_000 + i);
    expect(got).toEqual([]);
    m.tick(20_500);
    for (let i = 0; i <= Math.ceil(ENOUGH_BYTES / 16_000); i++) m.frame(16_000, 20_600 + i * 100);
    expect(got.map((x) => x.bps)).toEqual([160_000]);
  });
});
