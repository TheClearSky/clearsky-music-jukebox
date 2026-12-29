/**
 * Listening log (research/product.md 4.3). One row per play instance. Pure: the caller passes timestamps,
 * so the accounting is unit-tested. "Heard" is real playing time x rate, never position deltas
 * (a seek to 90 % is not 90 % listened; Snae counted max position).
 */
export type EndReason = 'completed' | 'next' | 'prev' | 'picked-other' | 'stopped' | 'error' | 'recovered' | /** Drop mode crossed over to the next song: neither played out nor skipped. */ 'blended';
export type SourceKind = 'songs' | 'album' | 'artist' | 'folder' | 'search' | 'playlist' | 'liked' | 'radio' | 'queue' | 'chat' | 'resume';

export type PlayRow = {
  v: 1;
  /** Start, epoch ms; tz = local UTC offset in minutes at the start (hour-of-day survives travel/DST). */
  t0: number;
  tz: number;
  trackKey: string;
  /** Track duration ms; start position ms. */
  d: number;
  p0: number;
  heard: number;
  wall: number;
  maxPos: number;
  end: EndReason;
  /** A skip = ended by the user before min(30 s, 50 %) was heard. */
  skip: boolean;
  /** Counts as a play (Last.fm rule): track > 30 s and heard >= min(4 min, 50 %). */
  counted: boolean;
  seeks: number;
  pauses: number;
  src: SourceKind;
  shuffle: boolean;
  repeat: 'off' | 'all' | 'one';
  /** Volume 0-100 at the start; playback rate x100. */
  vol: number;
  rate: number;
  device: 'phone' | 'tablet' | 'desktop';
  installed: boolean;
  /** ms heard while the page was hidden (lock screen / background). */
  bg: number;
  session: number;
  /** M13 WP-D (Q6 A): a song from another device in Listen together, logged to this listener's own history by its
   *  trackKey and marked "in a session" (never logged on the owner's behalf). Absent on every other play. */
  inSession?: true;
};

export type PlayContext = Pick<PlayRow, 'trackKey' | 'd' | 'src' | 'shuffle' | 'repeat' | 'vol' | 'device' | 'installed' | 'session' | 'inSession'>;

export class PlayTracker {
  private row: Omit<PlayRow, 'end' | 'skip' | 'counted'>;
  private playingSince: number | null = null;
  private rateNow = 1;
  private hidden = false;

  constructor(ctx: PlayContext, now: number, startPosMs: number, tzOffsetMin: number) {
    this.row = { v: 1, t0: now, tz: tzOffsetMin, p0: Math.round(startPosMs), heard: 0, wall: 0, maxPos: Math.round(startPosMs), seeks: 0, pauses: 0, rate: 100, bg: 0, ...ctx };
  }

  private accrue(now: number) {
    if (this.playingSince === null) return;
    const ms = Math.max(0, now - this.playingSince) * this.rateNow;
    this.row.heard += ms;
    if (this.hidden) this.row.bg += ms;
    this.playingSince = now;
  }

  playing(now: number) {
    if (this.playingSince === null) this.playingSince = now;
  }
  paused(now: number, userPause: boolean) {
    this.accrue(now);
    this.playingSince = null;
    if (userPause) this.row.pauses++;
  }
  seeked(now: number, toPosMs: number) {
    this.accrue(now);
    this.row.seeks++;
    this.position(toPosMs);
  }
  position(posMs: number) {
    if (posMs > this.row.maxPos) this.row.maxPos = Math.round(posMs);
  }
  rateChanged(now: number, rate: number) {
    this.accrue(now);
    this.rateNow = rate;
    this.row.rate = Math.round(rate * 100);
  }
  visibility(now: number, hidden: boolean) {
    this.accrue(now);
    this.hidden = hidden;
  }

  /** A snapshot that can be stored as a crash-recovery checkpoint (end = 'recovered'). */
  checkpoint(now: number): PlayRow {
    this.accrue(now);
    return finish({ ...this.row, wall: now - this.row.t0 }, 'recovered');
  }

  end(now: number, reason: EndReason): PlayRow {
    this.accrue(now);
    this.playingSince = null;
    return finish({ ...this.row, wall: now - this.row.t0 }, reason);
  }
}

export function finish(r: Omit<PlayRow, 'end' | 'skip' | 'counted'>, end: EndReason): PlayRow {
  const heard = Math.round(r.heard);
  const userEnded = end === 'next' || end === 'prev' || end === 'picked-other';
  return {
    ...r,
    heard,
    bg: Math.round(r.bg),
    end,
    skip: userEnded && heard < Math.min(30_000, r.d * 0.5),
    // (drop mode plays only a part on purpose: hearing that part is the play)
    counted: r.d > 30_000 && heard >= Math.min(end === 'blended' ? 20_000 : 240_000, r.d * 0.5),
  };
}

/** Daily rollup, keyed by the LOCAL date of the play's start. Rebuildable from `plays`. */
export type DailyRollup = {
  day: string;
  heard: number;
  plays: number;
  skips: number;
  hours: number[];
  byTrack: Record<string, [heard: number, plays: number, skips: number]>;
  firstT: number;
  lastT: number;
};

export function localDay(t: number, tzOffsetMin: number): { day: string; hour: number } {
  const d = new Date(t - tzOffsetMin * 60_000);
  return { day: d.toISOString().slice(0, 10), hour: d.getUTCHours() };
}

export function addToRollup(prev: DailyRollup | undefined, row: PlayRow): DailyRollup {
  const { day, hour } = localDay(row.t0, row.tz);
  const r: DailyRollup = prev ? { ...prev, hours: [...prev.hours], byTrack: { ...prev.byTrack } } : { day, heard: 0, plays: 0, skips: 0, hours: Array(24).fill(0), byTrack: {}, firstT: row.t0, lastT: row.t0 };
  r.heard += row.heard;
  r.plays += row.counted ? 1 : 0;
  r.skips += row.skip ? 1 : 0;
  r.hours[hour] += row.heard;
  const t = r.byTrack[row.trackKey] ?? [0, 0, 0];
  r.byTrack[row.trackKey] = [t[0] + row.heard, t[1] + (row.counted ? 1 : 0), t[2] + (row.skip ? 1 : 0)];
  r.firstT = Math.min(r.firstT, row.t0);
  r.lastT = Math.max(r.lastT, row.t0);
  return r;
}

/** Device class from the browser (coarse pointer + small screen = phone). */
export function deviceClass(): PlayRow['device'] {
  if (typeof matchMedia === 'undefined') return 'desktop';
  const coarse = matchMedia('(pointer: coarse)').matches;
  const short = Math.min(screen.width, screen.height);
  return coarse ? (short < 600 ? 'phone' : 'tablet') : 'desktop';
}
