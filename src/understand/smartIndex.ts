import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { analysisQueue } from '@/analysis/analysisService';
import { ANALYSIS_VERSION } from '@/analysis/model';
import { libraryDb } from '@/library/store';
import { usePrefs } from '@/prefs/prefs';
import { factsOf, smartTags, type SmartTags, type SongFacts } from './smart';
import { useSignalQueue } from './signalService';
import { understandIndex } from './soundIndex';

/**
 * M9 WP6: every song's analysis facts (tempo, sections, drops: a few hundred bytes each, not the beat lists or curves)
 * in memory, loaded once from IndexedDB and kept current as the background queues finish songs. With the M5 profiles
 * (soundIndex) they become each song's smart-filter tags.
 */
type FactsSnap = { v: number; loaded: boolean; facts: ReadonlyMap<string, SongFacts> };

function create() {
  const facts = new Map<string, SongFacts>();
  let snap: FactsSnap = { v: 0, loaded: false, facts };
  let loading: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const emit = () => {
    snap = { v: snap.v + 1, loaded: snap.loaded, facts };
    for (const l of listeners) l();
  };
  // Results arrive one song at a time; listeners hear about them at most twice a second.
  const changed = () => {
    if (timer) return;
    timer = setTimeout(() => ((timer = null), emit()), 500);
  };
  let wired = false;
  return {
    load(): Promise<void> {
      if (!wired) {
        wired = true;
        analysisQueue().onResult((a) => (facts.set(a.trackKey, factsOf(a)), changed()));
      }
      return (loading ??= (async () => {
        const db = await libraryDb();
        let cursor = await db.transaction('analysis').store.openCursor();
        while (cursor) {
          const a = cursor.value;
          if (a.version === ANALYSIS_VERSION && !facts.has(a.trackKey)) facts.set(a.trackKey, factsOf(a));
          cursor = await cursor.continue();
        }
        snap = { ...snap, loaded: true };
        emit();
      })());
    },
    snapshot: () => snap,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

let index: ReturnType<typeof create> | null = null;
export const smartFactsIndex = () => (index ??= create());

/**
 * Picker boards only (round m9r4 header switch "Show the measuring state"): act as if every fourth song were not
 * measured yet, so the "still being measured" wording can be judged on a fully measured library. Nothing is deleted.
 */
let pretend = false;
const pretendListeners = new Set<() => void>();
export const smartPretend = {
  get: () => pretend,
  set(v: boolean) {
    pretend = v;
    pretendListeners.forEach((l) => l());
  },
  subscribe: (l: () => void) => (pretendListeners.add(l), () => pretendListeners.delete(l)),
};
const hidden = (k: string) => {
  let h = 0;
  for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) | 0;
  return (h >>> 0) % 4 === 0;
};

/** What the filters need to say about songs not measured yet. */
export type SmartStatus = {
  /** Settings > Sound analysis (signal maths) is on: unmeasured songs are being (or will be) measured. */
  analysisOn: boolean;
  /** The background queue is working through songs right now. */
  measuring: boolean;
  loaded: boolean;
};
/** `facts`: the analysis facts behind the tags (sections for the shape glyph). */
export type SmartCtx = { tags: ReadonlyMap<string, SmartTags>; facts: ReadonlyMap<string, SongFacts>; status: SmartStatus };

/**
 * Every song's smart tags, live, or null while `on` is false (then nothing is loaded). Songs with no analysis and no
 * profile have no entry (their value in every smart kind is "pending").
 */
export function useSmartCtx(on: boolean): SmartCtx | null {
  const fx = smartFactsIndex();
  const ix = understandIndex();
  const f = useSyncExternalStore(fx.subscribe, fx.snapshot);
  const s = useSyncExternalStore(ix.subscribe, ix.snapshot);
  const p = usePrefs();
  const q = useSignalQueue();
  const fake = useSyncExternalStore(smartPretend.subscribe, smartPretend.get);
  useEffect(() => {
    if (!on) return;
    void fx.load();
    void ix.load();
  }, [on, fx, ix]);
  const tags = useMemo(() => {
    const out = new Map<string, SmartTags>();
    if (!on) return out;
    for (const [k, facts] of f.facts) if (!(fake && hidden(k))) out.set(k, smartTags(facts, s.profiles.get(k) ?? null));
    for (const [k, prof] of s.profiles) if (!out.has(k) && !(fake && hidden(k))) out.set(k, smartTags(null, prof));
    return out;
    // f.v / s.v change whenever the maps inside change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, f.v, s.v, fake]);
  const measuring = (p.signalMaths && (q.running || q.pending > 0 || q.current !== null)) || (fake && p.signalMaths);
  const status = useMemo<SmartStatus>(() => ({ analysisOn: p.signalMaths, measuring, loaded: f.loaded && s.loaded }), [p.signalMaths, measuring, f.loaded, s.loaded]);
  return useMemo(() => (on ? { tags, facts: f.facts, status } : null), [on, tags, f.facts, status]);
}
