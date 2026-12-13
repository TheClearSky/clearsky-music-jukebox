import { describe, expect, it } from 'vitest';
import { PitchShifter } from '@/player/pitchCore';
import { pitchRatio, presetValues, isNeutral, FLAT } from '@/player/sound';

/** Render `seconds` of a sine through the shifter in 128-sample blocks (like an AudioWorklet) and return the output. */
function run(semitones: number, hz: number, seconds = 1, rate = 48000) {
  const sh = new PitchShifter(rate);
  sh.ratio = pitchRatio(semitones);
  const n = Math.round(seconds * rate);
  const out = new Float32Array(n);
  const inp = new Float32Array(128), o = new Float32Array(128);
  for (let b = 0; b < n; b += 128) {
    for (let i = 0; i < 128; i++) inp[i] = Math.sin((2 * Math.PI * hz * (b + i)) / rate);
    sh.process([inp], [o]);
    out.set(o.subarray(0, Math.min(128, n - b)), b);
  }
  return out;
}
function freq(d: Float32Array, rate = 48000) {
  const from = d.length >> 1;
  let c = 0;
  for (let i = from + 1; i < d.length; i++) if (d[i - 1] < 0 && d[i] >= 0) c++;
  return c / ((d.length - from) / rate);
}
const rms = (d: Float32Array) => Math.sqrt(d.subarray(d.length >> 1).reduce((s, x) => s + x * x, 0) / (d.length - (d.length >> 1)));

describe('pitch shifter', () => {
  it('moves a 440 Hz sine by the asked semitones, within 1 %', () => {
    for (const st of [-12, -5, -1, 1, 7, 12]) {
      const got = freq(run(st, 440));
      expect(Math.abs(got / (440 * pitchRatio(st)) - 1)).toBeLessThan(0.01);
    }
  });
  it('keeps the level within 1.5 dB (the two grain weights add to one)', () => {
    for (const st of [-7, 5]) {
      const db = 20 * Math.log10(rms(run(st, 440)) / Math.SQRT1_2);
      expect(Math.abs(db)).toBeLessThan(1.5);
    }
  });
  it('a pitch of 0 is the bypass (silent wet path; fx.ts routes the dry signal around it)', () => {
    expect(rms(run(0, 440, 0.2))).toBe(0);
  });
  it('pitch is part of the sound settings', () => {
    expect(FLAT.pitch).toBe(0);
    expect(isNeutral({ ...FLAT, pitch: 2 })).toBe(false);
    expect(presetValues('chipmunk').pitch).toBe(7);
    expect(pitchRatio(12)).toBeCloseTo(2);
  });
});
