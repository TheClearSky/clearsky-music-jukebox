/**
 * When each member last said something in the running session (the host's timeline every second, a guest's report every two). It
 * comes over the relay too, so it tells a device that is away from one that is only not connected directly: reconnecting to a
 * device that is away builds nothing and uses up the try (2026-12-30: in 2 of 3 logged drops, 12 s more silence).
 */
/**
 * The time of this session: the wall clock, which never goes back. A clock that is set back while music plays (the system sets it by the network,
 * a person corrects it) moved the song back with it, to its start at worst, and it stood there until the clock had caught up. A clock that jumps
 * forward cannot be told from a device that slept, so that one counts. Kept for a reload of the tab.
 */
const KEPT = 'clearsky-music-jukebox-session-clock';
let ahead = 0;
try {
  ahead = Number(sessionStorage.getItem(KEPT)) || 0;
} catch {
  // no storage
}
let gap: number | null = null;
export function roomNow(): number {
  const wall = Date.now(), g = wall - performance.now();
  if (gap !== null && g < gap - 250) {
    ahead += Math.round(gap - g);
    try {
      sessionStorage.setItem(KEPT, String(ahead));
    } catch {
      // no storage
    }
  }
  gap = g;
  return wall + ahead;
}
const last = new Map<string, number>();
export const heard = {
  from: (member: string, at = roomNow()) => void last.set(member, at),
  /** ms since the last of these was heard; null: none of them ever was. */
  silent(members: readonly string[], now = roomNow()): number | null {
    const at = Math.max(...members.map((m) => last.get(m) ?? -Infinity));
    return Number.isFinite(at) ? now - at : null;
  },
  clear: () => last.clear(),
};
