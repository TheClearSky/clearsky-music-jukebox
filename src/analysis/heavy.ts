import type { Track } from '@/library/model';

/** Longer than this is not decoded in the background: a whole file is unpacked into memory at once (about 10 MB a
 * minute of stereo), and a two-hour mix can take a phone's tab down at every visit. */
export const MAX_BACKGROUND_MS = 25 * 60_000;
/** For a file whose tags give no length. */
const MAX_BACKGROUND_BYTES = 60 * 1024 * 1024;
export const tooLongToAnalyse = (t: Pick<Track, 'durationMs' | 'sizeBytes'>) => (t.durationMs > 0 ? t.durationMs > MAX_BACKGROUND_MS : t.sizeBytes > MAX_BACKGROUND_BYTES);

/** 2027-01-01 "I also notice noise, on my pc": work nobody waits for holds back while music plays (a song every few minutes
 * then, so that it still gets done for somebody who always listens). */
export const PLAYING_GAP_MS = 4 * 60_000;
let isPlaying: () => boolean = () => false;
let lastTurn = -Infinity;
export const watchPlaying = (f: () => boolean) => void (isPlaying = f);
/** May the next such job start now? (yes = its turn is used up) */
export function playingTurn(now = performance.now()): boolean {
  if (isPlaying() && now - lastTurn < PLAYING_GAP_MS) return false;
  lastTurn = now;
  return true;
}

let chain: Promise<unknown> = Promise.resolve();
/** Run `fn` when no other heavy background job runs (a FIFO lock over the song analysis, sound profiles and CLAP). */
export function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}
