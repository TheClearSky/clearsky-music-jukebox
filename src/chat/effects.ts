import { PRESETS } from '@/player/sound';

/**
 * M8 (2026-12-12: "also have rules for things like open/close lyrics, queue, set an effect etc"): the Sound
 * panel's presets as the chat knows them. The presets themselves (ids, values) are `PRESETS` in player/sound.ts and
 * are applied with `sound.preset(id)`, the same call the panel's tiles make; this file only adds the words people use
 * for them. Names are the picked panel's (SoundFinal shows "Big hall" and "Slow+reverb").
 *
 * `cue` aliases are too common on their own ("radio" starts a radio, "lofi" is a mood, "night"/"slow" are words): the
 * rules accept them only next to an effect word ("radio effect", "make it sound like an old radio"). `strong` aliases
 * can only mean the effect, so they win even after a play word ("bass boost lagao", "put on space echo"); the rest lose
 * to a play word ("play nightcore" plays songs, "play something like late night" stays a play request).
 */
export type EffectPreset = { id: string; name: string };
type Alias = { id: string; words: string; cue?: boolean; strong?: boolean };

/** The panel's own names (SoundBlend's FINALNAME), so the answer says what the tile says. */
const PANEL_NAME: Record<string, string> = { hall: 'Big hall', slowed: 'Slow+reverb' };
export const EFFECT_PRESETS: EffectPreset[] = PRESETS.map((p) => ({ id: p.id, name: PANEL_NAME[p.id] ?? p.name }));
export const effectName = (id: string) => (id === 'custom' ? 'Custom' : (EFFECT_PRESETS.find((p) => p.id === id)?.name ?? id));

const A = (id: string, ...words: string[]): Alias[] => words.map((w) => ({ id, words: w }));
const C = (id: string, ...words: string[]): Alias[] => words.map((w) => ({ id, words: w, cue: true }));
const S = (id: string, ...words: string[]): Alias[] => words.map((w) => ({ id, words: w, strong: true }));
const ALIASES: Alias[] = [
  ...A('flat', 'flat', 'flat sound', 'no effect', 'no effects'),
  ...C('flat', 'normal', 'default', 'none'),
  ...S('bass', 'bass boost'),
  ...A('bass', 'bass boosted', 'bass', 'more bass', 'heavy bass', 'extra bass', 'bassy'),
  ...A('treble', 'bright', 'brighter', 'treble', 'crisp'),
  ...A('vocal', 'vocals', 'vocal', 'clear vocals', 'clear voice', 'clearer vocals'),
  ...C('vocal', 'voice', 'awaaz'),
  ...A('night', 'late night', 'late-night', 'latenight'),
  ...C('night', 'night', 'quiet', 'soft'),
  ...S('radio', 'lo-fi radio', 'lofi radio', 'lo fi radio', 'old radio sound'),
  ...A('radio', 'old radio'),
  ...C('radio', 'radio', 'lofi', 'lo-fi', 'lo fi', 'telephone'),
  ...S('water', 'underwater', 'under water', 'pani ke andar', 'paani ke andar'),
  ...S('hall', 'big hall', 'concert hall'),
  ...A('hall', 'hall', 'concert', 'stadium', 'auditorium', 'cathedral'),
  ...S('space', 'space echo'),
  ...A('space', 'space', 'echo', 'outer space'),
  ...A('slowed', 'slowed reverb', 'slowed + reverb', 'slowed and reverb', 'slowed & reverb', 'slow + reverb', 'slow reverb', 'slow and reverb', 'slowed', 'slowed down'),
  ...C('slowed', 'slow', 'reverb'),
  ...A('nightcore', 'nightcore', 'sped up', 'speed up'),
  ...S('chipmunk', 'chipmunk', 'chipmunks', 'chipmunk voice'),
  ...A('chipmunk', 'high pitch', 'high pitched'),
  ...S('deep', 'deep voice', 'deeper voice'),
  ...A('deep', 'low pitch', 'low pitched', 'deep', 'deeper'),
  ...A('mono', 'mono'),
];

/** Every name of a preset (help.ts). */
export const ALIAS_WORDS = (id: string): string[] => [EFFECT_PRESETS.find((p) => p.id === id)!.name, ...ALIASES.filter((a) => a.id === id && !a.cue).map((a) => a.words)];

const fold = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/\s*\+\s*/g, ' + ').replace(/\s+/g, ' ').trim();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Longest first, so "slowed reverb" beats "slowed" and "late night" beats "night". */
const SORTED = [...ALIASES].sort((a, b) => b.words.length - a.words.length).map((a) => ({ ...a, re: new RegExp(`(^|[^a-z])${esc(fold(a.words))}($|[^a-z])`) }));

/**
 * The preset named somewhere in `text` (rules): the preset, the text with its name taken out (`rest`), and whether the
 * name was a strong one. `cue` = an effect word is present (allows the cue-only aliases).
 */
export function presetIn(text: string, cue: boolean): { preset: EffectPreset; rest: string; strong: boolean } | null {
  const t = fold(text);
  for (const a of SORTED) {
    if (a.cue && !cue) continue;
    if (a.re.test(t)) return { preset: EFFECT_PRESETS.find((p) => p.id === a.id)!, rest: t.replace(a.re, '$1 $2'), strong: !!a.strong };
  }
  return null;
}

/** A preset from a name in anyone's words (the model's argument, a typed command): id, panel name or alias. */
export function findPreset(name: string): EffectPreset | null {
  const t = fold(name).replace(/\b(effects?|presets?|mode|filter|sound|the)\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  const exact = EFFECT_PRESETS.find((p) => p.id === t || fold(p.name) === t || fold(PRESETS.find((x) => x.id === p.id)!.name) === t);
  if (exact) return exact;
  const alias = ALIASES.find((a) => fold(a.words) === t);
  if (alias) return EFFECT_PRESETS.find((p) => p.id === alias.id)!;
  return presetIn(t, true)?.preset ?? null;
}
