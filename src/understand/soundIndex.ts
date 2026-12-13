import { useSyncExternalStore } from 'react';
import { libraryDb } from '@/library/store';
import { CLAP_REVISION } from '@/models/registry';
import { allEmbeddings, allProfiles } from './cache';
import type { StoredEmbedding } from './embedding';
import type { SoundProfile } from './profile';

/** Which model made an embedding; embeddings of another model or revision are not compared with these. */
export const CLAP_MODEL_TAG = `clap-audio@${CLAP_REVISION.slice(0, 7)}`;

/**
 * M5: every song's profile and CLAP vector in memory (860 songs x 2 KB = under 2 MB), loaded once from IndexedDB and
 * kept current as the background queues finish songs. Similarity, radio and search read this; nothing else.
 */
export type IndexSnapshot = { v: number; loaded: boolean; profiles: ReadonlyMap<string, SoundProfile>; vecs: ReadonlyMap<string, Float32Array> };

function create() {
  const profiles = new Map<string, SoundProfile>();
  const vecs = new Map<string, Float32Array>();
  let snap: IndexSnapshot = { v: 0, loaded: false, profiles, vecs };
  let loading: Promise<IndexSnapshot> | null = null;
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Results arrive one song at a time; listeners hear about them at most twice a second.
  const changed = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      snap = { v: snap.v + 1, loaded: snap.loaded, profiles, vecs };
      for (const l of listeners) l();
    }, 500);
  };
  return {
    load(): Promise<IndexSnapshot> {
      return (loading ??= (async () => {
        const db = await libraryDb();
        const [ps, es] = await Promise.all([allProfiles(db), allEmbeddings(db, CLAP_MODEL_TAG)]);
        for (const p of ps) if (!profiles.has(p.trackKey)) profiles.set(p.trackKey, p);
        for (const e of es) if (!vecs.has(e.trackKey)) vecs.set(e.trackKey, e.vec);
        snap = { v: snap.v + 1, loaded: true, profiles, vecs };
        for (const l of listeners) l();
        return snap;
      })());
    },
    putProfile(p: SoundProfile) {
      profiles.set(p.trackKey, p);
      changed();
    },
    putEmbedding(e: StoredEmbedding) {
      if (e.model !== CLAP_MODEL_TAG) return;
      vecs.set(e.trackKey, e.vec);
      changed();
    },
    clearEmbeddings() {
      vecs.clear();
      changed();
    },
    snapshot: () => snap,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

let index: ReturnType<typeof create> | null = null;
export function understandIndex() {
  return (index ??= create());
}

/** The index, live (loads it on first use). */
export function useSoundIndex(): IndexSnapshot {
  const ix = understandIndex();
  const s = useSyncExternalStore(ix.subscribe, ix.snapshot);
  if (!s.loaded) void ix.load();
  return s;
}
