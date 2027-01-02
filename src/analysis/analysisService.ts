import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { usePrefs } from '@/prefs/prefs';
import { libraryDb, libraryStore } from '@/library/store';
import type { Track } from '@/library/model';
import { analyseFile } from './analysisClient';
import { getAnalysis, putAnalysis } from './cache';
import { outdated, withCatchy } from './catchy/pick';
import { readTrackFile } from './files';
import { exclusive, playingTurn, tooLongToAnalyse } from './heavy';
import { audioLog } from '@/player/audioLog';
import type { SongAnalysis } from './model';
import { createAnalysisQueue, type AnalysisQueue, type QueueState } from './queue';
import { wordsOf } from './words';

/**
 * Browser wiring of the M9 analysis queue: songs are read only when the folder permission is already granted (the
 * background never prompts), decoded on the main thread, analysed in a worker, saved in IndexedDB. Low priority: an
 * idle callback plus a 1.5 s gap between songs. No UI yet beyond `useAnalysis` (WP4 adds the seek-bar sections).
 */
const trackByKey = (key: string) => libraryStore.get().tracks.find((t) => t.trackKey === key && !t.unplayable) ?? null;

/** What is stored about a song, and whether it should be listened to again (an older way, or timed lyrics came since). */
async function stored(key: string, t: Track | null = trackByKey(key)): Promise<{ a: SongAnalysis | null; again: boolean }> {
  const db = await libraryDb(), a = await getAnalysis(db, key);
  return { a, again: !a || outdated(a, false) || (!a.parts?.words && !!t && outdated(a, !!(await wordsOf(db, t)))) };
}

/** Songs somebody waits for (the next ones of Catchy mode, one on the screen): these are listened to also while music plays,
 *  and without the rest before them. */
const wanted = new Set<string>();
let endRest = () => {};
const want = (key: string) => {
  wanted.add(key);
  endRest();
};
/** A rest between songs, then a moment in which the page has nothing to do. */
const idle = (next: string) =>
  new Promise<void>((r) => {
    const go = () => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => r(), { timeout: 5000 }) : r());
    if (wanted.has(next)) return go();
    const rest = setTimeout(go, 1500);
    endRest = () => {
      clearTimeout(rest);
      endRest = () => {};
      go();
    };
  });

let queue: AnalysisQueue | null = null;
export function analysisQueue(): AnalysisQueue {
  return (queue ??= createAnalysisQueue({
    hold: (key) => !wanted.has(key) && !playingTurn(),
    isDone: async (key) => !(await stored(key)).again,
    analyse: (key, signal) =>
      exclusive(async () => {
        const t = trackByKey(key);
        if (!t || tooLongToAnalyse(t)) return 'skip' as const;
        const file = await readTrackFile(t, { prompt: false }).catch(() => null);
        if (!file) return 'skip' as const;
        const t0 = performance.now();
        audioLog.add('listening to a song in the background', { wanted: wanted.delete(key) });
        try {
          return await analyseFile(file, key, await wordsOf(await libraryDb(), t), signal);
        } finally {
          audioLog.add('background listening done', { ms: performance.now() - t0 });
        }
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
  const { a, again } = await stored(t.trackKey, t);
  if (a && !again) return withCatchy(a);
  if (tooLongToAnalyse(t) || hopeless.has(t.trackKey)) return a ?? false;
  const open = (x: Track | null) => !!x && readTrackFile(x, { prompt: false }).then((f) => !!f, () => false);
  if (!(await open(t))) return a ?? false;
  const q = analysisQueue();
  if (!watching) {
    watching = true;
    // (given up although it can be read: the file itself is the reason)
    q.onGiveUp((k) => void Promise.resolve(open(trackByKey(k))).then((can) => can && hopeless.add(k)));
  }
  want(t.trackKey);
  q.enqueue([t.trackKey], { front: true });
  // (an older analysis serves until the new one is there)
  return a && { ...withCatchy(a), rough: true };
}

/**
 * Catchy mode is on: songs whose parts were found by an older way get them anew. `soon` (what comes next in the queue) goes first,
 * the rest of the library follows, one song at a time.
 */
export async function prepareCatchy(soon: readonly Track[], rest: readonly Track[] = []): Promise<void> {
  const missing = async (list: readonly Track[]) => {
    const out: string[] = [];
    for (const t of list) {
      if (t.unplayable || tooLongToAnalyse(t) || hopeless.has(t.trackKey)) continue;
      if ((await stored(t.trackKey, t)).again) out.push(t.trackKey);
    }
    return out;
  };
  const first = await missing(soon);
  first.forEach(want);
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
    void stored(key).then(({ a: r, again }) => {
      if (!live) return;
      if (r) setA(r);
      if (again && opts.request) analysisQueue().enqueue([key], { front: true });
    });
    return () => {
      live = false;
      off();
      offGiveUp();
    };
  }, [key, opts.request]);
  const { catchyPick: how, catchyWhich: which } = usePrefs();
  const shown = useMemo(() => withCatchy(a, how, which), [a, how, which]);
  return { a: shown, gaveUp: gaveUp !== null && gaveUp === key };
}
