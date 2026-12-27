import type { Section, SongAnalysis } from '@/analysis/model';
import type { SoundProfile } from './profile';

/**
 * M9 WP6 "smart filters" (2026-12-12, on "can we use the sections to categorize songs": "yes that would be
 * nice"): what the music does, as filter categories. Pure (no DOM, no IndexedDB), unit-tested with real analyses
 * (src/__tests__/smart.test.ts). Inputs are the saved M9 analysis (tempo, sections, drops) and, for energy, the M5
 * sound profile. Every band edge below was measured on the real 813-song test library (scripts/m9/smart-bands.ts,
 * numbers in .claude/plans/M9-sections-and-drop-mode.md, WP6).
 *
 * A category is null while its input is missing ("still being measured"); a measured song that fits no band of a
 * kind (an intro of 15 s is neither "starts right away" nor "long intro") simply has no value there.
 */

export type TempoBand = 'slow' | 'medium' | 'fast' | 'free';
export type EnergyBand = 'calm' | 'steady' | 'intense';
export type IntroBand = 'instant' | 'long';
export type Moment = 'drop' | 'chorus';
export type ShapeBand = 'builds' | 'even' | 'waves';

/** The part of an analysis the categories need (the demo JSONs and the in-memory index keep only this). */
export type SongFacts = Pick<SongAnalysis, 'trackKey' | 'durationSec' | 'bpm' | 'bpmConf' | 'sections' | 'drops'>;
/** The part of a profile they need. */
export type ProfileFacts = Pick<SoundProfile, 'trackKey' | 'lufs' | 'onsetRate' | 'dense' | 'bright' | 'bass' | 'bpm' | 'bpmConf'>;

export const factsOf = (a: SongAnalysis | SongFacts): SongFacts => ({
  trackKey: a.trackKey,
  durationSec: a.durationSec,
  bpm: a.bpm,
  bpmConf: a.bpmConf,
  sections: a.sections.map((s) => ({ start: s.start, end: s.end, label: s.label, group: s.group, loud: s.loud })),
  drops: a.drops.map((d) => ({ time: d.time, conf: d.conf, buildStart: d.buildStart })),
});

/* ---------------- tempo ---------------- */

/** Under this beat confidence there is no steady beat to speak of (rubato piano, ambient): "No steady beat". */
export const BEAT_TRUST = 0.3;
/**
 * Felt tempo. The beat tracker sometimes locks onto every other beat (octave errors: a 1950s vocal song read 221, a pop song
 * 180). Above FOLD_HI the tempo is halved unless the notes really are that busy (onsets per second at or over
 * BUSY_ONSETS, as in drum and bass or punk); under FOLD_LO it is doubled. Without a profile, a fast reading is halved
 * only above FOLD_HI_BLIND.
 */
export const FOLD_HI = 160;
export const FOLD_HI_BLIND = 160;
export const FOLD_LO = 62;
export const BUSY_ONSETS = 4.8;
/** Felt-BPM band edges (measured: about a quarter slow, half medium, a quarter fast on the test library). */
export const TEMPO_EDGES = { slow: 92, fast: 128 } as const;

export function feltBpm(bpm: number, onsetRate?: number | null): number {
  if (!(bpm > 0)) return 0;
  let b = bpm;
  if (b > FOLD_HI && (onsetRate == null ? b > FOLD_HI_BLIND : onsetRate < BUSY_ONSETS)) b /= 2;
  if (b < FOLD_LO) b *= 2;
  return Math.round(b * 10) / 10;
}

export function tempoBand(bpm: number, bpmConf: number, onsetRate?: number | null): TempoBand {
  if (!(bpmConf >= BEAT_TRUST) || !(bpm > 0)) return 'free';
  const b = feltBpm(bpm, onsetRate);
  return b < TEMPO_EDGES.slow ? 'slow' : b >= TEMPO_EDGES.fast ? 'fast' : 'medium';
}

/* ---------------- intro ---------------- */

/** A leading section this much quieter than the song's loud level (dB) still counts as intro (the EDM demo's soft start). */
export const QUIET_INTRO_DB = -12;
/** A section this close to the song's loud level (dB) is the song going, even if the analyser labelled it intro (one pop
 * song had three "intro" sections up to 1:53, the last two at full level). */
export const GOING_DB = -4;
/** "Starts right away": under this many seconds of intro. "Long intro": over this many. */
export const INTRO_EDGES = { instant: 8, long: 30 } as const;

