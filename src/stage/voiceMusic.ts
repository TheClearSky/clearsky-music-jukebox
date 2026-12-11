/**
 * Music or voice? (pure, unit-tested; research in .claude/research/stage-perceptual-audio.md)
 *
 * Deepak (2026-12-11): "voices arent what the particles should move with if there is music, only voice only songs
 * should follow that." So the stage decides, per song section, whether there are instruments. Five cheap cues from the
 * analyser, each scored 0 (voice-like) .. 1 (music-like):
 *
 *   bass   energy 30-90 Hz vs the voice band 150-4000 Hz: kick and bass live below the lowest sung fundamentals
 *   air    energy 9-16 kHz vs the voice band: cymbals, hats, synth air; a voice has only short sibilants up there
 *   side   L-R (centre-removed) vs L+R, 150-8000 Hz: a lead vocal is panned centre, instruments and stereo reverb are not
 *          (only when the file is stereo; a mono file gives no side evidence either way)
 *   perc   share of percussive energy (median-filter HPSS): drums are broadband clicks, a voice is mostly harmonic
 *   poly   share of the spectral peaks (90-2500 Hz) that the best single harmonic series does not explain: a voice is one
 *          pitch at a time, a piano or guitar under it adds other pitches (this is what keeps voice + piano ballads music)
 *   gaps   share of "low-energy frames" (after Scheirer & Slaney 1997, at -10 dB rather than their -3 dB so drum decays
 *          do not count): speech and a cappella pause between phrases; a band keeps playing through them
 *
 * The frame evidence is smoothed over ~2.5 s of SOUNDING time and switched with hysteresis (voice only after 3 s of
 * clear voice evidence, back to music after 1.5 s of music evidence), so the mode never flip-flops on a verse. Silence
 * freezes everything: the mode stays put across pauses and between songs. `mix` eases the drive between the two
 * (0 music .. 1 voice) so the motion cross-fades instead of jumping.
 */
export type VoiceMode = 'music' | 'voice';

export type VoiceMusicState = {
  mode: VoiceMode;
  /** Smoothed music evidence 0..1 (prior 0.7: most songs have instruments). */
  evidence: number;
  /** Sounding time (ms) the evidence has been on the other side of the switch threshold. */
  holdMs: number;
  /** 0 = drive follows the music, 1 = follows the voice (eased). */
  mix: number;
  /** Running mean of the frame power (linear, weighted) and the share of low-energy frames. */
  meanPow: number;
  lowFrac: number;
  /** The last sounding frame's cue scores (0 voice-like .. 1 music-like; side -1 = no side signal). For tests and a dev overlay. */
  cues: { bass: number; air: number; side: number; perc: number; poly: number; gaps: number };
};

export type VoiceMusicCues = {
  /** Total weighted power of the frame (linear). */
  power: number;
  bassDb: number;
  airDb: number;
  /** null when there is no side signal (mono file, or no side analyser). */
  sideDb: number | null;
  /** 0..1 percussive share of the frame's energy above 150 Hz. */
  perc: number;
  /** 0..1 share of spectral peaks off the best single harmonic series. */
  poly: number;
};

export const initialVoiceMusic = (): VoiceMusicState => ({ mode: 'music', evidence: 0.7, holdMs: 0, mix: 0, meanPow: 0, lowFrac: 0.1, cues: { bass: 0, air: 0, side: -1, perc: 0, poly: 0, gaps: 0 } });

/** Thresholds and times (exported for the tests and the research note). */
export const VM = {
  /** Weighted frame power (dB) under which the song counts as silent. */
  floorDb: -62,
  toVoiceBelow: 0.34,
  toMusicAbove: 0.55,
  toVoiceMs: 3000,
  toMusicMs: 1500,
  evidenceTauMs: 2500,
  meanTauMs: 1000,
  lowFracTauMs: 2500,
  mixTauMs: 900,
} as const;

const sig = (x: number) => 1 / (1 + Math.exp(-x));

/** Each cue's music score, written into `out` (no allocation per frame). side = -1 when there is no side signal. */
export function cueScores(c: VoiceMusicCues, lowFrac: number, out: VoiceMusicState['cues']): VoiceMusicState['cues'] {
  out.bass = sig((c.bassDb + 22) / 4);
  out.air = sig((c.airDb + 32) / 4);
  out.side = c.sideDb === null ? -1 : sig((c.sideDb + 16) / 3);
  out.perc = sig((c.perc - 0.3) / 0.07);
  out.poly = sig((c.poly - 0.2) / 0.06);
  out.gaps = 1 - sig((lowFrac - 0.25) / 0.05);
  return out;
}

/** One analysis frame. Mutates and returns `st` (no allocation in the frame loop). */
export function updateVoiceMusic(st: VoiceMusicState, c: VoiceMusicCues, dtMs: number): VoiceMusicState {
  const floor = 10 ** (VM.floorDb / 10);
  const k = (tau: number) => 1 - Math.exp(-dtMs / tau);
  // The running mean follows the sound; low frames = under half of it (Scheirer & Slaney's definition).
  if (c.power > floor || st.meanPow > floor) st.meanPow += (c.power - st.meanPow) * k(VM.meanTauMs);
  const sounding = st.meanPow > floor;
  if (sounding) {
    const low = c.power < 0.1 * st.meanPow ? 1 : 0;
    st.lowFrac += (low - st.lowFrac) * k(VM.lowFracTauMs);
  }
  // Spectral cues only on frames that actually sound (ratios in a pause are noise).
  if (sounding && c.power > floor && c.power >= 0.1 * st.meanPow) {
    const s = cueScores(c, st.lowFrac, st.cues);
    let spec = 0.28 * s.bass + 0.14 * s.air + 0.08 * s.perc + 0.3 * s.poly;
    let w = 0.8;
    if (s.side >= 0) (spec += 0.2 * s.side), (w += 0.2);
    const frame = 0.75 * (spec / w) + 0.25 * s.gaps;
    st.evidence += (frame - st.evidence) * k(VM.evidenceTauMs);
    const crossing = st.mode === 'music' ? st.evidence < VM.toVoiceBelow : st.evidence > VM.toMusicAbove;
    st.holdMs = crossing ? st.holdMs + dtMs : 0;
    if (st.mode === 'music' && st.holdMs >= VM.toVoiceMs) (st.mode = 'voice'), (st.holdMs = 0);
    else if (st.mode === 'voice' && st.holdMs >= VM.toMusicMs) (st.mode = 'music'), (st.holdMs = 0);
  }
  st.mix += ((st.mode === 'voice' ? 1 : 0) - st.mix) * k(VM.mixTauMs);
  return st;
}
