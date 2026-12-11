import { fromOklch, toOklch, type Palette, type RGB } from '@/theme/palette';

/**
 * Stage variants (M3-R3t, Deepak 2026-12-11: "i want the background of the stage scenes to be slightly affected by the
 * album cover too ... the stage just feels too stiff. colors, grid, record, stars, etc everything are too fixed in
 * color" + "try 5 variations on all of these"). Each variant is a PROFILE for all three scenes: (a) how the cover's
 * colours reach the whole scene, (b) which part of the music drives which motion. Pure: the colour maths is tested.
 *
 * Rules kept by every variant: beats MOVE things and never flash brightness (colour changes ease >= 1 s; only the
 * rate-limited accent may brighten); the lower stage stays dark under the Now Playing text (paper >= 7:1); no green,
 * never cyan light on gold; a vivid cover tints (OKLCH chroma clamp), a grey cover (amount 0) keeps the classic look.
 */
/** a-e: round M3-R3t. f-h: round M3-R3u (2026-12-12) - B's pressed vinyl + C's cover nebula + B's smoke in every
 * scene, differing in how the particles follow the music's layers (picker ids m3r3u-a..c). */
/** i-k: round M3-R3u2 (2026-12-12) - the SAME look and particles as R3t B (Pressed Vinyl) under C's cover nebula and
 * B's smoke; they differ only in how strongly B's own particles answer the music's layers (picker ids m3r3u2-a..c). */
export type StageVariant = 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h' | 'i' | 'j' | 'k';
export type Look = 'classic' | 'vinyl' | 'nebula' | 'drift' | 'eclipse';
/** Drive signals (audioBands.ts Drive): pulse = kick/bass, flow = harmonic instruments, shimmer = highs, pace = slow
 * loudness; low / mid / high = the layer hits (kick, snare, hats: impulses that decay), surge = a sharp loudness rise. */
export type DriveKey = 'pulse' | 'flow' | 'shimmer' | 'pace' | 'low' | 'mid' | 'high' | 'surge' | ReactKey;
/**
 * R3u2 response signals (shared.ts stageLook, from a profile's `react`): kick / snare / hats = each layer's hits shaped
 * into a lift that rises in ~40 ms and settles in `react.settle` s, weighted by how loud the hit sounds; swell = the
 * mix's loudness surges, eased (rise 0.3 s, fall 1.5 s), for slow drift.
 */
export type ReactKey = 'kick' | 'snare' | 'hats' | 'swell';
/**
 * How strongly B's own particles (dust motes, orbiting stars, sky stars, the grid, the deck) answer the music (R3u2).
 * All are motion; nothing brightens on a beat.
 */
export type Reaction = {
  /** Kick (low layer): the motes lift by this share of their height band. */
  kickLift: number;
  /** Kick: the deck / armillary / figure dips by this many degrees. */
  tilt: number;
  /** Seconds a kick's or snare's movement takes to settle (~95 %). */
  settle: number;
  /** Snare (mid layer): the orbiting stars step forward by this many degrees. */
  step: number;
  /** Kicks and snares send a grid ring of this size (0..1, 1 = R3t B's biggest ring). */
  ring: number;
  /** Hats (high layer): the sky stars grow by this share. */
  sparkle: number;
  /** Swells (a sharp rise of the whole mix): the motes rise and the orbits turn up to (1 + swell) x faster. */
  swell: number;
  /** Before a steady beat the motes gather inward by this share (only when the beat tracker is confident). */
  gather: number;
};
/**
 * R3u particle fields (scenes/particles.ts): swarm = three groups, one per layer (kick motes low and heavy, snare motes
 * mid-height, hat dust high), each kicked by its own layer; shock = a flat dust disc round the hero that every kick and
 * snare sends a ring wave through; stream = dust streaming round the hero in long trails, its speed set by the
 * sustained instruments and surged by the hits.
 */
export type ParticleMode = 'swarm' | 'shock' | 'stream';

