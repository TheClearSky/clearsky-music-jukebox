import { blockOf, blockSpan } from '../bytes/blocks';

/**
 * M13 WP-G, the lifecycle rules of the session library (pure: no DOM, no network; the clock is handed in, so the tests
 * drive everything with made-up times). Who decides: the HOST, always.
 *
 *   left     the member is no longer in the room (it pressed Leave) -> its songs stay listed as `left`; what the host holds
 *            of them still plays (attach.ts). Removed by the host -> its songs go at once
 *   dropped  the member is still in the room but nothing reaches it (a reload, a Wi-Fi blip, a frozen phone)
 *            -> its songs stay listed as `away` for DROP_GRACE_MS, then they count as `left`
 *   back     it is reachable again inside the grace period -> its songs are available again, the same sids
 *
 * A song whose owner is gone while it plays: another owner with the same bytes takes over, else every device plays what
 * it already holds, and the host skips SKIP_LEAD_MS before the first device would run dry (`runOutAt`).
 */

/**
 * How long a dropped member's songs count as `away`, not `left`. 30 s: longer than what a normal return takes (a reload comes back in
 * 1-5 s, a Wi-Fi blip of 5-10 s plus a new connection in 10-20 s), and equal to the time easy-peer-room itself needs to give up
 * on a silent member, so "away" never outlives the library's own doubt by much. It costs no silence: playback decides
 * on the bytes held, not on this clock. A member that returns later re-announces its songs by itself. Knob `dropGraceMs`.
 */
export const DROP_GRACE_MS = 30_000;
/** Q4 "the host leaves = the session ends" for a host that never says goodbye (its tab or machine died): a guest cannot
 *  tell that from a reload, so it keeps its songs and waits this long, then leaves and wipes. Knob `hostAwayEndMs` (0 = never). */
export const HOST_AWAY_END_MS = 10 * 60_000;
/** The skip happens this long before the first device runs out of bytes. */
export const SKIP_LEAD_MS = 1500;
/** A lost owner is believed only after this long (a connection being replaced blinks for a moment). */
export const LOST_SETTLE_MS = 1000;
/** Song seconds kept in reserve: bytes -> seconds is an estimate (a variable bit rate song is not linear). */
export const HOLD_MARGIN_S = 2;

/* ---------------- dropped vs left ---------------- */
export type PresenceStep = {
  /** No longer in the room: prune now. */
  left: string[];
  /** In the room, not reachable, inside the grace period. */
  away: string[];
  /** Was away, reachable again. */
  back: string[];
  /** Away for longer than the grace period: prune now. */
  expired: string[];
};
export class Presence {
  private readonly since = new Map<string, number>();
  constructor(readonly graceMs = DROP_GRACE_MS) {}
  step(now: number, owners: Iterable<string>, members: ReadonlySet<string>, online: ReadonlySet<string>): PresenceStep {
    const out: PresenceStep = { left: [], away: [], back: [], expired: [] };
    for (const o of new Set(owners)) {
      if (!members.has(o)) (this.since.delete(o), out.left.push(o));
      else if (online.has(o)) this.since.delete(o) && out.back.push(o);
      else {
        const t = this.since.get(o) ?? now;
        this.since.set(o, t);
        if (now - t >= this.graceMs) (this.since.delete(o), out.expired.push(o));
        else out.away.push(o);
      }
    }
    return out;
  }
  awayMs(owner: string, now: number): number | null {
    const t = this.since.get(owner);
    return t === undefined ? null : now - t;
  }
  clear() {
    this.since.clear();
  }
}

/* ---------------- what a device can still play ---------------- */
export type Held = { ahead: number; toEnd: boolean };
/**
 * How far this device can play from `posSec` with the bytes it holds: song seconds ahead (an estimate from the average
 * bit rate, minus HOLD_MARGIN_S), and whether it holds everything from here to the end.
 */
export function heldAhead(x: { posSec: number; durSec: number; size: number; block: number; has: (i: number) => boolean }): Held {
  if (!(x.durSec > 0) || !(x.size > 0)) return { ahead: 0, toEnd: false };
  const at = Math.min(x.size - 1, Math.max(0, Math.floor((x.posSec / x.durSec) * x.size)));
  const n = Math.ceil(x.size / x.block);
  let i = blockOf(at, x.block);
  if (!x.has(i)) return { ahead: 0, toEnd: false };
  while (i < n && x.has(i)) i++;
  const left = Math.max(0, x.durSec - x.posSec);
  if (i >= n) return { ahead: left, toEnd: true };
  const end = blockSpan(i, x.size, x.block)[0];
  return { ahead: Math.max(0, Math.min(left, (end / x.size) * x.durSec - x.posSec - HOLD_MARGIN_S)), toEnd: false };
}

export type HoldReport = { at: number; ahead: number; toEnd: boolean };
/**
 * When (ms) the room runs out of the playing song, from each device's last report: Infinity = every device can play to the end.
 * A device that holds nothing playable is not counted (it is silent already; it joins at the next song).
 * 'first' (default): the moment the FIRST device runs dry, so nobody hears a stall. 'last': play on while anyone can.
 * null = nobody can play any more.
 */
export function runOutAt(reports: readonly HoldReport[], rate: number, how: 'first' | 'last' = 'first'): number | null {
  const ends = reports.filter((r) => r.toEnd || r.ahead >= 1).map((r) => (r.toEnd ? Infinity : r.at + (r.ahead / Math.max(0.25, rate)) * 1000));
  if (!ends.length) return null;
  return how === 'first' ? Math.min(...ends) : Math.max(...ends);
}

/* ---------------- a file on the owner's device ---------------- */
export type FileMark = { size: number; mod: number };
/** F7: is this still the file that was shared? (The same size and time with other bytes is caught by the block hash.) */
export const sameFile = (a: FileMark, b: FileMark) => a.size === b.size && a.mod === b.mod;
