/**
 * Synthetic songs for the stage drive tests (M3-R3u, 2026-12-12): one analyser frame (L+R and L-R dB spectra, 1024 bins
 * at 48 kHz, as an AnalyserNode with smoothingTimeConstant 0 shows them) for a genre at time t, plus the ground-truth
 * events that start in that frame. Noise-like parts get per-bin exponential (chi-square, 2 dof) power fluctuation, as an
 * unsmoothed FFT of noise does; attacks ramp over ~20 ms (the 43 ms analysis window smears them over 2-3 frames).
 */
export const SR = 48000, N = 1024;
export const HZ = SR / 2 / N;
export type Genre = 'sub808' | 'midKick' | 'bassGuitar' | 'snareLed' | 'guitarStrum' | 'padHats' | 'padOnly' | 'acappella' | 'bandSinger' | 'ballad';
export const GENRES: Genre[] = ['sub808', 'midKick', 'bassGuitar', 'snareLed', 'guitarStrum', 'padHats', 'padOnly', 'acappella', 'bandSinger', 'ballad'];
export const GENRE_LABEL: Record<Genre, string> = {
  sub808: 'Sub-bass 808 (45-60 Hz) + hats',
  midKick: 'Mid-bass kick (90-160 Hz), steady sub, hats',
  bassGuitar: 'Bass guitar plucks (82-147 Hz notes), pad',
  snareLed: 'Snare-led (2 and 4 + rim), no kick',
  guitarStrum: 'Guitar strums (8ths, stereo)',
  padHats: 'Synth pad + 16th hats',
  padOnly: 'Sustained synth pad only (LFO + vibrato)',
  acappella: 'A cappella (voice only, mono)',
  bandSinger: 'Band + singer (stereo)',
  ballad: 'Ballad: singer + piano chords (stereo)',
};

const P = (db: number) => 10 ** (db / 10);
const dB = (p: number) => 10 * Math.log10(Math.max(p, 1e-16));
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const bin = (f: number) => Math.round(f / HZ);
/** Envelope of a hit started `age` ms ago: 20 ms ramp, then exponential decay. */
const hitEnv = (age: number, decay: number) => (age < 0 ? 0 : age < 20 ? age / 20 : Math.exp(-(age - 20) / decay));
/** Ages (ms) of the hits on a grid of `step` ms with offset `off`, the current and the previous one (decays overlap). */
const ages = (t: number, step: number, off = 0) => {
  const a = (((t - off) % step) + step) % step;
  return [a, a + step];
};

/** Syllables: irregular, in 2.2 s phrases with 0.7 s pauses. */
export function syllable(t: number): { on: boolean; start: boolean; env: number } {
  const ph = t % 2900;
  if (ph > 2200) return { on: false, start: false, env: 0 };
  const lens = [170, 260, 210, 330, 190, 240, 280, 200, 310, 220];
  let acc = 0;
  for (let k = 0; acc < 2200; k++) {
    const len = lens[k % lens.length];
    if (ph < acc + len) {
      const x = (ph - acc) / len;
      return { on: true, start: ph - acc < 17, env: x < 0.15 ? x / 0.15 : x > 0.75 ? Math.max(0.05, (1 - x) / 0.25) : 1 };
    }
    acc += len;
  }
  return { on: false, start: false, env: 0 };
}

