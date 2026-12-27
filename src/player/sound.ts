import { saveLocal } from '@/lib/keepStorage';
import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import { graphActs, GraphSchema } from './graph/effects';

/**
 * Sound settings: EQ, filters and effects (2026-12-10: "an eq, easy to access and use, an effects thing, with
 * slider for reverb etc other effects if a user wants to try something crazy. It should have low pass and high pass
 * filters too, easy to use"). Pure state + presets + the maths the UI and the audio graph share; the Web Audio graph
 * itself is fx.ts. Stored in this browser. Flat = every value neutral = the chain is transparent.
 */
export const EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const EQ_MAX_DB = 12;
export const LOWCUT = { min: 20, max: 2000 } as const; // high-pass corner; 20 Hz = off
export const HIGHCUT = { min: 200, max: 20000 } as const; // low-pass corner; 20 kHz = off
export const PITCH_MAX = 12; // semitones either way (one octave)

export const SoundSchema = z.object({
  on: z.boolean().default(true),
  preset: z.string().default('flat'),
  eq: z.array(z.number().min(-EQ_MAX_DB).max(EQ_MAX_DB)).length(EQ_FREQS.length).default(EQ_FREQS.map(() => 0)),
  lowcut: z.number().min(LOWCUT.min).max(LOWCUT.max).default(LOWCUT.min),
  highcut: z.number().min(HIGHCUT.min).max(HIGHCUT.max).default(HIGHCUT.max),
  reverb: z.number().min(0).max(1).default(0),
  room: z.number().min(0).max(1).default(0.5),
  echo: z.number().min(0).max(1).default(0),
  echoTime: z.number().min(0.05).max(1).default(0.35),
  drive: z.number().min(0).max(1).default(0),
  width: z.number().min(0).max(2).default(1),
  /** Left -1, middle 0, right 1. */
  pan: z.number().min(-1).max(1).default(0),
  /** The sound travels from ear to ear by itself, around where `pan` stands. */
  autoPan: z.boolean().default(false),
  speed: z.number().min(0.5).max(1.5).default(1),
  keepPitch: z.boolean().default(true),
  /** Pitch shift in semitones at the same speed (2026-12-11: "it needs to have a pitch control too"). */
  pitch: z.number().min(-PITCH_MAX).max(PITCH_MAX).default(0),
  /** Advanced Effects (M15): effects wired as nodes, after the ones above. None: exactly the sliders. */
  graph: GraphSchema.optional(),
});
export type Sound = z.infer<typeof SoundSchema>;
export const FLAT: Sound = SoundSchema.parse({});

type Preset = { id: string; name: string; set: Partial<Sound> };
const eq = (...db: number[]) => db;
/** Presets start from Flat, so picking one never leaves a stray value behind. */
export const PRESETS: Preset[] = [
  { id: 'flat', name: 'Flat', set: {} },
  { id: 'bass', name: 'Bass boost', set: { eq: eq(7, 6, 4, 1.5, 0, 0, 0, 0, 0, 0) } },
  { id: 'treble', name: 'Bright', set: { eq: eq(0, 0, 0, 0, 0, 0.5, 2, 4, 5, 5) } },
  { id: 'vocal', name: 'Vocals', set: { eq: eq(-3, -2, -1, 0, 1.5, 3, 3.5, 2, 0, -1), lowcut: 60 } },
  { id: 'night', name: 'Late night', set: { eq: eq(-4, -3, -1, 0, 0, 0.5, 1, 0, -2, -3) } },
  { id: 'radio', name: 'Lo-fi radio', set: { lowcut: 400, highcut: 3600, drive: 0.35, width: 0.2, eq: eq(0, 0, 0, 0, 2, 3, 2, 0, 0, 0) } },
  { id: 'water', name: 'Underwater', set: { highcut: 450, reverb: 0.3, room: 0.4, eq: eq(4, 3, 2, 0, 0, 0, 0, 0, 0, 0) } },
  { id: 'hall', name: 'Concert hall', set: { reverb: 0.42, room: 0.8, width: 1.2 } },
  { id: 'space', name: 'Space echo', set: { echo: 0.42, echoTime: 0.38, reverb: 0.3, room: 0.9, width: 1.6, highcut: 9000 } },
  { id: 'slowed', name: 'Slowed + reverb', set: { speed: 0.85, keepPitch: false, reverb: 0.4, room: 0.75, eq: eq(2, 2, 1, 0, 0, 0, 0, -1, -2, -2) } },
  { id: 'nightcore', name: 'Nightcore', set: { speed: 1.25, keepPitch: false, eq: eq(2, 1, 0, 0, 0, 0, 1, 2, 2, 1) } },
  { id: 'chipmunk', name: 'Chipmunk', set: { pitch: 7, eq: eq(-2, -1, 0, 0, 0, 0, 0, 1, 1, 0) } },
  { id: 'deep', name: 'Deep voice', set: { pitch: -5, eq: eq(1, 1, 0, 0, 0, 0, 0, -1, -2, -2) } },
  { id: 'mono', name: 'Mono', set: { width: 0 } },
];
export function presetValues(id: string): Sound {
  const p = PRESETS.find((x) => x.id === id) ?? PRESETS[0];
  return { ...SoundSchema.parse({ ...FLAT, ...p.set, preset: p.id, on: true }), graph: undefined }; // (said, so that it goes)
}

