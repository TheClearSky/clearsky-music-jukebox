import { FLAT, reverbSeconds, type Sound } from '@/player/sound';
import { graphTail } from '@/player/graph/effects';
import { rateTarget } from '@/player/rate';

/**
 * M14 item 1: what an offline render must do so the file sounds like live playback. Pure (no Web Audio), so the
 * settings-to-render mapping is unit tested.
 *
 * Live playback:   <audio> playbackRate = speed, preservesPitch = keepPitch  ->  fx chain (pitch worklet, filters, ...)
 * Offline render:  decode the file at outRate / speed  ->  read those samples as if they were at outRate
 *                  (= the song `speed` times faster AND `speed` times higher, like preservesPitch = false; the browser's
 *                  own high-quality decoder resampler does the work, no linear interpolation)
 *                  ->  fx chain with pitch = the user's pitch - 12 log2(speed) when keepPitch is on (the pitch worklet
 *                  undoes the resample's pitch change, so only the length changes, as with preservesPitch = true).
 *
 * playbackRate + preservesPitch have no OfflineAudioContext equivalent; the speed and pitch are measured against live
 * playback in the M14 log (`.claude/plans/M14-phone-and-polish.md`, "Item 1").
 */
export type RenderPlan = {
  /** The settings handed to fx.apply (pitch may be the composed, non-integer value; speed is not fx's). */
  fx: Sound;
  /** Context sample rate the file is decoded at (outRate / speed, rounded to a whole number). */
  decodeRate: number;
  /** Output sample rate. */
  outRate: number;
  /** The speed the output really has (outRate / decodeRate): the asked speed within 0.003 %. */
  speed: number;
  /** Semitones the pitch worklet shifts by (0 = bypassed). */
  pitchSemitones: number;
  /** Seconds rendered after the song so reverb and echo ring out (trailing silence is trimmed). */
  tailSeconds: number;
};

export type PlanOpts = {
  /** "Include speed and pitch" (DL2, ticked by default). Off = effects only, original speed and pitch. */
  includeSpeedPitch: boolean;
  /** Output sample rate (Opus needs 48000; WAV keeps the file's own rate). */
  outRate: number;
};

/** The longest tail kept after the song (a full echo at 1 s spacing rings for ~13 s). */
export const MAX_TAIL = 12;
/** With wired effects (a delay of 2 s can repeat for minutes); what still sounds then is faded out over the last seconds. */
export const MAX_WIRED_TAIL = 60;
export const TAIL_FADE = 4;

export function renderPlan(s: Sound, o: PlanOpts): RenderPlan {
  const outRate = Math.round(o.outRate);
  if (!s.on) return { fx: { ...FLAT, on: false }, decodeRate: outRate, outRate, speed: 1, pitchSemitones: 0, tailSeconds: 0 };
  // The same speed the rate owner writes to the element (clamped, rounded), so the file and the speakers agree.
  const asked = o.includeSpeedPitch ? rateTarget(s).rate : 1;
  const decodeRate = Math.round(outRate / asked);
  const speed = outRate / decodeRate;
  const keep = s.keepPitch !== false;
  let pitch = (o.includeSpeedPitch ? s.pitch : 0) - (keep ? 12 * Math.log2(speed) : 0);
  if (Math.abs(pitch) < 1e-6) pitch = 0;
  return { fx: { ...s, pitch, speed: 1 }, decodeRate, outRate, speed, pitchSemitones: pitch, tailSeconds: tailFor(s, pitch !== 0) };
}

/** How long reverb and echo ring after the last note (to -60 dB), plus the pitch worklet's grain delay. */
export function tailFor(s: Sound, pitched: boolean): number {
  let t = 0;
  if (s.reverb > 0) t = Math.max(t, reverbSeconds(s.room));
  if (s.echo > 0) {
    const g = 0.25 + s.echo * 0.35; // fx.ts feedback gain
    t = Math.max(t, s.echoTime * (Math.log(0.001) / Math.log(g) + 1));
  }
  const wired = graphTail(s.graph);
  t += wired; // (it comes after them)
  if (t === 0 && !pitched) return 0;
  return Math.min(wired > 0 ? MAX_WIRED_TAIL : MAX_TAIL, t + (pitched ? 0.15 : 0) + 0.05);
}

/** How many output frames the render has: the song at its new speed, then the tail. */
export function renderFrames(decodedFrames: number, p: RenderPlan): number {
  return decodedFrames + Math.ceil(p.tailSeconds * p.outRate);
}

/** A tail that was cut at the longest one kept ends softly (never touches the song itself). */
export function fadeCutTail(channels: readonly Float32Array[], songFrames: number, p: RenderPlan): void {
  if (p.tailSeconds < MAX_WIRED_TAIL) return;
  const n = channels[0]?.length ?? 0, from = Math.max(songFrames, n - Math.round(TAIL_FADE * p.outRate));
  for (const d of channels) for (let i = from; i < n; i++) d[i] *= (n - 1 - i) / Math.max(1, n - 1 - from);
}

/**
 * The last frame worth keeping: the song itself always stays whole; in the tail, everything after the last sample
 * above -80 dBFS (plus 50 ms) is cut, so a short reverb does not leave 12 s of silence.
 */
export function trimEnd(channels: readonly Float32Array[], songFrames: number, rate: number, floor = 1e-4): number {
  const n = channels[0]?.length ?? 0;
  let last = Math.min(n, songFrames);
  for (const d of channels) {
    for (let i = n - 1; i >= last; i--) {
      if (Math.abs(d[i]) > floor) {
        last = i + 1;
        break;
      }
    }
  }
  return Math.min(n, last > songFrames ? last + Math.round(0.05 * rate) : last);
}
