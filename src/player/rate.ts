import type { Sound } from './sound';

/**
 * M14 item 4 (2026-12-18: "suddenly audio becomes really fast, find why, explain and fix and tell me how the solution
 * wont let it happen ever again"). The ONE owner of the song element's speed.
 *
 *   Sound settings (speed, keep pitch, on/off) ──┐
 *   sync nudge (Listen together, drop mode) x tempo match (drop mode) ┴─> rateTarget() ─> RateOwner.apply/check ─> <audio>.playbackRate
 *                                                                                            .defaultPlaybackRate
 *                                                                                            .preservesPitch
 *
 * Nothing else in src/ writes those three properties (a unit test reads every source file and fails the build if
 * anything does). The owner also CHECKS them (the invariant): on play, on every rate change, on page return, on an
 * output-device change and about once a second while playing, the element's values must equal rateTarget(settings).
 * A mismatch is corrected at once and written to the player log.
 *
 * ClockWatch measures what no setting controls: how fast the song REALLY moves (media seconds per wall second) and how fast
 * the AudioContext's clock runs. A song that moves faster than its playbackRate means the browser's own pipeline went
 * wrong (Chrome pulls an element that is routed into Web Audio as fast as the context asks for it); the player then
 * reloads the file in place, which redoes Chrome's sample-rate handshake. All of it is logged.
 */

/** The speed range the Sound settings allow (sound.ts SoundSchema). */
export const SPEED_MIN = 0.5;
export const SPEED_MAX = 1.5;
/** A sync nudge (drift correction) may move the speed by at most this much either way. */
export const NUDGE_MAX = 0.05;
/** Drop mode: a song that meets another one's tempo may be up to this much faster or slower than it is. */
export const MATCH_MAX = 0.15;
/** Two rates closer than this are the same (the element stores doubles; a nudge is never this small). */
const SAME = 1e-3;

export type RateTarget = { rate: number; preservesPitch: boolean };
export type RateElement = { playbackRate: number; defaultPlaybackRate: number; preservesPitch: boolean };

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** What the element must play at: the session speed (1 when effects are off) times the sync nudge, both bounded. */
export function rateTarget(s: Pick<Sound, 'on' | 'speed' | 'keepPitch'>, nudge = 1, match = 1): RateTarget {
  const speed = s.on && Number.isFinite(s.speed) ? clamp(s.speed, SPEED_MIN, SPEED_MAX) : 1;
  const n = Number.isFinite(nudge) ? clamp(nudge, 1 - NUDGE_MAX, 1 + NUDGE_MAX) : 1;
  const m = Number.isFinite(match) ? clamp(match, 1 - MATCH_MAX, 1 + MATCH_MAX) : 1;
  return { rate: Math.round(speed * n * m * 10000) / 10000, preservesPitch: s.on ? s.keepPitch !== false : true };
}

export type RateMismatch = {
  why: string;
  found: RateTarget & { defaultRate: number };
  want: RateTarget;
};

export type RateOwner = ReturnType<typeof createRateOwner>;

export function createRateOwner(opts: { el: () => RateElement | null; sound: () => Pick<Sound, 'on' | 'speed' | 'keepPitch'>; log: (event: string, data?: unknown) => void }) {
  let nudge = 1;
  let match = 1;
  let lastLogged = '';
  const target = () => rateTarget(opts.sound(), nudge, match);
  const write = (el: RateElement, t: RateTarget) => {
    // preservesPitch first: setting the rate with the old pitch mode would glitch for one block.
    el.preservesPitch = t.preservesPitch;
    // defaultPlaybackRate too: a new file resets playbackRate to it (slow+reverb dropped to normal speed at every song
    // change before 2026-12-11).
    el.defaultPlaybackRate = t.rate;
    el.playbackRate = t.rate;
  };
  const matches = (el: RateElement, t: RateTarget) =>
    Math.abs(el.playbackRate - t.rate) < SAME && Math.abs(el.defaultPlaybackRate - t.rate) < SAME && el.preservesPitch === t.preservesPitch;

  return {
    target,
    get nudge() {
      return nudge;
    },
    get match() {
      return match;
    },
    /** Drop mode's tempo (1 = the song's own), on top of the settings and the nudge. */
    setMatch(m: number, why: string, quiet = false) {
      const next = Number.isFinite(m) ? clamp(m, 1 - MATCH_MAX, 1 + MATCH_MAX) : 1;
      if (Math.abs(next - match) < 1e-4) return;
      match = next;
      this.apply(why, quiet);
    },
    /** Settings changed (or a new element): write the target. Logs only when the target itself changes. */
    apply(why: string, quiet = false) {
      const el = opts.el();
      if (!el) return;
      const t = target();
      const key = `${t.rate}|${t.preservesPitch}`;
      if (key !== lastLogged) {
        if (!quiet) opts.log('rate set', { why, rate: t.rate, keepPitch: t.preservesPitch, nudge });
        lastLogged = key;
      }
      write(el, t);
    },
    /** A future drift controller's only way in: a factor within 1 +- NUDGE_MAX, composed with the session speed. */
    setNudge(n: number, why: string) {
      const next = rateTarget({ on: true, speed: 1, keepPitch: true }, n).rate;
      if (Math.abs(next - nudge) < 1e-4) return;
      nudge = next;
      this.apply(why);
    },
    /**
     * The invariant. The element must say what the settings say; if not, put it right and log what was found.
     * Returns the mismatch (null when all was well).
     */
    check(why: string): RateMismatch | null {
      const el = opts.el();
      if (!el) return null;
      const want = target();
      if (matches(el, want)) return null;
      const m: RateMismatch = { why, found: { rate: el.playbackRate, defaultRate: el.defaultPlaybackRate, preservesPitch: el.preservesPitch }, want };
      opts.log('rate mismatch fixed', m);
      write(el, want);
      return m;
    },
  };
}

