import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import { saveLocal } from '@/lib/keepStorage';
import { GraphSchema, NAME_MAX, type FxGraph } from './effects';

/** Effects saved by name, to use on other songs (N3); newest first. Kept in this browser. */
const KEY = 'clearsky-music-jukebox-effects-v1';
export const SAVED_MAX = 60;
const One = GraphSchema.and(z.object({ name: z.string().min(1).max(NAME_MAX) }));
export type Saved = FxGraph & { name: string };

function read(): Saved[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    // (one that cannot be read does not take the others with it)
    return Array.isArray(list) ? list.flatMap((x) => { const p = One.safeParse(x); return p.success ? [p.data as Saved] : []; }).slice(0, SAVED_MAX) : [];
  } catch {
    return [];
  }
}
let list: readonly Saved[] = typeof localStorage === 'undefined' ? [] : read();
const listeners = new Set<() => void>();
const put = (next: readonly Saved[]) => {
  list = next;
  saveLocal(KEY, JSON.stringify(list));
  for (const l of listeners) l();
};
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export const savedEffects = {
  get: () => list,
  subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  has: (name: string) => list.some((x) => same(x.name, name.trim())),
  /** The same name again: replaces it. False: no name, or the list is full. */
  save(g: FxGraph, name: string): boolean {
    const n = name.trim().slice(0, NAME_MAX);
    const rest = list.filter((x) => !same(x.name, n));
    if (!n || rest.length >= SAVED_MAX) return false;
    put([{ ...g, name: n }, ...rest]);
    return true;
  },
  /** Returns the list from before, for Undo. */
  remove(name: string): readonly Saved[] {
    const was = list;
    put(list.filter((x) => !same(x.name, name)));
    return was;
  },
  restore: put,
};
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function')
  window.addEventListener('storage', (e) => { if (e.key === KEY) { list = read(); for (const l of listeners) l(); } }); // (another tab)
export const useSavedEffects = () => useSyncExternalStore(savedEffects.subscribe, savedEffects.get);
