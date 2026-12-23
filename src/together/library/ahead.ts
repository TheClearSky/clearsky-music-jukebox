/**
 * Fetching ahead (2026-12-23: a long pause after every skip in a session). A song starts when EVERY device has its start (the
 * ready gate), and nothing was fetched before it was its turn: 4 s on one PC, 8 s on a slow link.
 *
 * Every way a song can start, and what makes it quick:
 *   Next, the song's end, a song that is skipped (its owner went, it can't play)   the next two of the queue
 *   "Play next", play now from the queue, remove, shuffle, on ANY device           the queue changes; every device has it
 *   Repeat all at the end of the list                                              the host names the first song as next
 *   Previous, Repeat one, Play again                                               was just played: its bytes are kept
 *   a tap on a song of the mix or the queue, the "Replace the queue?" question     `soon`: said to every device on hover,
 *                                                                                  touch or focus, before the tap counts
 *   Back to Remote, a late joiner, a reload                                        joins mid-song: nothing to know before
 *
 * The rules, pure: the playing song comes first, always; then the start of what may come, then the rest. One song at a
 * time, so each comes as fast as the link allows. A device on Local fetches nothing.
 */
export const AHEAD_SONGS = 2;
/** The start of a song, bytes: an element says "ready" after 2.5-4 MB of a file with a big cover in front (measured). */
export const HEAD_BYTES = 4 * 1024 * 1024;
/** The playing song is safe with this many seconds here. */
export const SAFE_S = 20;
/** A bigger file is not fetched whole before its turn. */
export const WHOLE_MAX_BYTES = 100 * 1024 * 1024;
export const SOON_MS = 10_000;
export const SOON_MAX = 3;

/** `bytes` = up to where (null: all of it). `prio`: 1 = before the rest of the playing song, 3 = after it. */
export type AheadItem = { sid: string; bytes: number | null; prio: 1 | 3 };
/** How much of a song is here: bytes from its start, and whether nothing more will come (done, own file, or it failed). */
export type AheadHave = { size: number; here: number; over: boolean };

export function planAhead(x: {
  now: { sid: string; ahead: number; toEnd: boolean } | null;
  /** The songs that wait, the next one first. */
  next: readonly string[];
  soon: readonly string[];
  /** The song before this one. */
  last?: string | null;
  have: (sid: string) => AheadHave;
  /** The user asked the browser to save data: only the next song. */
  save?: boolean;
}): AheadItem | null {
  if (x.now && !x.now.toEnd && x.now.ahead < SAFE_S) return null;
  const nowSid = x.now?.sid;
  const next = [...new Set(x.next)].filter((s) => s !== nowSid).slice(0, x.save ? 1 : AHEAD_SONGS);
  const soon = [...new Set(x.soon)].filter((s) => s !== nowSid).slice(0, SOON_MAX);
  for (const sid of [...soon, ...next]) {
    const h = x.have(sid);
    if (!h.over && h.here < Math.min(HEAD_BYTES, h.size || HEAD_BYTES)) return { sid, bytes: HEAD_BYTES, prio: 1 };
  }
  for (const sid of [...next, ...(x.last && x.last !== nowSid && x.have(x.last).here > 0 ? [x.last] : [])]) {
    const h = x.have(sid);
    if (!h.over && h.size <= WHOLE_MAX_BYTES) return { sid, bytes: null, prio: 3 };
  }
  return null;
}

/** Songs somebody is about to play (a pointer rests on one, a question about it is open): each counts for SOON_MS. */
export function createSoon(now: () => number = Date.now) {
  const until = new Map<string, number>();
  return {
    /** True when it says something new. */
    add(sids: readonly string[]): boolean {
      let fresh = false;
      for (const s of sids.slice(0, SOON_MAX)) {
        // (said again only when half its time is gone: a pointer that moves around is not a message each time)
        if ((until.get(s) ?? 0) - now() > SOON_MS / 2) continue;
        until.delete(s);
        until.set(s, now() + SOON_MS);
        fresh = true;
      }
      return fresh;
    },
    /** The latest first. */
    list(): string[] {
      for (const [s, t] of until) if (t <= now()) until.delete(s);
      return [...until.keys()].reverse().slice(0, SOON_MAX);
    },
  };
}
