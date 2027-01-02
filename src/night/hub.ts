import { useSyncExternalStore, type ComponentType } from 'react';

/** Loaded with the page (sleep.slot.tsx), so it is only this: what the moon key says, and its panel once its door was
 *  opened. What sleep does is in sleep.ts, behind sleep.door.tsx. */
export type Hub = { /** "in 24 min" while it runs. */ says: string | null; Panel: ComponentType | null };
let s: Hub = { says: null, Panel: null };
const listeners = new Set<() => void>();
export const hub = {
  get: () => s,
  set(p: Partial<Hub>) {
    if (Object.entries(p).every(([k, v]) => s[k as keyof Hub] === v)) return;
    s = { ...s, ...p };
    [...listeners].forEach((l) => l());
  },
  subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
};
export const useHub = () => useSyncExternalStore(hub.subscribe, hub.get);

/** Where a running timer waits for a reload of this tab. */
export const KEPT = 'clearsky-music-jukebox-sleeping';
export const isKept = () => {
  try {
    return sessionStorage.getItem(KEPT) !== null;
  } catch {
    return false; // (no storage)
  }
};