/**
 * Seconds before the song proper starts: the leading run of sections labelled intro or build (while they are not yet at
 * full level), or that are much quieter than the song (a soft opening the analyser called a verse). At most half the song.
 */
export function introSeconds(f: Pick<SongFacts, 'sections' | 'durationSec'>): number {
  let end = 0;
  for (const s of f.sections) {
    if (((s.label === 'intro' || s.label === 'build') && s.loud < GOING_DB) || s.loud <= QUIET_INTRO_DB) end = s.end;
    else break;
  }
  return Math.min(end, f.durationSec / 2);
}

export function introBand(f: Pick<SongFacts, 'sections' | 'durationSec'>): IntroBand | null {
  const s = introSeconds(f);
  return s < INTRO_EDGES.instant ? 'instant' : s > INTRO_EDGES.long ? 'long' : null;
}

/* ---------------- moments: a drop, a big chorus ---------------- */

/** A drop counts when the detector is at least this sure (0.5 also catches pop choruses after a bass break). */
export const DROP_CONF = 0.75;
/** A big chorus: choruses at least CHORUS_LIFT dB louder than the verses, and within CHORUS_TOP dB of the song's loud level. */
export const CHORUS_LIFT = 2.5;
export const CHORUS_TOP = -2;

const secs = (s: Pick<Section, 'start' | 'end'>) => Math.max(0, s.end - s.start);
function meanLoud(ss: readonly Section[]): number | null {
  const w = ss.reduce((n, s) => n + secs(s), 0);
  return w > 0 ? ss.reduce((n, s) => n + s.loud * secs(s), 0) / w : null;
}

/** The drop's section must hit near full level (dB), and the beat must be steady enough to drop (bpmConf). */
export const DROP_LOUD = -1.5;
export const DROP_BEAT = 0.5;
/**
 * A drop: the detector is sure (DROP_CONF), the song has a steady beat (a rubato ballad's big entrance is not a drop:
 * a slow ballad), and the music right after it is at full level (a ballad's chorus after a quiet bar is not, nor a
 * crooner's bass voice).
 */
export const hasDrop = (f: Pick<SongFacts, 'drops' | 'sections' | 'bpmConf'>): boolean => dropTimes(f).length > 0;
/** Where they are, seconds. */
export function dropTimes(f: Pick<SongFacts, 'drops' | 'sections' | 'bpmConf'>): number[] {
  if (!(f.bpmConf >= DROP_BEAT)) return [];
  return f.drops.filter((d) => {
    if (d.conf < DROP_CONF) return false;
    const s = f.sections.find((x) => x.start <= d.time + 0.5 && d.time + 0.5 < x.end);
    return !!s && s.loud >= DROP_LOUD;
  }).map((d) => d.time);
}

/** How much louder the choruses are than the verses, dB (null without both). */
export function chorusLift(f: Pick<SongFacts, 'sections'>): number | null {
  const ch = meanLoud(f.sections.filter((s) => s.label === 'chorus'));
  const ve = meanLoud(f.sections.filter((s) => s.label === 'verse'));
  return ch === null || ve === null ? null : ch - ve;
}

export function hasBigChorus(f: Pick<SongFacts, 'sections'>): boolean {
  const ch = f.sections.filter((s) => s.label === 'chorus');
  if (ch.length < 2) return false;
  const lift = chorusLift(f);
  return lift !== null && lift >= CHORUS_LIFT && (meanLoud(ch) ?? -99) >= CHORUS_TOP;
}

export function momentsOf(f: SongFacts): Moment[] {
  const out: Moment[] = [];
  if (hasDrop(f)) out.push('drop');
  if (hasBigChorus(f)) out.push('chorus');
  return out;
}

/* ---------------- song shape ---------------- */

/** "Same level all through": the body's sections all within EVEN_SPAN dB of each other. */
export const EVEN_SPAN = 4.5;
/** "Builds up": the last third of the body is at least BUILD_RISE dB louder than the first third, and never falls back. */
export const BUILD_RISE = 5;
/** "Ups and downs": a section at least WAVE_DIP dB under the loud parts on both sides of it. */
export const WAVE_DIP = 6;

/** The body: the song without its outro (fades say nothing about the shape) and sections shorter than 4 s. */
function body(f: Pick<SongFacts, 'sections'>): Section[] {
  const ss = f.sections.filter((s) => secs(s) >= 4);
  while (ss.length > 2 && ss[ss.length - 1].label === 'outro') ss.pop();
  return ss;
}