export type Motion = {
  /** Scale swell of the hero parts (sun, orbit-star size, figure stars). */
  swell: DriveKey | null;
  /** A physical tilt wobble of the hero (record deck, armillary, figure). */
  wobble: DriveKey | null;
  /** Continuous waves rolling across the night grid (constellation: the nebula's drift). */
  ripple: DriveKey | null;
  /** Each onset sends one ring wave out across the grid. */
  rippleOnStep: boolean;
  /** Orbiting stars / figure stars step forward on onsets. */
  starStep: boolean;
  /** How fast the motes rise. */
  moteLift: DriveKey;
  /** Extra ring / orbit speed. */
  spin: DriveKey | null;
  /** Camera wander speed. */
  camera: DriveKey | null;
  /** Star SIZE sparkle (size, never brightness). */
  sparkle: DriveKey | null;
  /** Backdrop swirl speed (cover nebula, colour drift). */
  swirl: DriveKey | null;
};

export type Profile = {
  id: StageVariant;
  name: string;
  idea: string;
  /** The objects' look (record, rings, figure). */
  look: Look;
  motion: Motion;
  /** The sky gradient's look (default: `look`). */
  sky?: Look;
  /** The cover nebula in the sky (default: look === 'nebula'). */
  cover?: boolean;
  /** B's violet-and-gold smoke wisps in the sky AND under the floor, 0..1 (turntable, orrery; constellation has its own). */
  smoke?: number;
  particles?: ParticleMode;
  /** R3u2: Constellation's own nebula smoke (R3t B's Constellation background) on a full sphere round every scene. */
  smokeSphere?: boolean;
  /** R3u2: B's particles answer the layer hits with this response (else the R3t drive mapping). */
  react?: Reaction;
};

