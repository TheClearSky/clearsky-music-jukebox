import { useSyncExternalStore } from 'react';

/** Loaded with the page (react.slot.tsx), so it is only this: is there a session to react in, is the tray open, and the
 *  place in Now Playing. What reactions do is in store.ts, what they look like behind react.door.tsx. */
export type Hub = { on: boolean; open: boolean; /** Something has come that wants to be drawn. */ came: boolean; /** In Now Playing, while it is open. */ spot: HTMLElement | null };
let s: Hub = { on: false, open: false, came: false, spot: null };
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
