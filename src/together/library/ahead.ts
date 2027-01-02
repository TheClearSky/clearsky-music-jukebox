/**
 * Fetching ahead (2026-12-23: a long pause after every skip in a session). A song starts when EVERY device has its start (the
 * ready gate), and nothing was fetched before it was its turn: 4 s on one PC, 8 s on a slow link.
 *
 * Every way a song can start, and what makes it quick:
 *   Next, the song's end, a song that is skipped (its owner went, it can't play)   the next ten of the queue
 *   "Play next", play now from the queue, remove, shuffle, on ANY device           the queue changes; every device has it
 *   Repeat all at the end of the list                                              the host names the first song as next
 *   Previous, Repeat one, Play again                                               was just played: its bytes are kept
 *   a tap on a song of the mix or the queue, the "Replace the queue?" question     `soon`: said to every device on hover,
 *                                                                                  touch or focus, before the tap counts
 *   a list or a search that came to rest, on ANY device (a phone has no hover)     `see`: the first rows on the screen
 *   Back to Remote, a late joiner, a reload                                        joins mid-song: nothing to know before
 *
 * The rules, pure: the playing song comes first, always; then the start (10 seconds) of what may come, the surest first.
 * One song at a time, so each comes as fast as the link allows. Fetched whole: the playing song, then the next ones in their
 * order (WHOLE_SONGS), so that a phone that loses its connection with the screen off plays on for long (shadow.ts). What is only on somebody's screen has a budget. A device on Local fetches nothing.
 */
export const AHEAD_SONGS = 10;
/** These two come right after the playing song has SAFE_S; the others when it has MORE_S. */
const AHEAD_FIRST = 2;
export const HEAD_S = 10;
/** The most a start may take. A song that needs more (a huge cover) is passed over, unless it is one of the first two. */
export const HEAD_BYTES = 4 * 1024 * 1024;
export const HEAD_MAX = 8 * 1024 * 1024;
const MARGIN = 128 * 1024;
/** The next song is fetched whole as soon as the playing one is here and all the starts are, up to this size (a skip makes
 *  one of them useless). */
export const NEXT_MAX_BYTES = 16 * 1024 * 1024;
/** 2027-01-03: a phone's page lost its internet 3.5 minutes after the screen went off, and had one more song. So many are
 * fetched whole, together up to this size. */
export const WHOLE_SONGS = 5;
export const WHOLE_BYTES = 60 * 1024 * 1024;
/** A bigger one when the playing song has less than this to go. */
export const NEAR_END_S = 45;
export const MORE_S = 60;
/** Songs on a screen: bytes in ten minutes. */
export const SEEN_BUDGET = 60 * 1024 * 1024;
export const SEEN_MS = 20_000;

/**
 * The bytes that hold the first HEAD_S seconds: whatever is in front of the sound (tags, the cover) and the seconds at the
 * song's average rate, with room for a variable one. `soundAt`: where the sound begins (null: not known yet).
 */
