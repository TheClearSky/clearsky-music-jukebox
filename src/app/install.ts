import { useSyncExternalStore } from 'react';

/**
 * "Install app" (Settings). Chrome and Edge offer an install by an event, which can come before the first screen: it is
 * kept here from the start, and their own banner is held back (nothing pops up by itself).
 */
type Offer = Event & { prompt(): Promise<unknown> };
let offer: Offer | null = null;
let installed = false;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    offer = e as Offer;
    tell();
  });
  window.addEventListener('appinstalled', () => {
    offer = null;
    installed = true;
    tell();
  });
}

/** What Settings shows: the key, the line for iPhone and iPad (they have no such offer), or nothing. */
export type InstallView = 'key' | 'iphone' | null;
export function installView(o: { installed: boolean; offered: boolean; ua: string; platform: string; touch: number }): InstallView {
  if (o.installed) return null;
  if (o.offered) return 'key';
  // (an iPad calls itself a Mac; no Mac has a touch screen)
  return /iPhone|iPad|iPod/.test(o.ua) || (o.platform === 'MacIntel' && o.touch > 1) ? 'iphone' : null;
}

const now = (): InstallView =>
  installView({
    installed: installed || matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true,
    offered: !!offer,
    ua: navigator.userAgent,
    platform: navigator.platform,
    touch: navigator.maxTouchPoints,
  });

export const useInstallView = (): InstallView => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), now, () => null);

/** The browser's own question. An offer can be used once; the browser makes a new one later if the answer was no. */
export async function install(): Promise<void> {
  const o = offer;
  offer = null;
  await o?.prompt().catch(() => {});
  tell();
}