export const PROFILES: Record<StageVariant, Profile> = {
  a: {
    id: 'a',
    name: 'A · Classic Night',
    idea: "Today's look, now tinted end to end: the sky, fog, grid, stars and motes take the cover's hue; gold stays gold. Bass swells, drums step the stars",
    look: 'classic',
    motion: { swell: 'pulse', wobble: null, ripple: null, rippleOnStep: false, starStep: true, moteLift: 'flow', spin: null, camera: null, sparkle: 'shimmer', swirl: null },
  },
  b: {
    id: 'b',
    name: 'B · Pressed Vinyl',
    idea: "The record, the rings and the figure pressed in the cover's colour with gold trim, under a twilight sky; the kick rocks the deck and every drum hit rolls a wave through the grid",
    look: 'vinyl',
    motion: { swell: null, wobble: 'pulse', ripple: null, rippleOnStep: true, starStep: false, moteLift: 'flow', spin: 'pace', camera: null, sparkle: 'shimmer', swirl: null },
  },
  c: {
    id: 'c',
    name: 'C · Cover Nebula',
    idea: 'The album cover itself, blurred and very dim, fills the sky as a nebula that swirls with the instruments; bass rolls waves through the grid, drums step the stars',
    look: 'nebula',
    motion: { swell: null, wobble: null, ripple: 'pulse', rippleOnStep: false, starStep: true, moteLift: 'shimmer', spin: null, camera: 'pace', sparkle: null, swirl: 'flow' },
  },
  d: {
    id: 'd',
    name: 'D · Swatch Drift',
    idea: "Every star and mote wears one of the cover's own colours, and the sky and grid drift slowly through its swatches; loudness sets the pace, bass breathes the orbits",
    look: 'drift',
    motion: { swell: 'pulse', wobble: null, ripple: null, rippleOnStep: false, starStep: true, moteLift: 'pace', spin: 'pace', camera: null, sparkle: 'shimmer', swirl: 'pace' },
  },
  e: {
    id: 'e',
    name: 'E · Eclipse',
    idea: "Black sky, dark-mirror metals, and one ring of the cover's colour glowing on the horizon like an eclipse; bass waves and drum rings cross the grid",
    look: 'eclipse',
    motion: { swell: null, wobble: 'pulse', ripple: 'pulse', rippleOnStep: true, starStep: true, moteLift: 'shimmer', spin: 'flow', camera: null, sparkle: 'shimmer', swirl: 'flow' },
  },
  f: {
    id: 'f',
    name: 'A · Layer Swarms',
    idea: 'Pressed vinyl under the cover nebula and smoke. Three swarms, one per layer: heavy motes jump on the kick, a middle ring bursts out on the snare, fine dust shivers on the hats',
    look: 'vinyl',
    sky: 'vinyl',
    cover: true,
    smoke: 1,
    particles: 'swarm',
    motion: { swell: null, wobble: 'low', ripple: null, rippleOnStep: false, starStep: false, moteLift: 'flow', spin: 'pace', camera: null, sparkle: 'high', swirl: 'flow' },
  },
  g: {
    id: 'g',
    name: 'B · Shockwave Disc',
    idea: 'Pressed vinyl under the cover nebula and smoke. A flat disc of dust round the record; every kick and snare sends a ring wave out through it, hard hits bigger',
    look: 'vinyl',
    sky: 'vinyl',
    cover: true,
    smoke: 1,
    particles: 'shock',
    motion: { swell: null, wobble: 'low', ripple: null, rippleOnStep: false, starStep: false, moteLift: 'flow', spin: 'pace', camera: null, sparkle: 'high', swirl: 'flow' },
  },
  h: {
    id: 'h',
    name: 'C · Flow Streams',
    idea: 'Pressed vinyl under the cover nebula and smoke. Dust streams round the stage in long trails: held chords and pads set the speed, hits surge it, the beat sways the streams',
    look: 'vinyl',
    sky: 'vinyl',
    cover: true,
    smoke: 1,
    particles: 'stream',
    motion: { swell: null, wobble: 'low', ripple: null, rippleOnStep: false, starStep: false, moteLift: 'flow', spin: 'pace', camera: null, sparkle: 'high', swirl: 'flow' },
  },
  i: r3u2('i', 'A · Calm', { kickLift: 0.02, tilt: 0.5, settle: 0.7, step: 1, ring: 0.35, sparkle: 0.1, swell: 0.6, gather: 0.01 }),
  j: r3u2('j', 'B · Balanced', { kickLift: 0.05, tilt: 1.2, settle: 0.45, step: 2.5, ring: 0.7, sparkle: 0.25, swell: 1.2, gather: 0.02 }),
  k: r3u2('k', 'C · Lively', { kickLift: 0.09, tilt: 2.2, settle: 0.25, step: 4, ring: 1, sparkle: 0.4, swell: 2, gather: 0.03 }),
};
/** The response in plain words (the picker's idea text). */
export function reactionText(r: Reaction): string {
  const pct = (x: number) => `${Math.round(x * 100)} %`;
  return (
    `Same look and particles as B (Pressed Vinyl); B's Constellation smoke now all round every scene. Kick: the dust lifts ${pct(r.kickLift)} and the record dips ${r.tilt}°, ` +
    `settling in ${r.settle} s. Snare: the orbiting stars step ${r.step}°. Kick and snare roll a grid ring (${pct(r.ring)} size). ` +
    `Hats: the sky stars grow ${pct(r.sparkle)}. Swells: the dust rises and the rings turn up to ${r.swell + 1}x faster. ` +
    `Before a steady beat the dust gathers in ${pct(r.gather)}.`
  );
}
function r3u2(id: StageVariant, name: string, react: Reaction): Profile {
  return {
    id,
    name,
    idea: reactionText(react),
    look: 'vinyl',
    smokeSphere: true,
    react,
    // B's own mapping (motes drift with the instruments, rings with the loudness), with the layer response on top.
    motion: { swell: null, wobble: 'kick', ripple: null, rippleOnStep: true, starStep: true, moteLift: 'flow', spin: 'pace', camera: null, sparkle: 'hats', swirl: 'flow' },
  };
}
/** Round M3-R3t's five (frozen ids m3r3t-a..e), M3-R3u's three (m3r3u-a..c) and M3-R3u2's three (m3r3u2-a..c). */
export const R3T_VARIANTS = ['a', 'b', 'c', 'd', 'e'] as const;
export const R3U_VARIANTS = ['f', 'g', 'h'] as const;
export const R3U2_VARIANTS = ['i', 'j', 'k'] as const;
export const DEFAULT_VARIANT: StageVariant = 'a';
export const profileOf = (v: StageVariant | undefined): Profile => PROFILES[v ?? DEFAULT_VARIANT] ?? PROFILES[DEFAULT_VARIANT];

