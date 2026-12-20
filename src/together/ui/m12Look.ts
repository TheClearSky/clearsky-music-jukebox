import { useSyncExternalStore } from 'react';

/**
 * M12 WP6: where the guest powers live on screen. The default (APP_M12) is the app's; picker round m12r1 boards switch
 * it (ids FROZEN: m12r1-a = the default, m12r1-b, m12r1-c).
 *   panel   the HOST's powers panel in the Listen together popover:
 *             a  preset keys + one line, the nine powers in a fold, guests listed with "Exception…"
 *             b  a ledger: one table, a row per power, a column for the session and one per guest (tap a cell)
 *             c  preset cards: four big paper cards with their powers as chips; a guest's exception as chips
 *   remote  the GUEST's remote playlist page (Playlists tab) and its search:
 *             a  search on top, a ⋯ on each row opens its actions under it
 *             b  action keys on every row, always in sight; search as a bar pinned at the page's foot
 *             c  search first (results take the top), tap a row to select it, one action bar at the foot
 */
export type PanelLook = 'a' | 'b' | 'c';
export type RemoteLook = 'a' | 'b' | 'c';
export type M12Look = { panel: PanelLook; remote: RemoteLook };

/** The app's default until the owner picks (m12r1-a). One switch. */
export const APP_M12: M12Look = { panel: 'a', remote: 'a' };

/**
 * Small fixes (M14 leftovers item 10, 2026-12-19). keyColumns: look b's row keys stay in their columns (an empty cell
 * where the first / last row of a part has no Move up / Move down; before, Remove and the others shifted by one).
 * false = the old rows.
 */
export const remoteFit = { keyColumns: true };

/** Look b's columns for a queue row (Now has no keys; a search result's three keys are always all there). */
export const QUEUE_COLS = ['Play now', 'Play next', 'Move up', 'Move down', 'Remove'] as const;
/** A queue row's keys in QUEUE_COLS order, `null` = the empty cell; anything else (or the switch off) unchanged. */
export function keyColumns<A extends { label: string; op: string }>(acts: readonly A[]): (A | null)[] {
  if (!remoteFit.keyColumns || !acts.some((a) => a.op === 'remove')) return [...acts];
  return QUEUE_COLS.map((l) => acts.find((a) => a.label === l) ?? null);
}

let look: M12Look = APP_M12;
const subs = new Set<() => void>();
export const m12Look = {
  get: () => look,
  subscribe: (l: () => void) => (subs.add(l), () => void subs.delete(l)),
  /** Boards only (the app never calls it). */
  set(v: M12Look) {
    look = v;
    subs.forEach((l) => l());
  },
};
export const useM12Look = () => useSyncExternalStore(m12Look.subscribe, m12Look.get);
