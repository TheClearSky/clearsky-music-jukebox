import type { Note } from '@/together/recap/note';
import { sampleTracks } from './recap-sample';

/** A made-up evening for the browser tests and the pick board: songs of `recap-sample.ts`, three friends. */
export function sampleNote(o: { from?: number; songs?: number; people?: number; id?: string; code?: string } = {}): Note {
  const from = o.from ?? Date.now() - 3 * 3_600_000, count = o.songs ?? 14, MIN = 60_000;
  const names = ['Deep', 'Mia', 'Jo', 'Alexandra Konstantinidou', 'Ravi', 'Lena', 'Tom', 'Aya', 'Ines'].slice(0, o.people ?? 4), ids = ['me', ...names.slice(1).map((_, i) => `p${i}`)];
  const songs = Array.from({ length: count }, (_, i) => {
    const t = sampleTracks[(i * 3) % sampleTracks.length];
    return { sid: `s${i}`, k: t.trackKey, t: t.title, a: t.artist, ms: t.durationMs, by: ids[(i * 5) % ids.length], at: from + i * 4 * MIN, played: i % 6 === 4 ? 40_000 : t.durationMs, last: i % 6 === 4 ? 40 : t.durationMs / 1000, ...(i % 6 === 4 ? { cut: true as const } : {}) };
  });
  const until = from + count * 4 * MIN;
  return {
    v: 1, id: o.id ?? 'SAMPLE:1', code: o.code ?? 'SAMPLE', role: 'host', me: 'me', from, until, together: until - from - 3 * MIN, gaps: 0, songs, more: 0, talk: 42, voice: 0,
    people: ids.map((id, i) => ({ id, name: names[i], here: until - from - i * 4 * MIN, at: from + i * 4 * MIN, to: until })),
    moments: [
      { sid: 's2', slot: 14, n: 11, people: 3, others: 2, kinds: { heart: 6, flame: 3, wow: 2 } },
      { sid: 's5', slot: 31, n: 7, people: 3, others: 3, kinds: { clap: 5, star: 2 } },
      { sid: 's8', slot: 8, n: 4, people: 2, others: 2, kinds: { laugh: 3, note: 1 } },
    ],
    games: [],
  };
}