// ---- stage-safe colour --------------------------------------------------------------------------------------------
export const NIGHT: RGB = [0, 0, 28];
/** OKLCH hue ranges (degrees): green reads at ~100-195 (yellow-green .. teal); cyan at 195-250. */
const GREEN: [number, number] = [100, 200]; // 5 deg margin past teal: gamut clipping and rounding shift hue a little
const CYAN: [number, number] = [200, 250];
const MAX_C = 0.13;

/**
 * A cover colour made safe for the stage: never green (pushed to amber below 140 deg, to blue above), never cyan when it
 * lights gold (`onGold`: pushed to lavender-blue, since cyan on gold reads green), chroma clamped so it tints.
 */
export function stageSafe(c: RGB, onGold = false, maxC = MAX_C): RGB {
  const l = toOklch(c);
  if (l.C < 0.02) return c;
  let h = l.h;
  if (h >= GREEN[0] && h < GREEN[1]) h = h < 140 ? 85 : onGold ? 270 : 255;
  if (onGold && h >= CYAN[0] && h < CYAN[1]) h = 270;
  return fromOklch({ L: l.L, C: Math.min(l.C, maxC), h });
}
/** A dark tint of a colour's hue at OKLCH lightness L, chroma <= maxC (never green). */
export function darkTint(c: RGB, L: number, maxC: number): RGB {
  const s = stageSafe(c, false, maxC);
  const l = toOklch(s);
  return fromOklch({ L, C: Math.min(l.C, maxC), h: l.h });
}
export function mixRgb(a: RGB, b: RGB, t: number): RGB {
  return [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)];
}

export type StagePalette = {
  accent: RGB;
  accent2: RGB;
  deep: RGB;
  /** Accent / accent2 for LIGHTS that fall on gold (no cyan). */
  lightAccent: RGB;
  lightAccent2: RGB;
  tones: [RGB, RGB, RGB, RGB];
  /** Coloured vinyl / enamel for the Pressed Vinyl look (mid-dark, glossy). */
  vinyl: RGB;
  enamel: RGB;
};
const GOLD_H = toOklch([217, 169, 60]).h;
const hueGap = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};
/** The cover palette made safe for the stage (computed once per palette, not per frame). */
export function stagePalette(p: Palette): StagePalette {
  const t = p.tones;
  // A record pressed in a gold-like hue (yellow, orange, lime -> amber) would read as the plain gold record: press it
  // in the cover's second hue then, so the Pressed Vinyl look stays itself on every cover.
  const nearGold = (c: RGB) => hueGap(toOklch(stageSafe(c)).h, GOLD_H) < 32;
  const vinylSrc = nearGold(p.accent) && !nearGold(p.accent2) ? p.accent2 : p.accent;
  const other = vinylSrc === p.accent ? p.accent2 : p.accent;
  const enamelSrc = nearGold(other) ? vinylSrc : other; // enamel rings sit beside gold rings: never gold-like either
  return {
    accent: stageSafe(p.accent),
    accent2: stageSafe(p.accent2),
    deep: stageSafe(p.deep, false, 0.07),
    lightAccent: stageSafe(p.accent, true),
    lightAccent2: stageSafe(p.accent2, true),
    tones: [stageSafe(t[0]), stageSafe(t[1]), stageSafe(t[2]), stageSafe(t[3])],
    vinyl: darkTint(vinylSrc, 0.42, 0.12),
    enamel: darkTint(enamelSrc, 0.5, 0.11),
  };
}

