import { describe, expect, it } from 'vitest';
import { analyse, initialAnalyser, middle9, swapSorted, type Features } from '@/stage/audioBands';
import { aWeightingDb, loud01, loudnessWeightDb } from '@/stage/loudness';

const SR = 48000, N = 1024; // fftSize 2048 -> 1024 bins, 23.4 Hz each
const HZ = SR / 2 / N;
/** A dB spectrum with energy in [loHz, hiHz] at `db`, silence (-100 dB) elsewhere. */
function spectrum(parts: [number, number, number][]): Float32Array {
  const s = new Float32Array(N).fill(-100);
  for (const [lo, hi, db] of parts) for (let i = Math.floor(lo / HZ); i <= Math.ceil(hi / HZ) && i < N; i++) s[i] = db;
  return s;
}
/** Run `frames` frames of the same spectrum at 60 fps; returns the last features. */
function steady(s: Float32Array, frames = 60, side: Float32Array | null = null): Features {
  let st = initialAnalyser();
  let f!: Features;
  for (let i = 0; i < frames; i++) ({ state: st, f } = analyse(st, s, SR, i * 16.7, 16.7, { side }));
  return { ...f, bands: [...f.bands] };
}
/** A pure tone as the analyser shows it (Blackman main lobe over ~3 bins). */
function tone(hz: number, db: number): Float32Array {
  const s = new Float32Array(N).fill(-120);
  const k = Math.round(hz / HZ);
  s[k] = db;
  s[k - 1] = s[k + 1] = db - 6;
  return s;
}

describe('stage audio features', () => {
  it('puts a bass-heavy signal in the bass band and a bright one in the highs', () => {
    const lo = steady(spectrum([[60, 250, -20]]), 30);
    expect(lo.bands[1]).toBeGreaterThan(0.4);
    expect(lo.bands[4]).toBeLessThan(0.05);
    const hi = steady(spectrum([[4000, 12000, -20]]), 30);
    expect(hi.bands[4]).toBeGreaterThan(0.6);
    expect(hi.bright).toBeGreaterThan(lo.bright);
  });

  it('envelopes rise fast and fall slowly', () => {
    let st = initialAnalyser();
    let f;
    ({ state: st, f } = analyse(st, spectrum([[60, 250, -20]]), SR, 0, 16));
    const afterOneFrameUp = f.bands[1];
    for (let i = 1; i < 30; i++) ({ state: st, f } = analyse(st, spectrum([[60, 250, -20]]), SR, i * 16, 16));
    const full = f.bands[1];
    ({ state: st, f } = analyse(st, spectrum([]), SR, 500, 16));
    const afterOneFrameDown = f.bands[1];
    expect(afterOneFrameUp / full).toBeGreaterThan(0.35); // ~42 % of the way up in one 16 ms frame (30 ms attack)
    expect(afterOneFrameDown / full).toBeGreaterThan(0.9); // only ~6 % down in one frame (250 ms release)
  });

  it('accents (the only thing allowed to touch brightness) are limited to 1 per second even on 180 BPM onsets', () => {
    let st = initialAnalyser();
    let accents = 0, onsets = 0;
    // 10 s at 60 fps; a hard hit every 333 ms (180 BPM), quiet between.
    for (let i = 0; i < 600; i++) {
      const t = i * (1000 / 60);
      const hit = Math.floor(t / 333.3) !== Math.floor((t - 1000 / 60) / 333.3);
      const s = hit ? spectrum([[20, 12000, -10]]) : spectrum([[60, 250, -45], [1000, 4000, -50]]);
      const r = analyse(st, s, SR, t, 1000 / 60);
      st = r.state;
      if (r.f.onset) onsets++;
      if (r.f.accent) accents++;
    }
    expect(onsets).toBeGreaterThan(20); // the beats are detected...
    expect(accents).toBeLessThanOrEqual(10); // ...but at most 1 brightness accent per second (PSE target)
    expect(accents).toBeGreaterThan(3);
  });
});