export function shapeOf(f: Pick<SongFacts, 'sections' | 'durationSec'>): ShapeBand | null {
  const ss = body(f);
  if (ss.length < 3) return null;
  const louds = ss.map((s) => s.loud);
  const span = Math.max(...louds) - Math.min(...louds);
  if (span <= EVEN_SPAN) return 'even';
  const t0 = ss[0].start, t1 = ss[ss.length - 1].end, third = (t1 - t0) / 3;
  const first = meanLoud(ss.filter((s) => (s.start + s.end) / 2 < t0 + third)) ?? 0;
  const last = meanLoud(ss.filter((s) => (s.start + s.end) / 2 >= t1 - third)) ?? 0;
  // A dip: a quiet section with clearly louder music both before and after it.
  let dip = false;
  for (let i = 1; i < ss.length - 1 && !dip; i++) {
    const before = Math.max(...louds.slice(0, i)), after = Math.max(...louds.slice(i + 1));
    if (Math.min(before, after) - louds[i] >= WAVE_DIP) dip = true;
  }
  if (last - first >= BUILD_RISE) {
    // Rises: allowed to dip only before it first gets loud.
    const peakAt = louds.findIndex((l) => l >= Math.max(...louds) - 3);
    const fallsBack = louds.slice(peakAt + 1).some((l) => Math.max(...louds) - l >= WAVE_DIP);
    if (!fallsBack) return 'builds';
  }
  return dip ? 'waves' : null;
}

/* ---------------- energy ---------------- */

/**
 * Energy on a fixed scale (0..1), so a song keeps its band as the library grows: each measurement is placed between
 * its 10th and 90th percentile on the test library (ENERGY_REF), then weighted like M5's energyScores (how much of the
 * song is near full level, note density, felt tempo, brightness, bass, and a little loudness, since masters of
 * different eras differ by 10 dB), plus how much of the song sits in its loud sections (section loudness).
 */
export const ENERGY_REF = {
  dense: [0.65, 0.83],
  onsetRate: [2.9, 4.7],
  felt: [84, 150],
  bright: [-23, -13.6],
  bass: [-5.5, -1.2],
  lufs: [-15, -6.7],
  full: [0.46, 0.92],
} as const;
const W = { dense: 0.22, onsetRate: 0.22, felt: 0.18, bright: 0.12, bass: 0.08, lufs: 0.08, full: 0.1 } as const;
/** Energy band edges on that scale (measured: about a quarter calm, a quarter intense). */
export const ENERGY_EDGES = { calm: 0.36, intense: 0.63 } as const;
/** A section this close to the song's loud level (dB) counts as "full". */
export const FULL_DB = -3;

const place = (v: number, [lo, hi]: readonly [number, number]) => Math.max(0, Math.min(1, (v - lo) / (hi - lo)));

/** Share of the song's time in sections within FULL_DB of its loud level (0..1). */
export function fullShare(f: Pick<SongFacts, 'sections' | 'durationSec'>): number {
  const total = f.sections.reduce((n, s) => n + secs(s), 0) || f.durationSec || 1;
  return f.sections.reduce((n, s) => n + (s.loud >= FULL_DB ? secs(s) : 0), 0) / total;
}

export function energyScore(p: ProfileFacts, f?: Pick<SongFacts, 'sections' | 'durationSec'> | null): number {
  const felt = p.bpmConf >= BEAT_TRUST ? feltBpm(p.bpm, p.onsetRate) : 100;
  const parts = {
    dense: place(p.dense, ENERGY_REF.dense),
    onsetRate: place(p.onsetRate, ENERGY_REF.onsetRate),
    felt: place(felt, ENERGY_REF.felt),
    bright: place(p.bright, ENERGY_REF.bright),
    bass: place(p.bass, ENERGY_REF.bass),
    lufs: place(p.lufs, ENERGY_REF.lufs),
    full: f && f.sections.length ? place(fullShare(f), ENERGY_REF.full) : place(p.dense, ENERGY_REF.dense),
  };
  let e = 0;
  for (const k of Object.keys(W) as (keyof typeof W)[]) e += W[k] * parts[k];
  return Math.round(e * 1000) / 1000;
}

export const energyBand = (score: number): EnergyBand => (score < ENERGY_EDGES.calm ? 'calm' : score >= ENERGY_EDGES.intense ? 'intense' : 'steady');

/* ---------------- one song ---------------- */

