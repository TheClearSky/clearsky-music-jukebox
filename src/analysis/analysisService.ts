import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { usePrefs } from '@/prefs/prefs';
import { libraryDb, libraryStore } from '@/library/store';
import type { Track } from '@/library/model';
import { analyseFile } from './analysisClient';
import { getAnalysis, putAnalysis } from './cache';
import { pickMissing, withCatchy } from './catchy/pick';
import { readTrackFile } from './files';
import { exclusive, tooLongToAnalyse } from './heavy';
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
    isDone: async (key) => {
      const a = await getAnalysis(await libraryDb(), key);
      return !!a && !pickMissing(a);
    },
    analyse: (key, signal) =>
      exclusive(async () => {
        const t = trackByKey(key);
        if (!t || tooLongToAnalyse(t)) return 'skip' as const;
        const file = await readTrackFile(t, { prompt: false }).catch(() => null);
        if (!file) return 'skip' as const;
        return analyseFile(file, key, signal);
      }),
    save: async (a) => putAnalysis(await libraryDb(), a),
    idle,
  }));
}

/** Queue every library song that has no current analysis (low priority, background). */
export function analyseLibraryInBackground(): void {
  analysisQueue().enqueue(libraryStore.get().tracks.filter((t) => !t.unplayable).map((t) => t.trackKey));
}

const hopeless = new Set<string>();
let watching = false;
/** What is stored about a song. Nothing yet: it is worked out next, and this says null for now; false = not now (its folder
 *  is closed) or never (too long, a file that does not decode: that one is not read again in this visit). `rough`: a better one
 *  is being made. */
export async function analysisOf(t: Track): Promise<(SongAnalysis & { rough?: true }) | null | false> {
  const a = await getAnalysis(await libraryDb(), t.trackKey);
  if (a && !pickMissing(a)) return withCatchy(a, t);
  if (tooLongToAnalyse(t) || hopeless.has(t.trackKey)) return a ?? false;
  const open = (x: Track | null) => !!x && readTrackFile(x, { prompt: false }).then((f) => !!f, () => false);
  if (!(await open(t))) return a ?? false;
  const q = analysisQueue();
  if (!watching) {
    watching = true;
    // (given up although it can be read: the file itself is the reason)
    q.onGiveUp((k) => void Promise.resolve(open(trackByKey(k))).then((can) => can && hopeless.add(k)));
  }
  q.enqueue([t.trackKey], { front: true });
  // (an older analysis serves until the new one is there)
  return a && { ...withCatchy(a, t), rough: true };
}

/**
 * Catchy mode is on: songs from before the scorer get their place now. `soon` (what comes next in the queue) goes first,
 * the rest of the library follows, one song at a time.
 */
export async function prepareCatchy(soon: readonly Track[], rest: readonly Track[] = []): Promise<void> {
  const db = await libraryDb(), missing = async (list: readonly Track[]) => {
    const out: string[] = [];
    for (const t of list) {
      if (t.unplayable || tooLongToAnalyse(t) || hopeless.has(t.trackKey)) continue;
      const a = await getAnalysis(db, t.trackKey);
      if (!a || pickMissing(a)) out.push(t.trackKey);
    }
    return out;
  };
  const first = await missing(soon);
  if (first.length) analysisQueue().enqueue(first, { front: true });
  const later = await missing(rest);
  if (later.length) analysisQueue().enqueue(later);
}

export function useAnalysisQueue(): QueueState {
  const q = analysisQueue();
  return useSyncExternalStore(q.subscribe, q.state);
}

/**
 * A song's analysis: the cached one, or null while none exists. With `request`, a missing analysis is queued at the
 * FRONT of the background queue; the hook updates when it lands.
 */
export const useAnalysis = (track: Track | null, opts: { request?: boolean } = {}): SongAnalysis | null => useAnalysisState(track, opts).a;
/** The same, and `gaveUp`: none is coming (a friend's song whose file is not in this library, a closed folder, a file
 * that cannot be decoded), so nothing should say it is still being found. */
export function useAnalysisState(track: Track | null, opts: { request?: boolean } = {}): { a: SongAnalysis | null; gaveUp: boolean } {
  const key = track?.trackKey ?? null;
  const [a, setA] = useState<SongAnalysis | null>(null);
  const [gaveUp, setGaveUp] = useState<string | null>(null);
  useEffect(() => {
    setA(null);
    setGaveUp(null);
    if (!key) return;
    let live = true;
    const off = analysisQueue().onResult((r) => r.trackKey === key && live && setA(r));
    const offGiveUp = analysisQueue().onGiveUp((k) => k === key && live && setGaveUp(k));
    void libraryDb()
      .then((db) => getAnalysis(db, key))
      .then((r) => {
        if (!live) return;
        if (r) setA(r);
        if ((!r || pickMissing(r)) && opts.request) analysisQueue().enqueue([key], { front: true });
      });
    return () => {
      live = false;
      off();
      offGiveUp();
    };
  }, [key, opts.request]);
  const how = usePrefs().catchyPick;
  const shown = useMemo(() => (a && track ? withCatchy(a, track) : a), [a, track, how]);
  return { a: shown, gaveUp: gaveUp !== null && gaveUp === key };
}
