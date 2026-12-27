import { describe, expect, it } from 'vitest';
import { autoPanDepth, panGain, EQ_FREQS, FLAT, HIGHCUT, LOWCUT, PRESETS, SoundSchema, fmtHz, fromFreq, headroomDb, isNeutral, presetValues, reverbSeconds, toFreq } from '@/player/sound';

describe('sound settings', () => {
  it('flat is neutral and has no headroom cut', () => {
    expect(isNeutral(FLAT)).toBe(true);
    expect(headroomDb(FLAT)).toBeCloseTo(0);
    expect(FLAT.eq).toHaveLength(EQ_FREQS.length);
  });

  it('every preset parses, starts from flat, and all but Flat change the sound', () => {
    for (const p of PRESETS) {
      const v = presetValues(p.id);
      expect(() => SoundSchema.parse(v)).not.toThrow();
      expect(v.preset).toBe(p.id);
      expect(isNeutral(v)).toBe(p.id === 'flat');
    }
  });

  it('log slider maps the ends exactly and round-trips', () => {
    expect(toFreq(0, LOWCUT.min, LOWCUT.max)).toBe(LOWCUT.min);
    expect(toFreq(1, HIGHCUT.min, HIGHCUT.max)).toBe(HIGHCUT.max);
    for (const hz of [50, 200, 1000, 5000]) expect(Math.abs(toFreq(fromFreq(hz, 20, 20000), 20, 20000) - hz)).toBeLessThanOrEqual(1);
    // the middle of the high-cut slider is ~2 kHz (log), not ~10 kHz (linear)
    expect(toFreq(0.5, HIGHCUT.min, HIGHCUT.max)).toBe(2000);
  });

  it('pan: old settings stand in the middle; pan and auto pan count as effects', () => {
    expect(SoundSchema.parse({})).toMatchObject({ pan: 0, autoPan: false });
    expect([isNeutral({ ...FLAT, pan: 0.2 }), isNeutral({ ...FLAT, autoPan: true })]).toEqual([false, false]);
    expect([0, 1, -1].map(panGain)).toEqual([1, 0.55, 0.55]);
    expect([{ ...FLAT, autoPan: true }, { ...FLAT, autoPan: true, pan: 1 }, FLAT, { ...FLAT, autoPan: true, on: false }].map(autoPanDepth)).toEqual([1, 0.5, 0, 0]);
  });

  it('boosts get headroom so they cannot clip', () => {
    expect(headroomDb(presetValues('bass'))).toBeCloseTo(-3.5);
    expect(headroomDb({ ...FLAT, eq: EQ_FREQS.map(() => -6) })).toBeCloseTo(0); // cuts need none
  });

  it('room size spans a small room to a cathedral', () => {
    expect(reverbSeconds(0)).toBeCloseTo(0.6);
    expect(reverbSeconds(1)).toBeCloseTo(6);
  });

  it('formats frequencies plainly', () => {
    expect(fmtHz(80)).toBe('80 Hz');
    expect(fmtHz(1500)).toBe('1.5 kHz');
    expect(fmtHz(12000)).toBe('12 kHz');
  });
});