/** `events`: bit 1 = the genre's main hits start in this frame (what should drive the motion), bit 2 = other hits. */
export type Frame = { mid: Float32Array; side: Float32Array | null; events: number };
/** A generator for one genre (its own noise seed); call with increasing t. `bpm` sets the grid (default 120). */
export function songFrames(g: Genre, bpm = 120, seed = 1) {
  const r = rng(seed);
  const beat = 60000 / bpm;
  const mid = new Float64Array(N), side = new Float64Array(N);
  const outM = new Float32Array(N), outS = new Float32Array(N);
  const stereo = g === 'guitarStrum' || g === 'bandSinger' || g === 'ballad' || g === 'padHats' || g === 'padOnly';
  const noise = (arr: Float64Array, lo: number, hi: number, p: number) => {
    for (let i = bin(lo); i <= bin(hi) && i < N; i++) arr[i] += p * -Math.log(1 - r() * 0.999999);
  };
  const harm = (arr: Float64Array, f0: number, n: number, p: number, tilt: number) => {
    for (let h = 1; h <= n; h++) {
      const k = bin(f0 * h);
      if (k <= 0 || k >= N - 1) break;
      const q = p * h ** -tilt;
      arr[k] += q;
      arr[k - 1] += q * 0.25;
      arr[k + 1] += q * 0.25;
    }
  };
  const pad = (t: number, lvl: number) => {
    // A saw chord, slow LFO (+-2 dB at 0.2 Hz) and a gentle vibrato (+-0.6 %): a sustained layer with no attacks.
    const lfo = 10 ** ((2 * Math.sin((t / 1000) * 2 * Math.PI * 0.2)) / 10);
    const vib = 1 + 0.006 * Math.sin((t / 1000) * 2 * Math.PI * 5);
    for (const f0 of [110, 138.6, 164.8, 220]) {
      harm(mid, f0 * vib, 30, P(lvl) * lfo, 1);
      if (stereo) harm(side, f0 * vib, 30, P(lvl - 6) * lfo, 1);
    }
  };
  return (t: number): Frame => {
    mid.fill(0);
    side.fill(0);
    noise(mid, 20, 20000, P(-96));
    noise(side, 20, 20000, P(-100));
    let events = 0;
    const starts = (step: number, off = 0) => {
      const a = (((t - off) % step) + step) % step;
      return a < 1000 / 60 && t - off >= 0;
    };
    switch (g) {
      case 'sub808': {
        // 808 on 1, the 'and' of 2, and 3 (syncopated), long decay; quiet hats on 8ths.
        const bar = beat * 4;
        for (const off of [0, beat * 1.5, beat * 2]) {
          for (const a of ages(t, bar, off)) {
            const e = hitEnv(a, 380);
            harm(mid, 50, 3, P(-6) * e, 2.2);
            noise(mid, 35, 70, P(-30) * e);
          }
          if (starts(bar, off)) events |= 1;
        }
        for (const a of ages(t, beat / 2)) noise(mid, 7000, 15000, P(-54) * hitEnv(a, 50));
        if (starts(beat / 2)) events |= 2;
        break;
      }
      case 'midKick': {
        // Four on the floor, body 90-160 Hz with a beater click; a steady sub under it (no attacks); hats on 8ths.
        for (const a of ages(t, beat)) {
          const e = hitEnv(a, 110);
          noise(mid, 90, 160, P(-20) * e);
          noise(mid, 2000, 5000, P(-50) * e * (a < 30 ? 1 : 0.2));
        }
        if (starts(beat)) events |= 1;
        harm(mid, 49, 2, P(-22), 1.5);
        for (const a of ages(t, beat / 2, beat / 4)) noise(mid, 7000, 15000, P(-54) * hitEnv(a, 50));
        if (starts(beat / 2, beat / 4)) events |= 2;
        break;
      }
      case 'bassGuitar': {
        // Plucked bass on 8ths, notes E2 A2 D3 G2, 10 harmonics, a pluck click, 250 ms decay; a soft pad.
        const notes = [82.4, 110, 146.8, 98];
        const step = beat / 2;
        const k = Math.floor(t / step);
        for (const [a, n] of [[t - k * step, k], [t - (k - 1) * step, k - 1]] as const) {
          if (n < 0) continue;
          const e = hitEnv(a, 250);
          harm(mid, notes[n % 4], 10, P(-14) * e, 1.2);
          if (a < 25) noise(mid, 200, 2000, P(-48) * (1 - a / 25));
        }
        if (starts(step)) events |= 1;
        pad(t, -50);
        break;
      }
      case 'snareLed': {
        // Snare on 2 and 4 (body 180-250 Hz + 1-8 kHz noise), a rim on the 'and's; a sustained pad; no kick.
        const bar = beat * 4;
        for (const off of [beat, beat * 3]) {
          for (const a of ages(t, bar, off)) {
            const e = hitEnv(a, 90);
            noise(mid, 180, 250, P(-26) * e);
            noise(mid, 1000, 8000, P(-38) * e);
          }
          if (starts(bar, off)) events |= 1;
        }
        for (const a of ages(t, beat, beat / 2)) noise(mid, 2000, 6000, P(-48) * hitEnv(a, 40));
        if (starts(beat, beat / 2)) events |= 2;
        pad(t, -52);
        break;
      }
      case 'guitarStrum': {
        // Strummed chords on 8ths (down-up), 6 strings x 12 harmonics, a pick noise burst, panned (stereo).
        const step = beat / 2;
        const chords = [[82.4, 123.5, 164.8, 207.7, 246.9, 329.6], [110, 164.8, 220, 277.2, 329.6, 440]];
        const k = Math.floor(t / step);
        for (const [a, n] of [[t - k * step, k], [t - (k - 1) * step, k - 1]] as const) {
          if (n < 0) continue;
          const e = hitEnv(a, 400) * (n % 2 ? 0.6 : 1);
          for (const f0 of chords[Math.floor(n / 8) % 2]) {
            harm(mid, f0, 12, P(-30) * e, 1.3);
            harm(side, f0, 12, P(-34) * e, 1.3);
          }
          if (a < 20) (noise(mid, 2000, 6000, P(-50)), noise(side, 2000, 6000, P(-54)));
        }
        if (starts(step)) events |= 1;
        break;
      }
      case 'padHats': {
        pad(t, -34);
        for (const a of ages(t, beat / 4)) {
          const e = hitEnv(a, 40);
          noise(mid, 6000, 15000, P(-50) * e);
          noise(side, 6000, 15000, P(-58) * e);
        }
        if (starts(beat / 4)) events |= 1;
        break;
      }
      case 'padOnly':
        pad(t, -34);
        break;
      case 'acappella':
      case 'ballad':
      case 'bandSinger': {
        const s = syllable(t);
        if (s.on) {
          const f0 = 200 + 40 * Math.sin(t / 700);
          for (let h = 1; f0 * h < 5000; h++) {
            const f = f0 * h;
            const formant = Math.max(P(-30) * (f < 1000 ? 1 : (1000 / f) ** 2.5), P(-90));
            const k = bin(f);
            mid[k] += formant * s.env;
            mid[k - 1] += formant * s.env * 0.25;
            mid[k + 1] += formant * s.env * 0.25;
          }
          if (s.start) noise(mid, 3000, 9000, P(-62));
        }
        if (g === 'acappella') {
          if (s.start) events |= 1;
          break;
        }
        if (g === 'ballad') {
          // Piano chords struck every beat, 8 harmonics per note, 700 ms decay, a little wider than the singer (side).
          const k = Math.floor(t / beat);
          for (const [a, n] of [[t - k * beat, k], [t - (k - 1) * beat, k - 1]] as const) {
            if (n < 0) continue;
            const e = hitEnv(a, 700);
            for (const f0 of Math.floor(n / 2) % 2 ? [220, 261.6, 329.6, 440] : [261.6, 329.6, 392, 523.3]) {
              harm(mid, f0, 8, P(-38) * e, 1.6);
              harm(side, f0, 8, P(-44) * e, 1.6);
            }
            if (a < 15) noise(mid, 500, 4000, P(-60));
          }
          if (starts(beat)) events |= 1;
          if (s.start) events |= 2;
          break;
        }
        // The band: four-on-floor kick, snare on 2 and 4, hats, a bass line, a pad (stereo).
        for (const a of ages(t, beat)) noise(mid, 45, 110, P(-18) * hitEnv(a, 120));
        for (const a of ages(t, beat * 2, beat)) {
          const e = hitEnv(a, 90);
          noise(mid, 180, 250, P(-30) * e);
          noise(mid, 1000, 8000, P(-40) * e);
          noise(side, 1000, 8000, P(-48) * e);
        }
        for (const a of ages(t, beat / 2)) (noise(mid, 7000, 15000, P(-50) * hitEnv(a, 50)), noise(side, 7000, 15000, P(-56) * hitEnv(a, 50)));
        harm(mid, 55, 4, P(-26), 1.5);
        pad(t, -50);
        if (starts(beat / 2)) events |= 1; // kicks, snares and hats all land on the 8th grid
        break;
      }
    }
    for (let i = 0; i < N; i++) (outM[i] = dB(mid[i])), (outS[i] = dB(side[i]));
    return { mid: outM, side: stereo ? outS : null, events };
  };
}
