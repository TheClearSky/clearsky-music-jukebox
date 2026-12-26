import { beforeEach, expect, it, vi } from 'vitest';
import type { Track } from '@/library/model';
import type { SessionLibrary } from '@/together/library/attach';

/** 2026-12-26: replacing the remote queue lost a song when it came in while the new queue had just started: the old songs
 *  are taken out a moment later, and the list of what stays was from before that song. */
const shared = new Map<string, string>();
vi.mock('@/together/ui/session/ShareDialog', () => ({ canAddQuietly: () => true, mountShare: () => {} }));
vi.mock('@/together/library/shareFlow', () => ({
  runShare: async (_: unknown, songs: Track[], o?: unknown) => {
    for (const t of songs) {
      if (o) await new Promise((r) => setTimeout(r, 120)); // (one after the other, while the first plays)
      shared.set(t.trackKey, `sid-${t.trackKey}`);
    }
    return { end: 'done', took: songs.length, already: 0 };
  },
}));
beforeEach(() => shared.clear());

it('songs of the new queue that come in while it starts are kept when the old ones go', async () => {
  const { replaceMix } = await import('@/together/ui/session/onRemote');
  const songs = ['a', 'b', 'c', 'd'].map((k) => ({ trackKey: k, title: k, fileKey: k, folderId: 'f' }) as Track);
  const only: string[][] = [];
  const plays: string[][] = [];
  const lib = {
    may: () => true, alive: () => true, shared: () => shared, list: () => ({ rows: [], total: 1 }), queue: () => ({ ord: plays.at(-1) ?? [] }),
    play: { play: async (sids: string[]) => (plays.push(sids), true) },
    only: (sids: string[]) => { only.push(sids); for (const [k, s] of shared) if (!sids.includes(s)) shared.delete(k); },
  } as unknown as SessionLibrary;
  const done = replaceMix(lib, songs, 2, false, 'the test');
  await done;
  await new Promise((r) => setTimeout(r, 300));
  expect(plays[0]).toEqual(['sid-c']);
  expect(only).toHaveLength(1);
  expect([...shared.keys()].sort()).toEqual(['a', 'b', 'c', 'd']);
  expect(plays.at(-1)).toEqual(['sid-a', 'sid-b', 'sid-c', 'sid-d']);
}, 60_000);
