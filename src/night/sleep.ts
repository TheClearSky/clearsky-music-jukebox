/**
 * The sleep timer: when the music of THIS device fades and stops. Pure: clock, player and session are handed in
 * (sleep.door.tsx), so the tests run a night in a moment.
 *
 * The fade is given to the audio clock in one go and looked at again with every tick: a page whose timers are slow (a phone
 * with its screen off) is silent in time all the same. The volume is never touched.
 */
export type SleepEnd = { by: 'time'; at: number } | { by: 'song' } | { by: 'queue' };
export type Look = {
  /** This device plays the session's mix: the others go on without it. */
  remote: boolean;
  /** It makes sound now. */
  playing: boolean;
  /** Seconds until the playing song gives way to the next one; null: not known. */
  left: number | null;
  /** Nothing waits behind it. */
  last: boolean;
  /** The session's song. */
  sid: string | null;
  /** On Local: the player still holds the order to stop after this song or the queue. */
  armed: boolean;
};
export type View = { end: SleepEnd; /** Seconds until it stops, where it is known. */ left: number | null; fading: boolean };
export type Kept = { end: SleepEnd; /** It was fading. */ low: boolean; at: number };
export type Deps = {
  now(): number;
  look(): Look;
  fadeSec(): number;
  /** The night level (0 to 1), reached in `sec`. */
  level(to: number, sec: number): void;
  stopAfter(what: 'song' | 'queue' | null): void;
  /** Quiet here, without stopping anybody else. */
  stop(): Promise<void>;
  keep(k: Kept | null): void;
  show(v: View | null): void;
  /** Ten minutes are left. */
  soon(): void;
  /** It stopped by itself. */
  slept(remote: boolean): void;
};

/** The fade at the end of one song: shorter, it belongs to the song. */
export const SONG_FADE = 20;
const SOON = 600;
/** A timer without a time, and no music for this long: forgotten. (Else it would end tomorrow's first song.) */
const FORGET_MS = 10 * 60_000;
/** The level comes back with the next Play; without one after this long, when the last echo of an effect is over. */
const ECHO_MS = 6000;