describe('perceptual weighting (ISO 226, 70 phon)', () => {
  it('follows the equal-loudness contour: deep bass far down, 2-5 kHz up, 0 dB at 1 kHz', () => {
    expect(loudnessWeightDb(1000)).toBeCloseTo(0, 5);
    expect(loudnessWeightDb(50)).toBeLessThan(-20);
    expect(loudnessWeightDb(100)).toBeLessThan(-10);
    expect(loudnessWeightDb(3150)).toBeGreaterThan(2);
    // Rises from 20 Hz to 1 kHz (ISO 226 has a small +0.2 dB bump near 800 Hz, so 800 is left out).
    let prev = -Infinity;
    for (const f of [20, 31.5, 50, 80, 125, 200, 315, 500, 1000]) {
      expect(loudnessWeightDb(f)).toBeGreaterThan(prev);
      prev = loudnessWeightDb(f);
    }
    // Milder than A-weighting (a 40-phon curve) in the bass, as a 70-phon contour should be... but the same direction.
    expect(loudnessWeightDb(100)).toBeGreaterThan(aWeightingDb(100) + 2);
  });

  it('equal-dB sines: 3 kHz reads louder than 1 kHz, which reads far louder than 50 Hz', () => {
    const s50 = steady(tone(50, -20)), s1k = steady(tone(1000, -20)), s3k = steady(tone(3000, -20));
    expect(s3k.level).toBeGreaterThan(s1k.level);
    expect(s1k.level).toBeGreaterThan(s50.level * 2);
    // The rumble's own band (sub) is quieter than the 3 kHz tone's band (mid) at the same dB.
    expect(s3k.bands[3]).toBeGreaterThan(s50.bands[0] * 2);
  });

  it('a spectrum shaped to sound equally loud everywhere comes out roughly flat across the bands', () => {
    // Pink noise (power per bin ~ 1/f: equal power per octave), divided by the equal-loudness weighting.
    const s = new Float32Array(N).fill(-120);
    for (let i = 1; i < N; i++) {
      const f = i * HZ;
      if (f >= 20 && f < 12000) s[i] = -40 - 10 * Math.log10(f / 1000) - loudnessWeightDb(f);
    }
    // Voice-band harmonic attenuation would tilt a steady test signal: read it in voice drive (no music/voice bias).
    let st = initialAnalyser();
    st.vm.mix = 1;
    st.vm.mode = 'voice';
    let f!: Features;
    for (let i = 0; i < 60; i++) ({ state: st, f } = analyse(st, s, SR, i * 16.7, 16.7));
    const b = f.bands;
    expect(Math.min(...b)).toBeGreaterThan(0.05);
    expect(Math.max(...b) / Math.min(...b)).toBeLessThan(1.35);
    // The same pink noise UNweighted: the bass bands sound quieter than the mids.
    const raw = new Float32Array(N).fill(-120);
    for (let i = 1; i < N; i++) if (i * HZ >= 20 && i * HZ < 12000) raw[i] = -40 - 10 * Math.log10((i * HZ) / 1000);
    st = initialAnalyser();
    st.vm.mix = 1;
    st.vm.mode = 'voice';
    for (let i = 0; i < 60; i++) ({ state: st, f } = analyse(st, raw, SR, i * 16.7, 16.7));
    expect(f.bands[0]).toBeLessThan(f.bands[3] * 0.5);
  });

  it('loudness follows Stevens: 10 dB quieter sounds half as loud', () => {
    expect(loud01(-40, -30) / loud01(-30, -30)).toBeGreaterThan(0.45);
    expect(loud01(-40, -30) / loud01(-30, -30)).toBeLessThan(0.55);
  });
});