/** Slider position 0-1 <-> frequency on a log scale (what ears hear as even steps). */
export const toFreq = (pos: number, min: number, max: number) => Math.round(min * (max / min) ** Math.min(1, Math.max(0, pos)));
export const fromFreq = (hz: number, min: number, max: number) => Math.log(hz / min) / Math.log(max / min);
/** Semitones -> frequency ratio (+12 = double). */
export const pitchRatio = (semitones: number) => 2 ** (semitones / 12);
export const fmtPitch = (st: number) => (st === 0 ? 'Original' : `${st > 0 ? '+' : '−'}${Math.abs(st)} semitone${Math.abs(st) === 1 ? '' : 's'}`);
export const fmtHz = (hz: number) => (hz >= 1000 ? `${+(hz / 1000).toFixed(hz >= 10000 ? 0 : 1)} kHz` : `${Math.round(hz)} Hz`);

/** Pre-gain in dB so EQ boosts do not clip: give back half of the largest boost (the limiter catches the rest). */
export const headroomDb = (s: Sound) => -Math.max(0, ...s.eq) * 0.5 - s.drive * 4;

/** Auto pan: seconds for one trip (left, right and back). */
export const AUTO_PAN_SECONDS = 8;
/** How far auto pan travels to each side of `pan`: all the way, but never past the end. */
export const autoPanDepth = (s: Pick<Sound, 'on' | 'pan' | 'autoPan'>) => (s.on && s.autoPan ? 1 - Math.abs(s.pan) * 0.5 : 0);
/** Panning folds one side into the other (up to twice the level in one ear): this much is given back. */
export const panGain = (x: number) => 1 - 0.45 * Math.min(1, Math.abs(x));

/** Reverb tail length in seconds for a room size 0-1 (small room 0.6 s -> cathedral 6 s). */
export const reverbSeconds = (room: number) => 0.6 * 10 ** Math.min(1, Math.max(0, room));

/** True when the settings change nothing (the UI shows "Flat"). */
export const isNeutral = (s: Sound) =>
  s.eq.every((g) => g === 0) && s.lowcut <= LOWCUT.min && s.highcut >= HIGHCUT.max && s.reverb === 0 && s.echo === 0 && s.drive === 0 && s.width === 1 && s.pan === 0 && !s.autoPan && s.speed === 1 && s.pitch === 0 && !graphActs(s.graph);

const KEY = 'clearsky-music-jukebox-sound-v1';
function read(): Sound {
  try {
    return SoundSchema.parse(JSON.parse(localStorage.getItem(KEY) ?? '{}'));
  } catch {
    return FLAT;
  }
}
let state: Sound = typeof localStorage === 'undefined' ? FLAT : read();
const listeners = new Set<() => void>();
export const sound = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  /** A manual change marks the preset as "custom" unless `preset` is given. */
  set(patch: Partial<Sound>) {
    state = SoundSchema.parse({ ...state, preset: 'custom', ...patch });
    saveLocal(KEY, JSON.stringify(state));
    for (const l of listeners) l();
  },
  preset(id: string) {
    sound.set(presetValues(id));
  },
};
export const useSound = () => useSyncExternalStore(sound.subscribe, sound.get);
