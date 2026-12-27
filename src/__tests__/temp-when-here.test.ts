import { expect, it, vi } from 'vitest';

/** 2026-12-27: a list asked for on Remote whose question was closed made a temporary playlist much later, when the same
 *  list was played on Local. */
const s = vi.hoisted(() => ({ subs: [] as (() => void)[], mode: true, q: { label: '', origin: 'other' } }));
vi.mock('@/player/player', () => ({
  player: { ownQueue: () => s.q },
  playerStore: { get: () => ({ sessionMode: s.mode }), subscribe: (l: () => void) => (s.subs.push(l), () => {}) },
}));
const local = (label: string) => ((s.mode = false), (s.q = { label, origin: 'artist' }), s.subs.forEach((l) => l()));

it('only the answer "Play on Local" makes the temporary playlist', async () => {
  const { takeWaiting, tempWhenHere } = await import('@/collections/tempWhenHere');
  const make = vi.fn();
  const w = { label: 'Ida Lune', origin: 'artist' as const, make };
  s.mode = true;
  tempWhenHere(w);
  takeWaiting('Ida Lune'); // the question opens, and is closed
  local('Ida Lune');
  expect(make).not.toHaveBeenCalled();
  s.mode = true;
  tempWhenHere(w);
  expect(takeWaiting('Another list')).toBeNull(); // (a question about something else)
  tempWhenHere(w);
  const again = takeWaiting('Ida Lune');
  tempWhenHere(again); // "Play on Local"
  local('Ida Lune');
  expect(make).toHaveBeenCalledTimes(1);
  local('Ida Lune');
  expect(make).toHaveBeenCalledTimes(1);
});
