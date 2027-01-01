/**
 * The saved result of the offline song analyser (M9). One per song, keyed by trackKey, cached in IndexedDB.
 * Bump ANALYSIS_VERSION whenever the analyser's output changes; older results are re-analysed.
 */
export const ANALYSIS_VERSION = 1;
/** Which way of finding a song's parts (parts/) made a stored analysis. An older one serves until it is made again. */
export const PARTS_BY = 2;

export const SECTION_LABELS = ['intro', 'verse', 'prechorus', 'chorus', 'instrumental', 'bridge', 'build', 'drop', 'outro'] as const;
export type SectionLabel = (typeof SECTION_LABELS)[number];

export type Section = {
  /** Seconds. Sections tile the song: each starts where the previous ends (first at 0, last ends at the duration). */
  start: number;
  end: number;
  label: SectionLabel;
  /** Repetition group: sections with the same letter sound alike (A, B, C ...). */
  group: string;
  /** Mean loudness relative to the song's loud level (dB, 0 = as loud as the song's 90th percentile bar). */
  loud: number;
};

export type Drop = {
  /** Seconds, on a downbeat. */
  time: number;
  /** 0..1. */
  conf: number;
  /** Where the build-up (bass pulled out, risers) before it starts, seconds; null when there is none. */
  buildStart: number | null;
};

export type SongAnalysis = {
  version: number;
  trackKey: string;
  durationSec: number;
  analysedAt: number;
  /** How long the analysis took (decode excluded), ms. */
  ms: number;
  bpm: number;
  /** 0..1: how steady and clear the beat is (0 = no usable beat; beat-matching should not trust it). */
  bpmConf: number;
  /** Beat times, seconds (3 decimals). */
  beats: number[];
  /** Bar starts (4/4 assumed), seconds; a subset of `beats`. */
  downbeats: number[];
  downbeatConf: number;
  /** Curves sampled at `curveHz`, 0..1 on one dB scale (40 dB range under the song's loud level). */
  curveHz: number;
  energy: number[];
  bass: number[];
  sections: Section[];
  /** The phrase people remember (usually in the chorus). */
  hook: { start: number; end: number; conf: number } | null;
  drops: Drop[];
  /** Start of the first full chorus, seconds (null when no chorus was found). */
  chorusEntry: number | null;
  /** Where drop mode lands: the main drop, else the chorus entry, else the song start. (`hook`: only from catchy/pick.ts, never stored.) */
  entry: { time: number; kind: 'drop' | 'chorus' | 'start' | 'hook'; conf: number; /** Where that part ends, and where the lines that lead up to it begin (only from catchy/pick.ts). */ end?: number; from?: number };
  /** The catchy part, seconds: where it starts (`all`) and ends (null: not before the song does). null: too short to have one;
   * missing: an analysis from before it was looked for. (`indian`, more than one place: from older versions.) */
  catchy?: { all: number[]; indian?: number[]; ends?: { all: number | null; indian?: number | null }; /** The first time of it that is nearly as good, start and end (missing: analysed before this was kept). */ first?: [number, number] } | null;
  /** What found the sections, drops, hook and catchy part (missing: the first rules), and whether timed lyrics helped. */
  parts?: { by: number; words: boolean };
};