export type Sky = { top: RGB; horizon: RGB; bottom: RGB; /** a thin horizon ring (Eclipse); black = none */ glow: RGB };
/**
 * The sky dome's colours for a look. All stay dark (horizon OKLCH L <= 0.27, bottom <= 0.1); the Eclipse glow is a
 * thin band (L 0.42) high above the text area. `drift` is the current Swatch Drift tone.
 */
export function skyFor(look: Look, sp: StagePalette, drift: RGB = sp.tones[0]): Sky {
  const black: RGB = [0, 0, 0];
  switch (look) {
    case 'classic':
      return { top: mixRgb(NIGHT, sp.deep, 0.3), horizon: mixRgb(NIGHT, sp.deep, 0.45), bottom: NIGHT, glow: black };
    case 'vinyl':
      return { top: darkTint(sp.deep, 0.13, 0.05), horizon: darkTint(sp.accent, 0.27, 0.085), bottom: darkTint(sp.deep, 0.08, 0.035), glow: black };
    case 'nebula':
      return { top: darkTint(sp.deep, 0.1, 0.04), horizon: darkTint(sp.deep, 0.17, 0.05), bottom: NIGHT, glow: black };
    case 'drift':
      return { top: darkTint(drift, 0.11, 0.04), horizon: darkTint(drift, 0.23, 0.075), bottom: NIGHT, glow: black };
    case 'eclipse':
      return { top: [0, 0, 6], horizon: [3, 3, 12], bottom: [0, 0, 0], glow: darkTint(sp.accent, 0.42, 0.12) };
  }
}

/**
 * The Swatch Drift colour: eases through the four tones, one hold + smooth cross-fade per `period` seconds of `phase`
 * (smoothstep: the colour never jumps; one full change takes >= 0.6 * period).
 */
export function driftTone(tones: readonly RGB[], phase: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const n = tones.length;
  const k = Math.floor(phase);
  const f = phase - k;
  const x = Math.max(0, Math.min(1, (f - 0.4) / 0.6));
  const s = x * x * (3 - 2 * x);
  const a = tones[((k % n) + n) % n], b = tones[(((k + 1) % n) + n) % n];
  out[0] = a[0] + (b[0] - a[0]) * s;
  out[1] = a[1] + (b[1] - a[1]) * s;
  out[2] = a[2] + (b[2] - a[2]) * s;
  return out;
}
/** Seconds per drift step at a given pace (0..1): 14 s calm, 9 s loud. */
export const driftPeriod = (pace: number) => 14 - 5 * Math.max(0, Math.min(1, pace));

/**
 * One pixel of the Cover Nebula sky (processed once per cover, on the CPU): the cover's own colour, made stage-safe
 * (green moved off, chroma <= 0.11) and pressed into a dark range (OKLCH L 0.04-0.42), so even the brightest part of the
 * nebula keeps paper text >= 7:1 without any scrim. Writes into `out` (no allocation per pixel).
 */
export const NEBULA_MAX_L = 0.42;
export function nebulaPixel(r: number, g: number, b: number, out: [number, number, number]): [number, number, number] {
  const l = toOklch([r, g, b]);
  let h = l.h;
  if (l.C >= 0.02 && h >= GREEN[0] && h < GREEN[1]) h = h < 140 ? 85 : 255;
  const c = fromOklch({ L: 0.04 + (NEBULA_MAX_L - 0.04) * Math.min(1, l.L * 1.25), C: Math.min(l.C * 0.9, 0.11), h });
  out[0] = c[0];
  out[1] = c[1];
  out[2] = c[2];
  return out;
}
