import { analysisQueue } from '@/analysis/analysisService';
import { playerStore } from '@/player/player';

/**
 * M5 background work, politely: ONE heavy job at a time across the M5 queues (sound profiles, CLAP), never while the
 * M9 analyser is busy with a song, never within 1.5 s of the user touching the page, never while the tab is hidden
 * and silent (Android freezes it anyway), and only in an idle moment.
 */
let lastTouch = 0;
if (typeof window !== 'undefined') {
  const touch = () => void (lastTouch = performance.now());
  for (const ev of ['pointerdown', 'wheel', 'keydown', 'touchmove']) window.addEventListener(ev, touch, { capture: true, passive: true });
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const idleCallback = (timeout: number) =>
  new Promise<void>((r) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => r(), { timeout }) : setTimeout(r, 0)));

/** Resolves when it is a good moment to start the next song's work. */
export async function heavyTurn(gapMs = 1500): Promise<void> {
  await sleep(gapMs);
  for (;;) {
    const busyM9 = analysisQueue().state().current !== null;
    const touched = performance.now() - lastTouch < 1500;
    const hiddenSilent = typeof document !== 'undefined' && document.hidden && !playerStore.get().playing;
    if (!busyM9 && !touched && !hiddenSilent) break;
    await sleep(1000);
  }
  await idleCallback(8000);
}

let chain: Promise<unknown> = Promise.resolve();
/** Run `fn` when no other M5 heavy job runs (a FIFO lock). */
export function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}
