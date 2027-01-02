import { describe, expect, it } from 'vitest';
import { calmer, type Waiting } from '@/night/calmer';

/** "Get calmer on the way" (night/calmer.ts), with made-up songs. */
const song = (id: string, energy: number | null, sec = 200, artist = id): Waiting => ({ id, artist, sec, energy });
const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;
/** 20 songs, their energies mixed up. */
const many = Array.from({ length: 20 }, (_, i) => song(`s${i}`, ((i * 7) % 20) / 20));
const energyOf = new Map(many.map((s) => [s.id, s.energy!]));

describe('the songs that wait get calmer', () => {
  it('the same songs, each once; the last third is calmer than the first, whatever plays and however long', () => {
    for (const now of [null, 0, 0.5, 1])
      for (const sec of [900, 1800, 3600, Infinity]) {
        const out = calmer(many, now, sec)!, n = Math.min(20, Math.ceil(sec / 200)), heard = out.slice(0, n).map((id) => energyOf.get(id)!);
        expect([...out].sort()).toEqual(many.map((s) => s.id).sort());
        const third = Math.max(1, Math.floor(n / 3));
        expect(mean(heard.slice(-third))).toBeLessThan(mean(heard.slice(0, third)));
      }
  });
  it('the liveliest ones are behind the end of the time, in their old order', () => {
    const out = calmer(many, 0.5, 1600)!, behind = out.slice(8);
    expect(out.slice(0, 8)).not.toContain('s17'); // (0.95)
    expect(behind).toEqual(many.map((s) => s.id).filter((id) => behind.includes(id)));
  });
  it('songs that were not measured go behind; with fewer than five measured ones nothing is done', () => {
    const few = [song('x', null), song('a', 0.9), song('b', 0.1), song('c', 0.5), song('d', 0.4), song('y', null)];
    expect(calmer(few, 0.5, Infinity)).toBe(null);
    expect(calmer([...few, song('e', 0.7)], 0.5, Infinity)).toEqual(['a', 'e', 'c', 'd', 'b', 'x', 'y']);
  });
  it('no artist twice in a row where a neighbour of about the same energy can go between', () => {
    const list = [song('a1', 0.8, 200, 'A'), song('a2', 0.78, 200, 'A'), song('b', 0.75), song('c', 0.3), song('d', 0.1)];
    expect(calmer(list, 1, Infinity)).toEqual(['a1', 'b', 'a2', 'c', 'd']);
  });
});
