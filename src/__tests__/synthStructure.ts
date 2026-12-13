/**
 * Synthetic SONGS as PCM for the song-structure analyser tests (M9, 2026-12-12), in the spirit of synthSongs.ts: every
 * part is made from simple sounds (sine kick with a pitch drop, noise snare / hats / risers, harmonic chords, a sine
 * melody, a sub bass) on a known tempo grid, so the ground truth (beats, downbeats, section starts, the drop) is exact.
 *
 * `edmSong`: intro / verse / chorus / verse / chorus / build / drop / outro, 8 bars each, after a one-beat pickup.
 * `popSong`: intro / verse / chorus / verse / chorus / bridge / chorus / outro with the bass playing throughout (no drop).
 */
import { rng } from './synthSongs';

export const SYN_SR = 22050;
export type SynSection = { label: string; bars: number };
export type SynSong = { pcm: Float32Array; sr: number; bpm: number; firstDownbeat: number; sections: (SynSection & { start: number })[]; dropTime: number | null; beatTimes: number[]; downbeatTimes: number[] };

const midiHz = (m: number) => 440 * 2 ** ((m - 69) / 12);
type Chord = number[]; // midi notes
const AM: Chord = [57, 60, 64], F: Chord = [53, 57, 60], C: Chord = [60, 64, 67], G: Chord = [55, 59, 62];
const DM: Chord = [62, 65, 69], BB: Chord = [58, 62, 65], EM: Chord = [52, 55, 59], D: Chord = [62, 66, 69];

type Part = 'intro' | 'verse' | 'chorus' | 'build' | 'drop' | 'outro' | 'bridge';
const PROG: Record<Part, Chord[]> = {
  intro: [AM, AM, F, F],
  verse: [AM, F, C, G],
  chorus: [DM, BB, F, C],
  build: [DM, BB, F, C],
  drop: [DM, BB, F, C],
  outro: [DM, DM, BB, BB],
  bridge: [EM, D, EM, D],
};
// Melody (scale steps over the chord root, per beat) for the parts that have one.
const MELODY: Partial<Record<Part, number[]>> = {
  verse: [0, 3, 7, 3, 0, 5, 3, 0],
  chorus: [12, 10, 7, 12, 14, 12, 10, 7],
  bridge: [7, 5, 3, 2, 3, 5, 7, 10],
};

