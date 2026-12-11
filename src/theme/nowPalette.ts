import { useSyncExternalStore, type CSSProperties } from 'react';
import { coverUrl } from '@/library/store';
import { playerStore } from '@/player/player';
import { stageSafe } from '@/stage/variants';
import { DEFAULT_PALETTE, extractPalette, rgbCss, type Palette } from './palette';

/**
 * The palette of the PLAYING cover, for the player bar (CSS variables) and the 3D stages (nowPalette.get()).
 * Covers are decoded once at 48x48 and cached by cover id. Starts on first use; follows the player store.
 */
const cache = new Map<string, Promise<Palette>>();
function paletteOf(coverId: string): Promise<Palette> {
  let p = cache.get(coverId);
  if (!p) {
    p = (async () => {
      const url = await coverUrl(coverId);
      if (!url) return DEFAULT_PALETTE;
      const blob = await (await fetch(url)).blob();
      const bmp = await createImageBitmap(blob, { resizeWidth: 48, resizeHeight: 48, resizeQuality: 'low' });
      const cv = new OffscreenCanvas(48, 48);
      const g = cv.getContext('2d', { willReadFrequently: true });
      if (!g) return DEFAULT_PALETTE;
      g.drawImage(bmp, 0, 0);
      bmp.close();
      return extractPalette(g.getImageData(0, 0, 48, 48).data);
    })().catch(() => DEFAULT_PALETTE);
    cache.set(coverId, p);
  }
  return p;
}

let current: Palette = DEFAULT_PALETTE;
let wanted: string | null = null;
let started = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function follow() {
  const id = playerStore.get().track?.coverId ?? null;
  if (id === wanted) return;
  wanted = id;
  if (!id) {
    current = DEFAULT_PALETTE;
    emit();
    return;
  }
  void paletteOf(id).then((p) => {
    if (wanted !== id) return;
    current = p;
    emit();
  });
}
function start() {
  if (started) return;
  started = true;
  playerStore.subscribe(follow);
  follow();
}

export const nowPalette = {
  get(): Palette {
    start();
    return current;
  },
  subscribe(l: () => void) {
    start();
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

export function useNowPalette(): Palette {
  return useSyncExternalStore(nowPalette.subscribe, nowPalette.get);
}

/** The palette as CSS variables (registered with @property in proto.css, so they cross-fade between songs). */
export function paletteVars(p: Palette): CSSProperties {
  // Same no-green rule as the stage: a lime cover ("Aces") turned the bar green. Hue only; lightness (contrast) kept.
  const safe = (c: Palette['accent']) => stageSafe(c, false, 0.37);
  return { ['--cv-accent' as string]: rgbCss(safe(p.accent)), ['--cv-accent2' as string]: rgbCss(safe(p.accent2)), ['--cv-deep' as string]: rgbCss(safe(p.deep)) };
}