export function createSleep(d: Deps) {
  let end: SleepEnd | null = null;
  /** When the running fade is through (ms). */
  let out: number | null = null;
  /** How loud it was when that fade began, and its length (s). */
  let from = 1, long = 1;
  /** The fade waits at this level: the music stands, or went back in the song. (On the audio clock it would go on to nothing,
   *  and the rest of the song would be silent.) */
  let low: number | null = null;
  let mark: { sid: string; left: number } | null = null;
  let told = false, heardAt = 0, keptAt = 0, going = false;
  /** It has stopped: the level is still low. */
  let after: { until: number; still: boolean } | null = null;
  const plain = (sec: number) => ((after = null), (out = low = null), d.level(1, sec));
  const fades = () => out !== null || low !== null;

  const leftOf = (l: Look): number | null => (!end ? null : end.by === 'time' ? (end.at - d.now()) / 1000 : end.by === 'song' || l.last ? l.left : null);
  const view = (l: Look) => d.show(end && { end, left: leftOf(l), fading: fades() });
  const keep = () => ((keptAt = d.now()), d.keep(end && { end, low: fades(), at: keptAt }));

  async function sleepNow(sec: number, remote: boolean) {
    end = mark = null;
    low = null;
    d.stopAfter(null);
    d.keep(null);
    if (sec) {
      d.level(0, sec);
      out = null;
      going = true;
      await new Promise((r) => setTimeout(r, sec * 1000));
      going = false;
      if (end) return; // (a length was pressed in this moment)
    }
    // (first, so that a Play right behind it is heard)
    after = { until: d.now() + ECHO_MS, still: false };
    await d.stop();
    if (!end) (d.show(null), d.slept(remote));
  }

  function tick() {
    const l = d.look(), t = d.now();
    if (after) {
      if (!l.playing) after.still = true;
      if ((l.playing && after.still) || t >= after.until) plain(0.05);
    }
    if (!end) return;
    if (l.playing) heardAt = t;
    if (end.by !== 'time') {
      if (t - heardAt > FORGET_MS) return cancel();
      if (l.remote) {
        // The mix goes on: this device leaves it at the song's end, or when somebody brought another song before that.
        const due = end.by === 'song' || l.last;
        if (mark && (l.sid !== mark.sid || (mark.left < 2 && (l.left ?? 0) > mark.left + 5))) return void sleepNow(0.3, true);
        mark = due && l.sid ? { sid: l.sid, left: l.left ?? Infinity } : null;
        if (due && l.playing && l.left !== null && l.left <= 0.35) return void sleepNow(0.1, true);
      } else {
        mark = null;
        // (the player stopped by itself: nothing more to do than to remember it)
        if (!l.armed) return void sleepNow(0, false);
      }
    }
    const left = leftOf(l), want = end.by === 'song' ? SONG_FADE : d.fadeSec();
    if (end.by === 'time') {
      if (left! <= 0) return void sleepNow(l.playing && out === null ? 0.3 : 0, l.remote);
      if (left! > SOON + 30) told = false;
      else if (!told) ((told = true), left! > SOON - 60 && d.soon());
    }
    if (left === null || left > want + 1) fades() && plain(2);
    else if (left <= want) {
      const off = out !== null && Math.abs(out - t - left * 1000) > 1500, is = Math.min(1, Math.max(0, left / want));
      if (out !== null && ((end.by !== 'time' && !l.playing) || (off && is > (from * (out - t)) / 1000 / long + 0.05))) {
        // (never lower than it was: a fade that began late was still louder than its place says)
        low = Math.max(is, off ? 0 : Math.min(1, (from * left) / long));
        out = null;
        d.level(low, 0.3);
        keep();
      } else if (l.playing && (out === null || off)) {
        // (also after a jump forward in the song: from the level it has now)
        from = low ?? (out === null ? 1 : Math.max(0, (from * (out - t)) / 1000 / long));
        long = Math.max(0.01, left);
        out = t + left * 1000;
        low = null;
        d.level(0, left);
        keep();
      }
    }
    if (t - keptAt > 30_000) keep();
    view(l);
  }

  function cancel() {
    if (!end) return;
    end = mark = null;
    d.stopAfter(null);
    d.keep(null);
    plain(2);
    d.show(null);
  }

  const start = (e: SleepEnd) => {
    if (fades() || after || going) plain(2);
    end = e;
    mark = null;
    heardAt = d.now();
    told = e.by === 'time' && e.at - heardAt <= (SOON + 30) * 1000;
    d.stopAfter(e.by === 'time' ? null : e.by);
    keep();
    tick();
  };
  return {
    start,
    cancel,
    tick,
    get: () => end,
    /** Something is still to be done: the clock has to tick. */
    busy: () => end !== null || after !== null || going,
    now: () => end && sleepNow(1.5, d.look().remote),
    /** More minutes: from the time it has, or from the end of this song. */
    add(min: number) {
      if (!end || end.by === 'queue') return;
      const from = end.by === 'time' ? end.at : d.now() + (d.look().left ?? 0) * 1000;
      start({ by: 'time', at: from + min * 60_000 });
    },
    /** After a reload. A time that is over, or a timer that lay too long: nothing. */
    goOn(k: Kept) {
      if (k.end.by === 'time' ? k.end.at <= d.now() : d.now() - k.at > FORGET_MS) return d.keep(null);
      start(k.end);
      // (the music comes back as quiet as it was, not loud in the middle of a fade)
      const left = leftOf(d.look());
      if (k.low && out === null && left !== null) d.level((low = Math.max(0, Math.min(1, left / (k.end.by === 'song' ? SONG_FADE : d.fadeSec())))), 0);
    },
  };
}

const minutes = (sec: number) => {
  const m = Math.ceil(sec / 60 - 0.01), h = Math.floor(m / 60);
  return !h ? `${m} min` : m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
};
export function words(v: View): string {
  const when = v.end.by === 'song' ? 'after this song' : v.end.by === 'queue' ? 'after the queue' : v.left !== null && v.left > 60 ? `in ${minutes(v.left)}` : 'in less than a minute';
  return v.fading ? `${when}, getting quieter` : when;
}
