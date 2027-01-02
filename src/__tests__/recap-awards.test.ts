import { describe, expect, it } from 'vitest';
import { awardsOf } from '@/recap/session/awards';
import type { NoteMoment, NotePerson, NotePlay } from '@/together/recap/note';

const person = (id: string, here: number): NotePerson => ({ id, name: id, here, at: 0, to: here });
const song = (sid: string, by: string, a = 'x', ms = 200_000): NotePlay => ({ sid, k: sid, t: `Song ${sid}`, a, ms, by, at: 0, played: ms, last: ms / 1000 });
const loved = (sid: string, others: number): NoteMoment => ({ sid, slot: 1, n: others, people: others, others, kinds: {} });
const got = (a: ReturnType<typeof awardsOf>) => Object.fromEntries(a.map((x) => [x.who, x.id]));

describe('awards', () => {
  it('each rule in its order, each person once', () => {
    const people = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((p) => person(p, 100));
    const songs = [song('1', 'a'), song('2', 'b'), song('3', 'c', 'p'), song('4', 'c', 'q'), song('5', 'c', 'r'), song('6', 'd', 'x', 900_000), song('7', 'f'), song('8', 'e')];
    expect(got(awardsOf(people, songs, [loved('2', 3)], 100))).toEqual({ a: 'open', b: 'lit', c: 'dig', d: 'long', e: 'close', f: 'taste', g: 'ears' });
  });
  it('"and more" only for somebody who brought more than one song; a missing artist is not an artist', () => {
    const people = ['a', 'b', 'c', 'z'].map((p) => person(p, 9)), twice = song('2', 'b');
    const songs = [song('1', 'z'), twice, { ...twice }, song('3', 'c'), song('4', 'c'), song('5', 'a', '', 300_000), song('6', 'a', 'p'), song('7', 'a', 'q'), song('8', 'x')];
    const out = awardsOf(people, songs, [], 9), why = (who: string) => out.find((x) => x.who === who)!;
    expect([why('b').why, why('c').why]).toEqual(['For “Song 2”', 'For “Song 3”, and more']);
    expect(why('a').id).toBe('long');
  });
  it('too few reactions light nothing; a tie goes to whoever added a song first', () => {
    expect(got(awardsOf([person('a', 9), person('b', 9)], [song('1', 'a'), song('2', 'b')], [loved('2', 2)], 9)).b).not.toBe('lit');
    const songs = [song('0', 'z'), ...['c', 'b'].flatMap((p) => ['p', 'q', 'r'].map((a) => song(`${p}${a}`, p, a)))];
    expect(got(awardsOf([person('b', 9), person('c', 9)], songs, [], 9)).c).toBe('dig');
  });
  it('2,000 random groups: everybody there for a third of the time has exactly one, nobody else has', () => {
    let seed = 7;
    const r = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor((seed / 2147483648) * n));
    for (let i = 0; i < 2000; i++) {
      const people = Array.from({ length: 1 + r(8) }, (_, n) => person(`p${n}`, r(3000)));
      const songs = Array.from({ length: 3 + r(20) }, (_, n) => song(`s${n}`, `p${r(people.length + 1)}`, `a${r(9)}`, 1e5 + r(2e5)));
      const moments = Array.from({ length: r(5) }, () => loved(`s${r(songs.length)}`, r(5)));
      const out = awardsOf(people, songs, moments, 3000);
      expect(out.map((x) => x.who).sort()).toEqual(people.filter((p) => p.here >= 1000).map((p) => p.id).sort());
    }
  });
});
