/** The three choices about quiet songs, each in one place. */
export const QUIET_STAGE = {
  /** How far a quiet song comes up: 1 = to a loud song's movement, 0.5 = half the way, 0 = not at all. */
  lift: 1,
  /** With few or no drums the deck breathes slowly: the breath's height as a share of a full kick (0 = it stands). */
  breath: 0.4,
  /** The same for the two other stages (false = only the turntable). */
  allStages: true,
};

/**
 * How many dB to lift the analyser's spectrum so every song reads on the stage as a loud one does (pure).
 * Two parts: the SONG (its loudness against REF, known from the sound profile or heard while it plays) and the PASSAGE
 * (a part far under the song's own loud level gets back half of what is missing). Never below 0: a loud song is unchanged.
 * Steady noise is not lifted at all (noise.ts).
 */
export const LEVEL = {
  /** Songs at or over this loudness (LUFS) are left as they are. */
  ref: -9,
  maxSong: 27,
  /** A passage may be this far under the song's loudness before it is helped, then gets this share back, at most maxPart dB. */
  partFree: 6, partShare: 0.5, maxPart: 10,
  /** Under this loudness (LUFS as heard) it is silence or hiss: no lift at all; full lift 10 dB over it. */
  gate: -66, gateWide: 10, maxAll: 30,
  /** What an unmeasured song is taken for at first, and how fast that guess falls and rises. */
  guess: -14, fallPerSec: 0.7, riseTauMs: 1000,
  slewPerSec: 12,
  /** From this many missing dB on, the stage's own help (Drive.lively) is there in full; with none missing there is none. */
  helpFull: 6,
} as const;
/** LUFS minus the analyser's weighted frame power (dB): measured on real songs, see the plan. */
export const TO_LUFS = 12;

export function songLevel() {
  let short = -90, local = -90, heard: number = LEVEL.guess, boost = 0, quiet = 0, first = true;
  const out = { boostDb: 0, quiet: 0, lively: 0 };
  return {
    /** A new song: the guess starts again (the lift itself glides). */
    reset() { heard = LEVEL.guess; },
    /** rawDb: this frame's weighted power before any lift. lufs: the song's loudness, null while not known. noise: 0..1. */
    frame(rawDb: number, dtMs: number, lufs: number | null, noise = 0): { boostDb: number; quiet: number; lively: number } {
      const x = Math.max(-90, rawDb + TO_LUFS), k = (tau: number) => 1 - Math.exp(-dtMs / tau);
      short += (x - short) * k(x > short ? 150 : 400);
      const sounds = short > LEVEL.gate + LEVEL.gateWide;
      // (held through silence: the first second after a pause is not a quiet passage)
      if (x > LEVEL.gate || x > local) local += (x - local) * k(x > local ? 400 : 3000);
      // `heard`: the loud level met so far (loud parts read ~3 over the whole song's figure).
      if (sounds) {
        if (short - 3 > heard) heard += (short - 3 - heard) * k(LEVEL.riseTauMs);
        else heard = Math.max(heard - (LEVEL.fallPerSec * dtMs) / 1000, Math.min(heard, local - 3 + 6));
      }
      const song = lufs === null ? heard : Math.max(lufs, short - 8);
      if (first) local = Math.max(local, song); // the opening counts as loud until it was heard to be quiet
      const s = Math.max(0, Math.min(LEVEL.maxSong, LEVEL.ref - song));
      const p = Math.max(0, Math.min(LEVEL.maxPart, LEVEL.partShare * (song - local - LEVEL.partFree)));
      const g = Math.max(0, Math.min(1, (short - LEVEL.gate) / LEVEL.gateWide));
      const target = QUIET_STAGE.lift * Math.min(LEVEL.maxAll, s + p) * g * (1 - noise), step = (LEVEL.slewPerSec * dtMs) / 1000;
      if (first && sounds) (boost = QUIET_STAGE.lift * s * g), (first = false); // the stage just opened: no glide
      boost += Math.max(-4 * step, Math.min(step, target - boost));
      quiet += ((p / LEVEL.maxPart) * g - quiet) * k(500);
      out.boostDb = boost;
      out.lively = Math.min(1, (s + p) / LEVEL.helpFull) * (1 - noise);
      out.quiet = quiet; // 0..1: how far this passage is under the song: the scenes move a little less in it
      return out;
    },
  };
}