// ---- music over voice -------------------------------------------------------------------------------------------
type Scene = { voice: boolean; drums: boolean; bass: boolean; pad: boolean; keys?: boolean; stereo: 'none' | 'music' | 'reverb' };
const P = (db: number) => 10 ** (db / 10);
const dB = (p: number) => 10 * Math.log10(Math.max(p, 1e-16));
const KICK_MS = 500, HAT_MS = 250;
/** Syllable starts: irregular (not on the drum grid), in 2.2 s phrases with 0.7 s pauses. */
function syllable(t: number): { on: boolean; start: boolean; env: number } {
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
/** One analyser frame (mid = L+R, side = L-R) for a scene at time t (ms). */
function frame(sc: Scene, t: number): { mid: Float32Array; side: Float32Array | null; drumHit: boolean } {
  const mid = new Float64Array(N).fill(P(-110));
  const side = new Float64Array(N).fill(P(-120));
  const add = (arr: Float64Array, i: number, p: number) => i > 0 && i < N && (arr[i] += p);
  let drumHit = false;
  if (sc.voice) {
    const s = syllable(t);
    if (s.on) {
      const f0 = 200 + 40 * Math.sin(t / 700);
      for (let h = 1; f0 * h < 5000; h++) {
        const f = f0 * h;
        const formant = Math.max(P(-30) * (f < 1000 ? 1 : (1000 / f) ** 2.5), P(-90));
        const k = Math.round(f / HZ);
        add(mid, k, formant * s.env);
        add(mid, k - 1, formant * s.env * 0.25);
        add(mid, k + 1, formant * s.env * 0.25);
        if (sc.stereo === 'reverb') add(side, k, formant * 0.01);
      }
      if (s.start) for (let i = Math.round(3000 / HZ); i < Math.round(9000 / HZ); i++) add(mid, i, P(-62)); // a consonant
    }
  }
  if (sc.drums) {
    const kt = t % KICK_MS, ht = t % HAT_MS;
    if (kt < 17 || ht < 17) drumHit = true;
    const kick = P(-18) * Math.exp(-kt / 120);
    for (let i = Math.round(40 / HZ); i <= Math.round(110 / HZ); i++) add(mid, i, kick);
    for (let i = Math.round(1000 / HZ); i <= Math.round(5000 / HZ); i++) add(mid, i, kick * 0.0003); // beater click
    const hat = P(-48) * Math.exp(-ht / 60);
    for (let i = Math.round(7000 / HZ); i <= Math.round(15000 / HZ); i++) (add(mid, i, hat), sc.stereo === 'music' && add(side, i, hat * 0.3));
  }
  if (sc.keys) {
    // Piano chords (C-E-G-C', then A-C-E-A') struck every second, each note with 8 decaying harmonics.
    const chord = Math.floor(t / 2000) % 2 ? [220, 261.6, 329.6, 440] : [261.6, 329.6, 392, 523.3];
    const decay = Math.exp(-(t % 1000) / 700);
    for (const n0 of chord)
      for (let h = 1; h <= 8; h++) {
        const k = Math.round((n0 * h) / HZ);
        const p = P(-38) * decay * h ** -1.6;
        add(mid, k, p);
        add(mid, k + 1, p * 0.25);
        if (sc.stereo === 'music') add(side, k, p * 0.3);
      }
  }
  if (sc.bass) for (let i = Math.round(55 / HZ); i <= Math.round(130 / HZ); i++) add(mid, i, P(-28));
  if (sc.pad)
    for (let i = Math.round(200 / HZ); i <= Math.round(3000 / HZ); i++) {
      const p = P(-52) * (i % 4 === 0 ? 4 : 1);
      add(mid, i, p);
      if (sc.stereo === 'music') add(side, i, p * 0.5);
    }
  const m = new Float32Array(N), s = new Float32Array(N);
  for (let i = 0; i < N; i++) (m[i] = dB(mid[i])), (s[i] = dB(side[i]));
  return { mid: m, side: sc.stereo === 'none' ? null : s, drumHit };
}

/** Run a list of [scene | null (silence), seconds] segments; returns per-frame modes and onset alignment. */
function run(segments: [Scene | null, number][], st = initialAnalyser()) {
  const modes: string[] = [];
  const voices: number[] = [];
  let t = 0;
  let lastDrum = -1e9, lastSyl = -1e9, lastKey = -1e9;
  let onDrum = 0, onSyl = 0, onKey = 0, onsets = 0;
  for (const [sc, sec] of segments) {
    const end = t + sec * 1000;
    for (; t < end; t += 1000 / 60) {
      const fr = sc ? frame(sc, t) : { mid: new Float32Array(N).fill(-140), side: null, drumHit: false };
      if (fr.drumHit) lastDrum = t;
      if (sc?.voice && syllable(t).start) lastSyl = t;
      if (sc?.keys && t % 1000 < 17) lastKey = t;
      const r = analyse(st, fr.mid, SR, t, 1000 / 60, { side: fr.side });
      st = r.state;
      modes.push(r.f.mode);
      voices.push(r.f.drive.voice);
      if (r.f.onset) {
        onsets++;
        if (t - lastDrum < 60) onDrum++;
        if (t - lastSyl < 60) onSyl++;
        if (t - lastKey < 60) onKey++;
      }
    }
  }
  const flips = modes.reduce((n, m, i) => n + (i > 0 && m !== modes[i - 1] ? 1 : 0), 0);
  return { st, modes, voices, flips, onsets, onDrum, onSyl, onKey, last: modes[modes.length - 1] };
}

const BAND: Scene = { voice: true, drums: true, bass: true, pad: true, stereo: 'music' };
const ACAPPELLA: Scene = { voice: true, drums: false, bass: false, pad: false, stereo: 'none' };

describe('music over voice', { timeout: 30_000 }, () => {
  it('a song with a band and a singer: the motion follows the music, and the onsets are the drums', () => {
    const r = run([[BAND, 25]]);
    expect(r.flips).toBe(0);
    expect(r.last).toBe('music');
    expect(Math.max(...r.voices)).toBeLessThan(0.01);
    expect(r.onsets).toBeGreaterThan(25);
    expect(r.onDrum / r.onsets).toBeGreaterThan(0.85);
  });

  it('the same band in MONO (no side signal) still counts as music', () => {
    const r = run([[{ ...BAND, stereo: 'none' }, 25]]);
    expect(r.flips).toBe(0);
    expect(r.last).toBe('music');
    expect(r.onDrum / r.onsets).toBeGreaterThan(0.85);
  });

  it('a voice-only song (a cappella, mono) switches to voice drive once, within ~10 s, and stays', () => {
    const r = run([[ACAPPELLA, 30]]);
    expect(r.last).toBe('voice');
    expect(r.flips).toBe(1);
    const switchedAt = r.modes.indexOf('voice') / 60;
    expect(switchedAt).toBeGreaterThan(3); // never on a whim
    expect(switchedAt).toBeLessThan(12);
    // Once switched, the onsets follow the syllables.
    const after = run([[ACAPPELLA, 20]], r.st);
    expect(after.flips).toBe(0);
    expect(after.onsets).toBeGreaterThan(5);
    expect(after.onSyl / after.onsets).toBeGreaterThan(0.6);
  });

  it('a voice with stereo reverb (no instruments) is still voice-only', () => {
    const r = run([[{ ...ACAPPELLA, stereo: 'reverb' }, 30]]);
    expect(r.last).toBe('voice');
    expect(r.flips).toBe(1);
  });

  it('silence never changes the mode (pauses, the gap between songs)', () => {
    const m = run([[BAND, 10], [null, 10]]);
    expect(m.flips).toBe(0);
    expect(m.last).toBe('music');
    const v = run([[ACAPPELLA, 20], [null, 10]]);
    expect(v.last).toBe('voice');
    expect(v.flips).toBe(1);
  });

  it('no flip-flop: a 3 s breakdown (voice + soft pad, no drums or bass) inside a song stays music', () => {
    const r = run([[BAND, 12], [{ voice: true, drums: false, bass: false, pad: true, stereo: 'music' }, 3], [BAND, 8]]);
    expect(r.flips).toBe(0);
    expect(r.last).toBe('music');
  });

  it.each([
    ['stereo', 'music'],
    ['mono', 'none'],
  ] as const)('a ballad: voice + piano only (no drums, no bass), %s, stays music', (_n, stereo) => {
    const r = run([[{ voice: true, drums: false, bass: false, pad: false, keys: true, stereo }, 30]]);
    expect(r.flips).toBe(0);
    expect(r.last).toBe('music');
  });

  it('a STEREO ballad: the onsets are the piano strikes, not the syllables (the centred singer cancels in L-R)', () => {
    const r = run([[{ voice: true, drums: false, bass: false, pad: false, keys: true, stereo: 'music' }, 25]]);
    // ~25 strikes, half of them chord changes. Since R3u a re-strike of the SAME decaying chord (~3 dB rise) is not a
    // sharp loudness change, so it may pass unmarked; every chord change must land.
    expect(r.onsets).toBeGreaterThanOrEqual(10);
    expect(r.onsets).toBeLessThan(45); // not ~90 syllables
    expect(r.onKey / r.onsets).toBeGreaterThan(0.6);
  });

  it('instruments coming in after an a cappella intro switch the drive back to music', () => {
    const r = run([[ACAPPELLA, 25], [BAND, 12]]);
    expect(r.flips).toBe(2);
    expect(r.last).toBe('music');
  });
});

describe('the two quick medians say what sorting says', () => {
  let seed = 5;
  // (few different values, so that equal ones meet too)
  const roll = (n: number) => Math.floor(((seed = (seed * 16807) % 2147483647) / 2147483647) * n);
  it('of nine frames', () => {
    for (let r = 0; r < 3000; r++) {
      const v = Float32Array.from({ length: 9 * 3 }, () => roll(r % 2 ? 6 : 1e6) / 7), nine = Array.from({ length: 9 }, (_, k) => v[k * 3 + 1]);
      expect(middle9(v, 1, 3)).toBe(nine.sort((a, b) => a - b)[4]);
    }
  });
  it('of a window that moves along', () => {
    for (const range of [5, 1e6]) {
      const v = Float32Array.from({ length: 2000 }, () => roll(range) / 7), row = v.slice(0, 17).sort();
      for (let i = 17; i < v.length; i++) {
        swapSorted(row, v[i - 17], v[i]);
        expect([...row]).toEqual([...v.slice(i - 16, i + 1).sort()]);
      }
    }
  });
  it('a level that is no number does not stop the page', () => {
    swapSorted(new Float32Array(17).fill(NaN), NaN, NaN);
    const st = initialAnalyser();
    analyse(st, new Float32Array(N).fill(-30), SR, 0, 16, { boostDb: NaN });
    expect(st.layout).not.toBeNull();
  });
});