/* ---------------- the clock watch ---------------- */

export type ClockSample = {
  /** performance.now() in ms. */
  wall: number;
  /** The element's currentTime in s. */
  media: number;
  /** The AudioContext's currentTime in s (null without Web Audio). */
  ctx: number | null;
  /** The element's playbackRate now. */
  rate: number;
  /** False across anything that legitimately breaks the clock: pause, seek, waiting, a new file, a rate change. */
  steady: boolean;
};

export type ClockVerdict = {
  kind: 'ok' | 'fast' | 'slow' | 'ctx-fast' | 'ctx-slow';
  /** Media seconds per wall second, divided by the playbackRate (1 = right). */
  media: number;
  /** AudioContext seconds per wall second (1 = right), or null. */
  ctx: number | null;
  rate: number;
  spanMs: number;
  /** How many windows in a row had this same kind. */
  run: number;
};

/** Tolerances: phones jitter a few percent over a short window; a real fault is big (a Nightcore-sized 1.25x or more). */
export const CLOCK = { windowMs: 3000, maxWindowMs: 60_000, fast: 1.12, slow: 0.7, ctxFast: 1.12, ctxSlow: 0.8 } as const;

/**
 * Feed it a sample on every timeupdate (and whenever the player checks). Every `windowMs` of steady playback it gives a
 * verdict; otherwise null. Pure: no clocks or DOM inside, so tests can drive it with made-up numbers.
 */
export function createClockWatch(limits: typeof CLOCK = CLOCK) {
  let anchor: ClockSample | null = null;
  let lastKind: ClockVerdict['kind'] | null = null;
  let run = 0;
  return {
    reset() {
      anchor = null;
      lastKind = null;
      run = 0;
    },
    feed(s: ClockSample): ClockVerdict | null {
      if (!s.steady || !(s.rate > 0) || !Number.isFinite(s.media) || !Number.isFinite(s.wall)) {
        anchor = null;
        return null;
      }
      if (!anchor || anchor.rate !== s.rate || s.wall < anchor.wall || s.media < anchor.media) {
        anchor = s;
        return null;
      }
      const spanMs = s.wall - anchor.wall;
      if (spanMs < limits.windowMs) return null;
      const a = anchor;
      anchor = s;
      // A window far longer than asked (timers throttled, a long freeze) says little: skip it, keep the new anchor.
      if (spanMs > limits.maxWindowMs) return null;
      const sec = spanMs / 1000;
      const media = (s.media - a.media) / sec / s.rate;
      const ctx = s.ctx !== null && a.ctx !== null ? (s.ctx - a.ctx) / sec : null;
      const kind: ClockVerdict['kind'] =
        media > limits.fast ? 'fast' : ctx !== null && ctx > limits.ctxFast ? 'ctx-fast' : ctx !== null && ctx < limits.ctxSlow && ctx >= 0 ? 'ctx-slow' : media < limits.slow ? 'slow' : 'ok';
      run = kind === lastKind ? run + 1 : 1;
      lastKind = kind;
      return { kind, media: Math.round(media * 1000) / 1000, ctx: ctx === null ? null : Math.round(ctx * 1000) / 1000, rate: s.rate, spanMs: Math.round(spanMs), run };
    },
  };
}