export type SmartTags = {
  /** null = no analysis yet. */
  tempo: TempoBand | null;
  felt: number | null;
  intro: IntroBand | null;
  introSec: number | null;
  moments: Moment[];
  shape: ShapeBand | null;
  /** null = no sound profile yet. */
  energy: EnergyBand | null;
  energyScore: number | null;
  /** What is known: the analysis (tempo, intro, moments, shape) and the profile (energy). */
  analysed: boolean;
  profiled: boolean;
};

export function smartTags(f: SongFacts | null, p: ProfileFacts | null): SmartTags {
  const onsets = p?.onsetRate ?? null;
  const e = p ? energyScore(p, f) : null;
  if (!f)
    return { tempo: null, felt: null, intro: null, introSec: null, moments: [], shape: null, energy: e === null ? null : energyBand(e), energyScore: e, analysed: false, profiled: !!p };
  return {
    tempo: tempoBand(f.bpm, f.bpmConf, onsets),
    felt: f.bpmConf >= BEAT_TRUST ? feltBpm(f.bpm, onsets) : null,
    intro: introBand(f),
    introSec: Math.round(introSeconds(f) * 10) / 10,
    moments: momentsOf(f),
    shape: shapeOf(f),
    energy: e === null ? null : energyBand(e),
    energyScore: e,
    analysed: true,
    profiled: !!p,
  };
}

/* ---------------- labels and words ---------------- */

export const SMART_KINDS = ['tempo', 'energy', 'intro', 'moment', 'shape'] as const;
export type SmartKind = (typeof SMART_KINDS)[number];
/** The value a song not measured yet has in every smart kind (so a menu can count, and include, them). */
export const PENDING = 'pending';

export const SMART_KIND_LABEL: Record<SmartKind, string> = { tempo: 'Tempo', energy: 'Energy', intro: 'Start', moment: 'Has', shape: 'Shape' };

/** Each value: its label, its short chip label, how it reads in a sentence, and the words a search understands. */
export type SmartValue = { id: string; label: string; chip: string; words: readonly string[]; hint: string };
export const SMART_VALUES: Record<SmartKind, readonly SmartValue[]> = {
  tempo: [
    { id: 'slow', label: 'Slow', chip: 'Slow', hint: `under ${TEMPO_EDGES.slow} BPM`, words: ['slow', 'slow songs', 'slow tempo', 'dheere', 'dheema', 'dheemi', 'dhire', 'aaram se'] },
    { id: 'medium', label: 'Medium tempo', chip: 'Mid tempo', hint: `${TEMPO_EDGES.slow} to ${TEMPO_EDGES.fast} BPM`, words: ['medium tempo', 'mid tempo', 'midtempo', 'moderate'] },
    { id: 'fast', label: 'Fast', chip: 'Fast', hint: `${TEMPO_EDGES.fast} BPM and up`, words: ['fast', 'fast songs', 'uptempo', 'up tempo', 'speedy', 'tez', 'tez wale', 'tezz', 'jaldi'] },
    { id: 'free', label: 'No steady beat', chip: 'No beat', hint: 'free time, rubato', words: ['no beat', 'beatless', 'ambient', 'free time', 'rubato'] },
  ],
  energy: [
    { id: 'calm', label: 'Calm', chip: 'Calm', hint: 'soft and sparse', words: ['calm', 'chill', 'mellow', 'soft', 'gentle', 'quiet', 'peaceful', 'shaant', 'shant', 'sukoon', 'halka', 'halke'] },
    { id: 'steady', label: 'Steady energy', chip: 'Steady', hint: 'in between', words: ['steady', 'medium energy', 'moderate energy'] },
    { id: 'intense', label: 'Intense', chip: 'Intense', hint: 'loud, busy, bright', words: ['intense', 'energetic', 'high energy', 'hype', 'banger', 'bangers', 'loud', 'pumped', 'josh', 'joshila', 'dhamakedar', 'dhamaka', 'zordar', 'jordar'] },
  ],
  intro: [
    { id: 'instant', label: 'Starts right away', chip: 'Starts right away', hint: `intro under ${INTRO_EDGES.instant} s`, words: ['no intro', 'starts right away', 'starts fast', 'straight in', 'right away', 'short intro', 'quick start', 'seedha', 'seedha shuru', 'turant'] },
    { id: 'long', label: 'Long intro', chip: 'Long intro', hint: `intro over ${INTRO_EDGES.long} s`, words: ['long intro', 'slow start', 'big intro', 'lambi intro', 'lamba intro'] },
  ],
  moment: [
    { id: 'drop', label: 'With a drop', chip: 'With a drop', hint: 'a beat drop after a build', words: ['drop', 'drops', 'with a drop', 'has a drop', 'beat drop', 'bass drop', 'the drop', 'drop wale', 'drop wala'] },
    { id: 'chorus', label: 'Big chorus', chip: 'Big chorus', hint: 'choruses lift well over the verses', words: ['big chorus', 'chorus', 'anthem', 'anthems', 'singalong', 'sing along', 'hook'] },
  ],
  shape: [
    { id: 'builds', label: 'Builds up', chip: 'Builds up', hint: 'starts soft, ends big', words: ['builds up', 'build up', 'builds', 'buildup', 'crescendo', 'slow build', 'grows'] },
    { id: 'even', label: 'Same all through', chip: 'Even', hint: 'one level from start to end', words: ['steady', 'even', 'same all through', 'consistent', 'flat', 'one groove', 'loop'] },
    { id: 'waves', label: 'Ups and downs', chip: 'Ups and downs', hint: 'quiet breaks between loud parts', words: ['ups and downs', 'quiet and loud', 'dynamic', 'breakdown', 'breakdowns', 'waves'] },
  ],
};

