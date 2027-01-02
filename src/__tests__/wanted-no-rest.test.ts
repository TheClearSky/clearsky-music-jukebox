import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '@/library/model';

const h = vi.hoisted(() => ({ tracks: [] as unknown[], began: [] as [string, number][] }));
vi.mock('@/library/store', () => ({ libraryDb: async () => ({}), libraryStore: { get: () => ({ tracks: h.tracks, folders: [] }) }, sessionFiles: new Map() }));
vi.mock('@/analysis/files', () => ({ readTrackFile: async () => new Blob() }));
vi.mock('@/analysis/words', () => ({ wordsOf: async () => null }));
vi.mock('@/analysis/cache', () => ({ getAnalysis: async () => null, putAnalysis: async () => {} }));
vi.mock('@/analysis/analysisClient', () => ({ analyseFile: async (_f: Blob, key: string) => (h.began.push([key, Date.now()]), { trackKey: key }) }));
import { analyseLibraryInBackground, analysisOf, prepareCatchy } from '@/analysis/analysisService';

const song = (trackKey: string) => ({ trackKey, durationMs: 200_000, sizeBytes: 1e6, unplayable: false }) as Track;
const all = ['a', 'b', 'next', 'after', 'asked'].map(song), by = (k: string) => all.find((t) => t.trackKey === k)!;
beforeEach(() => void (vi.useFakeTimers(), (h.tracks = all), (h.began = [])));
afterEach(() => void vi.useRealTimers());

describe('the rest of 1.5 s between songs', () => {
  it('is kept in the background, ends when somebody waits for a song, and comes back after it', async () => {
    const t0 = Date.now(), when = () => Object.fromEntries(h.began.map(([k, t]) => [k, t - t0]));
    analyseLibraryInBackground();
    await vi.advanceTimersByTimeAsync(400);
    expect(h.began).toEqual([]);
    void prepareCatchy([by('next'), by('after')]); // (in the middle of a rest)
    await vi.advanceTimersByTimeAsync(10);
    expect(when()).toEqual({ next: 400, after: 400 });
    await vi.advanceTimersByTimeAsync(1400);
    expect(h.began).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(200);
    expect(when().a).toBe(1900);
    void analysisOf(by('asked'));
    await vi.advanceTimersByTimeAsync(10);
    expect(when().asked).toBe(2010);
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.began.map(([k]) => k)).toEqual(['next', 'after', 'a', 'asked', 'b']);
  });
});
