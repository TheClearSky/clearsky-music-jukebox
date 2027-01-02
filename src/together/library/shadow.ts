import type { LibRow } from './protocol';
import type { QueueMsg, Timeline } from './timeline';

/**
 * The host cannot be heard (a phone between two networks, the host's page reloads) and the playing song ends: this device
 * goes on with the next song of the queue, as the host last told it, when that song is here to its end. It is a guess: the
 * room may have paused or skipped meanwhile, so the host's first word always wins, and nothing about it is reported.
 */
/** The host sends its timeline every second: silent for this long, it is away. */
export const QUIET_MS = 3000;
/** The host's own change of songs takes about this long (its devices get ready). */
export const GAP_MS = 600;
export const LEAD_MS = 300;
/** Nobody listens to a room that is gone for ever. (A phone under a pillow does for hours: it was 10 minutes.) */
export const ALONE_MAX_MS = 6 * 3_600_000;
/** Paused here while the host was away: so long after its return the sound waits for that press to reach it. */
export const PRESS_MS = 4000;

export type ShadowDeps = {
  /** ms since the host's last timeline; null: it was never heard, or this device is the host. */
  quietMs: () => number | null;
  /** The songs after this timeline's (comingSids). */
  coming: (tl: Timeline) => string[];
  rowOf: (sid: string) => LibRow | null;
  /** How fast a song goes by its effects; null: they are not known here. */
  speedOf: (row: LibRow) => number | null;
  /** The screens look again. */
  changed: () => void;
};

/** The songs that come after the timeline's one. The queue counts only when it is the one the timeline speaks of. */
export function comingSids(tl: Timeline, q: QueueMsg): string[] {
  const sid = tl.row?.src[0]?.sid;
  if (!sid || !tl.nx) return [];
  const told = q.epoch === tl.epoch && q.rev === tl.qr && q.ord[q.i] === sid ? [...q.next.map((r) => r.sid), ...(tl.rp === 'all' ? (q.rd ?? []) : [])] : [];
  return told[0] === tl.nx ? told : [tl.nx];
}