export function headBytes(size: number, ms: number, soundAt: number | null, speed = 1, /** Catchy mode: seconds in at which it starts. */ from = 0): number {
  const at = soundAt ?? 0;
  if (!(size > 0)) return HEAD_BYTES;
  if (!(ms > 0)) return Math.min(size, HEAD_BYTES);
  return Math.min(size, Math.ceil(at + ((from + HEAD_S * 1.25 * Math.max(1, speed)) * Math.max(0, size - at)) / (ms / 1000)) + MARGIN);
}
/** Where the sound begins, from the file's first block. Null: this kind of file does not say (or not in this block). */
export function soundStart(b: Uint8Array): number | null {
  const s = (at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
  const u32 = (at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
  if (b.length < 16) return null;
  if (s(0, 3) === 'ID3') return 10 + ((b[6] & 127) << 21 | (b[7] & 127) << 14 | (b[8] & 127) << 7 | (b[9] & 127)) + (b[5] & 16 ? 10 : 0);
  if (s(0, 4) === 'fLaC') {
    for (let at = 4; at + 4 <= b.length; ) {
      const last = (b[at] & 128) !== 0;
      at += 4 + (u32(at) & 0xffffff);
      if (last || at + 4 > b.length) return at;
    }
    return null;
  }
  if (s(4, 4) === 'ftyp') {
    for (let at = 0; at + 8 <= b.length; ) {
      const size = u32(at);
      if (s(at + 4, 4) === 'mdat') return at;
      if (size < 8) return null;
      if (at + size + 8 > b.length) return at + size;
      at += size;
    }
    return null;
  }
  return 0;
}
/** The playing song is safe with this many seconds here. */
export const SAFE_S = 20;
/** A bigger file is not fetched whole before its turn. */
export const WHOLE_MAX_BYTES = 100 * 1024 * 1024;
/** No byte of a start for this long: the others go on meanwhile. An owner that never answered is away; one that did is on a
 *  slow line, where the seconds before the first byte are other bytes on their way. */
export const stuckAfter = (answered: boolean) => (answered ? 25_000 : 5000);
export const SOON_MS = 10_000;
export const SOON_MAX = 3;

/** `bytes` = up to where (null: all of it). `prio`: 1 = before the rest of the playing song, 3 = after it. */
export type AheadItem = { sid: string; bytes: number | null; prio: 1 | 3 };
/** How much of a song is here: bytes from its start, and whether nothing more will come (done, own file, or it failed). */
export type AheadHave = { size: number; here: number; over: boolean; /** Bytes its first seconds take (headBytes). */ head?: number };

export function planAhead(x: {
  /** `left`: seconds to its end. `lost`: its owner is not here (nothing to wait for). */
  now: { sid: string; ahead: number; toEnd: boolean; left?: number; lost?: boolean } | null;
  /** The songs that wait, the next one first. */
  next: readonly string[];
  soon: readonly string[];
  /** On somebody's screen, at rest. */
  seen?: readonly string[];
  /** Bytes that may still be spent on those. */
  budget?: number;
  have: (sid: string) => AheadHave;
  /** The user asked the browser to save data: only the next two, and what somebody is about to play. */
  save?: boolean;
  /** A slow line: only the next two and what somebody is about to play, but the next one still whole. */
  few?: boolean;
  /** false: the next song whole only near the end of the playing one. */
  whole?: boolean;
}): AheadItem | null {
  if (x.now && !x.now.toEnd && !x.now.lost && x.now.ahead < SAFE_S) return null;
  const nowSid = x.now?.sid;
  const known = new Map<string, AheadHave>();
  const have = (sid: string) => known.get(sid) ?? (known.set(sid, x.have(sid)), known.get(sid)!);
  // (a song that cannot come at all does not take one of the ten places; one that is here does)
  const coming = [...new Set(x.next)].filter((s) => s !== nowSid && !(have(s).over && !have(s).here)).slice(0, AHEAD_SONGS);
  const next = coming.slice(0, x.save || x.few ? AHEAD_FIRST : AHEAD_SONGS);
  const soon = [...new Set(x.soon)].filter((s) => s !== nowSid).slice(0, SOON_MAX);
  const start = (sid: string, max: number, prio: 1 | 3): AheadItem | null => {
    const h = have(sid);
    const bytes = Math.min(h.head ?? HEAD_BYTES, h.size || HEAD_BYTES);
    if (h.over || h.here >= bytes || (bytes > max && max < HEAD_MAX)) return null;
    return { sid, bytes: Math.min(bytes, max), prio };
  };
  for (const sid of [...soon, ...next.slice(0, AHEAD_FIRST)]) {
    const it = start(sid, HEAD_MAX, 1);
    if (it) return it;
  }
  const first = next[0] ? have(next[0]) : null;
  if (first && !first.over && x.now?.left !== undefined && x.now.left < NEAR_END_S && first.size <= WHOLE_MAX_BYTES && !x.save) return { sid: next[0], bytes: null, prio: 3 };
  if (x.save || (x.now && !x.now.toEnd && !x.now.lost && x.now.ahead < MORE_S)) return null;
  for (const sid of next.slice(AHEAD_FIRST)) {
    const it = start(sid, HEAD_BYTES, 3);
    if (it) return it;
  }
  if (x.now?.toEnd && x.whole !== false) {
    let sum = 0;
    for (const sid of coming.slice(0, x.few ? 1 : WHOLE_SONGS)) {
      const h = have(sid);
      if (!(h.size > 0) && h.over) continue; // (it was never to come: an own file, or nobody has it)
      if (!(h.size > 0) || h.size > NEXT_MAX_BYTES || (sum += h.size) > WHOLE_BYTES) break;
      if (!h.over) return { sid, bytes: null, prio: 3 };
    }
  }
  for (const sid of new Set(x.few ? [] : (x.seen ?? []))) {
    if (sid === nowSid) continue;
    const it = start(sid, HEAD_BYTES, 3);
    if (it && it.bytes! - have(sid).here <= (x.budget ?? Infinity)) return it;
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
