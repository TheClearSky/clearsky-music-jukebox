import { describe, expect, it } from 'vitest';
import { eqStart, eqStep } from '@/ui/EqBars';

/** `secs` of sound at 30 steps a second; the heights of every step. */
const run = (secs: number, at: (t: number) => number[], s = eqStart(), from = 0) => Array.from({ length: Math.round(secs * 30) }, (_, i) => [...eqStep(s, at(from + i / 30), 1 / 30)]);
const range = (rows: number[][], b: number) => Math.max(...rows.map((r) => r[b])) - Math.min(...rows.map((r) => r[b]));

describe('the bars of the playing song', () => {
  it('jump with the kick, at its tempo; a held note leaves its bar alone', () => {
    const kick = (bpm: number) => (t: number) => [(t % (60 / bpm)) < 0.1 ? -15 : -45, -30, -50];
    const peaks = (bpm: number) => run(12, kick(bpm)).slice(120).filter((r, i, a) => i && r[0] > 0.8 && a[i - 1][0] <= 0.8).length;
    expect(range(run(12, kick(120)).slice(120), 0)).toBeGreaterThan(0.5);
    expect(peaks(120)).toBeGreaterThanOrEqual(15);
    expect(peaks(120) / peaks(60)).toBeCloseTo(2, 0);
    expect(range(run(12, kick(120)).slice(200), 1)).toBeLessThan(0.1);
  });
  it('are lower in a quiet part than in a loud one', () => {
    const s = eqStart(), beat = (t: number, db: number) => ((t % 0.5) < 0.15 ? db : db - 20);
    const top = (rows: number[][]) => Math.max(...rows.map((r) => r[1]));
    const loud = top(run(8, (t) => [beat(t, -20), beat(t, -20), beat(t, -30)], s).slice(60)), quiet = top(run(6, (t) => [beat(t, -40), beat(t, -40), beat(t, -50)], s, 8).slice(90));
    expect(quiet).toBeLessThan(loud - 0.2);
  });
  it('lie down in silence', () => {
    const s = eqStart();
    run(3, () => [-20, -20, -20], s);
    expect(Math.max(...run(2, () => [-120, -120, -120], s).at(-1)!)).toBeLessThan(0.25);
  });
});
