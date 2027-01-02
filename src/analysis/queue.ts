import type { SongAnalysis } from './model';

/**
 * The background analysis queue (M9 WP2), pure so it is unit-tested: ONE song at a time, low priority (waits for an
 * idle moment and a gap between songs), pausable (pausing aborts the running song and puts it back at the front).
 * Items are trackKeys. The browser wiring lives in analysisService.ts.
 */
export type QueueDeps<R = SongAnalysis> = {
  /** True when a current analysis is already saved. */
  isDone(trackKey: string): Promise<boolean>;
  /** Read + decode + analyse; 'skip' when the song cannot be read without asking (no permission, file gone). */
  analyse(trackKey: string, signal: AbortSignal): Promise<R | 'skip'>;
  save(a: R): Promise<void>;
  /** Not now for this song (music plays): asked again after the next quiet moment. */
  hold?: (key: string) => boolean;
  /** Resolves at a quiet moment (requestIdleCallback in the browser). `next`: the song that is first in line now. */
  idle(next: string): Promise<void>;
};
export type QueueState = { running: boolean; paused: boolean; pending: number; current: string | null; done: number; failed: number; skipped: number };
export type AnalysisQueue<R = SongAnalysis> = {
  /** Add songs (deduplicated). `front` puts them first: a song the user is looking at right now. */
  enqueue(keys: string[], opts?: { front?: boolean }): void;
  pause(): void;
  resume(): void;
  /** Remove everything not yet started. */
  clear(): void;
  state(): QueueState;
  subscribe(fn: () => void): () => void;
  onResult(fn: (a: R) => void): () => void;
  /** A song that will get no result now: it cannot be read, or the analysis failed. */
  onGiveUp(fn: (trackKey: string) => void): () => void;
  /** Tell result listeners about a result made elsewhere (M5's signal queue saves M9 analyses too). */
  announce(a: R): void;
  /** Resolves when the queue is empty and idle (tests, scripts). */
  drained(): Promise<void>;
};

/** M9's song-analysis queue. */
export const createAnalysisQueue = (deps: QueueDeps<SongAnalysis>): AnalysisQueue<SongAnalysis> => createJobQueue(deps);

/** The same queue, generic over the result type `R` (M5 reuses it for sound profiles and CLAP embeddings). */
export function createJobQueue<R>(deps: QueueDeps<R>): AnalysisQueue<R> {
  let pending: string[] = [];
  let st: QueueState = { running: false, paused: false, pending: 0, current: null, done: 0, failed: 0, skipped: 0 };
  let abort: AbortController | null = null;
  const listeners = new Set<() => void>(), results = new Set<(a: R) => void>(), givenUp = new Set<(key: string) => void>();
  let drainWaiters: (() => void)[] = [];
  const set = (patch: Partial<QueueState>) => {
    st = { ...st, ...patch, pending: pending.length };
    for (const l of listeners) l();
  };
  const settle = () => {
    if (!st.running && (!pending.length || st.paused)) {
      const w = drainWaiters;
      drainWaiters = [];
      w.forEach((f) => f());
    }
  };

  async function loop() {
    if (st.running) return;
    set({ running: true });
    try {
      while (pending.length && !st.paused) {
        await deps.idle(pending[0]);
        if (st.paused || !pending.length) break;
        if (deps.hold?.(pending[0])) continue; // (not now: what is put in front meanwhile goes first)
        const key = pending.shift()!;
        set({ current: key });
        if (await deps.isDone(key)) {
          set({ current: null });
          continue;
        }
        abort = new AbortController();
        try {
          const r = await deps.analyse(key, abort.signal);
          if (r === 'skip') {
            set({ skipped: st.skipped + 1 });
            for (const f of givenUp) f(key);
          } else {
            await deps.save(r);
            set({ done: st.done + 1 });
            for (const f of results) f(r);
          }
        } catch (e) {
          if (abort.signal.aborted) pending.unshift(key); // paused mid-song: try it again first
          else {
            set({ failed: st.failed + 1 });
            for (const f of givenUp) f(key);
          }
        } finally {
          abort = null;
          set({ current: null });
        }
      }
    } finally {
      set({ running: false });
      settle();
    }
  }

  return {
    enqueue(keys, opts) {
      const fresh = keys.filter((k) => k && k !== st.current);
      const set1 = new Set(fresh);
      pending = opts?.front ? [...fresh, ...pending.filter((k) => !set1.has(k))] : [...pending, ...fresh.filter((k) => !pending.includes(k))];
      set({});
      if (!st.paused) void loop();
    },
    pause() {
      set({ paused: true });
      abort?.abort();
    },
    resume() {
      set({ paused: false });
      void loop();
    },
    clear() {
      pending = [];
      set({});
      settle();
    },
    state: () => st,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    onGiveUp(fn) {
      givenUp.add(fn);
      return () => givenUp.delete(fn);
    },
    onResult(fn) {
      results.add(fn);
      return () => results.delete(fn);
    },
    announce(a) {
      for (const f of results) f(a);
    },
    drained() {
      return new Promise<void>((r) => {
        drainWaiters.push(r);
        settle();
      });
    },
  };
}
