import { useEffect, useState, useSyncExternalStore } from 'react';
import { libraryDb, libraryStore } from '@/library/store';
import type { Track } from '@/library/model';
import { analyseFile } from './analysisClient';
import { getAnalysis, putAnalysis } from './cache';
import { readTrackFile } from './files';
import type { SongAnalysis } from './model';
import { createAnalysisQueue, type AnalysisQueue, type QueueState } from './queue';

/**
 * Browser wiring of the M9 analysis queue: songs are read only when the folder permission is already granted (the
 * background never prompts), decoded on the main thread, analysed in a worker, saved in IndexedDB. Low priority: an
 * idle callback plus a 1.5 s gap between songs. No UI yet beyond `useAnalysis` (WP4 adds the seek-bar sections).
 */
const trackByKey = (key: string) => libraryStore.get().tracks.find((t) => t.trackKey === key && !t.unplayable) ?? null;

const idle = () =>
  new Promise<void>((r) => {
    const go = () => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => r(), { timeout: 5000 }) : r());
    setTimeout(go, 1500);
  });

let queue: AnalysisQueue | null = null;
export function analysisQueue(): AnalysisQueue {
  return (queue ??= createAnalysisQueue({
    isDone: async (key) => !!(await getAnalysis(await libraryDb(), key)),
    analyse: async (key, signal) => {
      const t = trackByKey(key);
      if (!t) return 'skip';
      const file = await readTrackFile(t, { prompt: false }).catch(() => null);
      if (!file) return 'skip';
      return analyseFile(file, key, signal);
    },
    save: async (a) => putAnalysis(await libraryDb(), a),
    idle,
  }));
}

/** Queue every library song that has no current analysis (low priority, background). */
export function analyseLibraryInBackground(): void {
  analysisQueue().enqueue(libraryStore.get().tracks.filter((t) => !t.unplayable).map((t) => t.trackKey));
}

export function useAnalysisQueue(): QueueState {
  const q = analysisQueue();
  return useSyncExternalStore(q.subscribe, q.state);
}

/**
 * A song's analysis: the cached one, or null while none exists. With `request`, a missing analysis is queued at the
 * FRONT of the background queue; the hook updates when it lands.
 */
export function useAnalysis(track: Track | null, opts: { request?: boolean } = {}): SongAnalysis | null {
  const key = track?.trackKey ?? null;
  const [a, setA] = useState<SongAnalysis | null>(null);
  useEffect(() => {
    setA(null);
    if (!key) return;
    let live = true;
    const off = analysisQueue().onResult((r) => r.trackKey === key && live && setA(r));
    void libraryDb()
      .then((db) => getAnalysis(db, key))
      .then((r) => {
        if (!live) return;
        if (r) setA(r);
        else if (opts.request) analysisQueue().enqueue([key], { front: true });
      });
    return () => {
      live = false;
      off();
    };
  }, [key, opts.request]);
  return a;
}