/** A song's values in one smart kind ([PENDING] while its input is missing). */
export function smartValues(t: SmartTags | undefined, kind: SmartKind): string[] {
  if (kind === 'energy') return t?.profiled ? (t.energy ? [t.energy] : []) : [PENDING];
  if (!t?.analysed) return [PENDING];
  switch (kind) {
    case 'tempo':
      return t.tempo ? [t.tempo] : [];
    case 'intro':
      return t.intro ? [t.intro] : [];
    case 'moment':
      return t.moments;
    case 'shape':
      return t.shape ? [t.shape] : [];
  }
}

/** Filler a search drops before matching ("slow songs", "fast wale gaane"). */
export const FILLER = /\b(songs?|tracks?|music|tunes|gaane|gaana|gane|gana|geet|wale|waale|wali|waali|please|pls|some|play|me)\b/g;

/* ---------------- orders (variant c: lenses) ---------------- */

export type Lens = 'none' | 'tempo' | 'energy' | 'intro' | 'shape';
export const LENS_ORDER: Record<Exclude<Lens, 'none'>, readonly string[]> = {
  tempo: ['slow', 'medium', 'fast', 'free', PENDING],
  energy: ['calm', 'steady', 'intense', PENDING],
  intro: ['instant', 'mid', 'long', PENDING],
  shape: ['builds', 'even', 'waves', 'other', PENDING],
};
/** Which group a song falls in under a lens, and its order inside the group (lower first). */
export function lensKey(t: SmartTags | undefined, lens: Exclude<Lens, 'none'>): { group: string; order: number } {
  switch (lens) {
    case 'tempo':
      return t?.analysed ? { group: t.tempo ?? 'free', order: t.felt ?? 999 } : { group: PENDING, order: 0 };
    case 'energy':
      return t?.profiled ? { group: t.energy ?? 'steady', order: t.energyScore ?? 0.5 } : { group: PENDING, order: 0 };
    case 'intro':
      return t?.analysed ? { group: t.intro ?? 'mid', order: t.introSec ?? 0 } : { group: PENDING, order: 0 };
    case 'shape':
      return t?.analysed ? { group: t.shape ?? 'other', order: t.energyScore ?? 0.5 } : { group: PENDING, order: 0 };
  }
}

/**
 * A list ordered under a lens: grouped in LENS_ORDER (unmeasured songs last), each group ordered by its measurement
 * (felt BPM, energy, intro seconds), ties kept in the list's order.
 */
export function orderByLens<T extends { trackKey: string }>(items: readonly T[], tags: ReadonlyMap<string, SmartTags>, lens: Exclude<Lens, 'none'>): { items: T[]; groups: { group: string; start: number; n: number }[] } {
  const order = LENS_ORDER[lens];
  const keyed = items.map((t, i) => ({ t, i, ...lensKey(tags.get(t.trackKey), lens) }));
  keyed.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.order - b.order || a.i - b.i);
  const groups: { group: string; start: number; n: number }[] = [];
  keyed.forEach((k, i) => {
    const last = groups[groups.length - 1];
    if (last && last.group === k.group) last.n++;
    else groups.push({ group: k.group, start: i, n: 1 });
  });
  return { items: keyed.map((k) => k.t), groups };
}