export function synthSong(plan: SynSection[], bpm: number, seed = 7, opts: { bassAlways?: boolean } = {}): SynSong {
  const sr = SYN_SR, r = rng(seed);
  const beat = 60 / bpm, bar = 4 * beat;
  const lead = 0.2 + beat; // 0.2 s of silence, then a one-beat pickup
  const totalBars = plan.reduce((s, p) => s + p.bars, 0);
  const dur = lead + totalBars * bar + 1.5;
  const pcm = new Float32Array(Math.ceil(dur * sr));
  const add = (t0: number, len: number, fn: (age: number) => number) => {
    const a = Math.max(0, Math.round(t0 * sr)), b = Math.min(pcm.length, Math.round((t0 + len) * sr));
    for (let i = a; i < b; i++) pcm[i] += fn((i - a) / sr);
  };
  const kick = (t: number, g: number) => {
    let ph = 0;
    add(t, 0.4, (age) => {
      const f = 45 + 75 * Math.exp(-age / 0.03);
      ph += (2 * Math.PI * f) / sr;
      return g * Math.exp(-age / 0.13) * Math.sin(ph);
    });
  };
  const snare = (t: number, g: number) => add(t, 0.25, (age) => g * Math.exp(-age / 0.07) * ((r() * 2 - 1) * 0.8 + 0.3 * Math.sin(2 * Math.PI * 190 * age)));
  let lastN = 0;
  const hat = (t: number, g: number) =>
    add(t, 0.06, (age) => {
      const w = r() * 2 - 1, v = w - lastN;
      lastN = w;
      return g * Math.exp(-age / 0.015) * v * 0.5;
    });
  const crash = (t: number, g: number) => add(t, 1.6, (age) => g * Math.exp(-age / 0.5) * (r() * 2 - 1));
  const tone = (t: number, len: number, hz: number, g: number, harmonics: number, attack = 0.01, decay = 10) =>
    add(t, len, (age) => {
      const env = Math.min(1, age / attack) * Math.exp(-age / decay) * Math.min(1, (len - age) / 0.02);
      let s = 0;
      for (let h = 1; h <= harmonics; h++) s += Math.sin(2 * Math.PI * hz * h * age) / h;
      return g * env * s;
    });
  // Pickup: a hat and a snare on the beat before the first downbeat.
  hat(lead - beat, 0.15);
  snare(lead - beat, 0.08);
  const sections: SynSong['sections'] = [];
  const beatTimes: number[] = [], downbeatTimes: number[] = [];
  let dropTime: number | null = null;
  let barNo = 0;
  for (const sec of plan) {
    const part = sec.label as Part;
    const start = lead + barNo * bar;
    sections.push({ ...sec, start });
    if (part === 'drop' && dropTime === null) dropTime = start;
    if (part !== 'intro' && part !== 'build') crash(start, part === 'drop' ? 0.25 : 0.12);
    for (let k = 0; k < sec.bars; k++) {
      const t = start + k * bar;
      const chord = PROG[part][k % 4];
      const root = chord[0];
      downbeatTimes.push(t);
      for (let q = 0; q < 4; q++) beatTimes.push(t + q * beat);
      const progress = k / sec.bars;
      switch (part) {
        case 'intro':
        case 'outro': {
          const fade = part === 'outro' ? 1 - progress * 0.8 : 1;
          for (const m of chord) tone(t, bar, midiHz(m), 0.05 * fade, 4, 0.3, 4);
          for (let e = 0; e < 8; e++) hat(t + e * beat * 0.5, 0.08 * fade);
          if (part === 'intro') kick(t, 0.25); // a soft kick on the one only
          break;
        }
        case 'verse':
        case 'bridge':
          for (const m of chord) tone(t, bar, midiHz(m), 0.045, 3, 0.01, 1.2);
          kick(t, 0.6), kick(t + 2 * beat, 0.45);
          snare(t + beat, 0.22), snare(t + 3 * beat, 0.22);
          for (let e = 0; e < 8; e++) hat(t + e * beat * 0.5, 0.1);
          for (let e = 0; e < 8; e++) tone(t + e * beat * 0.5, beat * 0.45, midiHz(root - 24), 0.22, 3, 0.005, 0.25);
          for (let q = 0; q < 4; q++) tone(t + q * beat, beat * 0.9, midiHz(root + 12 + (MELODY[part]![(k % 2) * 4 + q] ?? 0)), 0.06, 2, 0.02, 0.6);
          break;
        case 'chorus':
          for (const m of chord) for (const o of [0, 12]) tone(t, bar, midiHz(m + o), 0.04, 8, 0.01, 3);
          for (let q = 0; q < 4; q++) kick(t + q * beat, q === 0 ? 0.75 : 0.6);
          snare(t + beat, 0.3), snare(t + 3 * beat, 0.3);
          for (let e = 0; e < 16; e++) hat(t + e * beat * 0.25, 0.08);
          for (let e = 0; e < 8; e++) tone(t + e * beat * 0.5, beat * 0.45, midiHz(root - 24), 0.26, 3, 0.005, 0.3);
          for (let q = 0; q < 4; q++) tone(t + q * beat, beat * 0.9, midiHz(root + 12 + (MELODY.chorus![(k % 2) * 4 + q] ?? 0)), 0.08, 3, 0.02, 0.6);
          break;
        case 'build': {
          for (const m of chord) tone(t, bar, midiHz(m), 0.03 + 0.04 * progress, 6, 0.05, 4);
          const per = progress < 0.5 ? 2 : progress < 0.75 ? 4 : 8; // 8ths -> 16ths -> 32nds
          for (let e = 0; e < 4 * per; e++) snare(t + (e * beat) / per, 0.06 + 0.2 * progress);
          add(t, bar, (age) => (0.02 + 0.12 * (progress + age / bar / sec.bars)) * (r() * 2 - 1) * 0.5); // riser noise
          break;
        }
        case 'drop':
          for (let q = 0; q < 4; q++) kick(t + q * beat, 0.9);
          snare(t + beat, 0.35), snare(t + 3 * beat, 0.35);
          for (let e = 0; e < 8; e++) hat(t + e * beat * 0.5 + beat * 0.25, 0.1);
          tone(t, bar, midiHz(root - 36 + 12), 0.5, 2, 0.01, 8); // sub bass, held for the bar
          for (const m of chord) for (let e = 0; e < 8; e++) tone(t + e * beat * 0.5, beat * 0.3, midiHz(m + 12), 0.035, 10, 0.003, 0.2);
          break;
      }
      if (opts.bassAlways && (part === 'intro' || part === 'outro')) tone(t, bar, midiHz(root - 24), 0.15, 2, 0.05, 6);
    }
    barNo += sec.bars;
  }
  // Light noise floor and a gentle limiter.
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.tanh(pcm[i] + (r() * 2 - 1) * 0.0005);
  return { pcm, sr, bpm, firstDownbeat: lead, sections, dropTime, beatTimes, downbeatTimes };
}

export const EDM_PLAN: SynSection[] = ['intro', 'verse', 'chorus', 'verse', 'chorus', 'build', 'drop', 'outro'].map((label) => ({ label, bars: 8 }));
export const POP_PLAN: SynSection[] = [
  { label: 'intro', bars: 4 }, { label: 'verse', bars: 8 }, { label: 'chorus', bars: 8 }, { label: 'verse', bars: 8 },
  { label: 'chorus', bars: 8 }, { label: 'bridge', bars: 8 }, { label: 'chorus', bars: 8 }, { label: 'outro', bars: 4 },
];
export const edmSong = (bpm = 128, seed = 7) => synthSong(EDM_PLAN, bpm, seed);
export const popSong = (bpm = 96, seed = 11) => synthSong(POP_PLAN, bpm, seed, { bassAlways: true });
