import { describe, expect, it } from 'vitest';
import { silentFeatures, type Features } from '@/stage/audioBands';
import { stageLook } from '@/stage/scenes/shared';
import { PROFILES } from '@/stage/variants';

/**
 * R3u2: B's particles answer the layer hits. A kick lifts, then settles within the variant's `settle`; a snare fires
 * one star step; nothing moves under reduced motion; R3t B itself has no response (its R3t mapping is unchanged).
 */
const defaults = { accent: 0x6fe3ff, accent2: 0xf4e2a6, deep: 0x1a1450 };
function run(v: 'i' | 'j' | 'k', reduced = false) {
  const look = stageLook(v, reduced, defaults);
  const f: Features = silentFeatures();
  const kick: number[] = [];
  let steps = 0;
  for (let k = 0; k < 120; k++) {
    f.drive.hit = { low: k === 10 ? 1 : 0, mid: k === 10 ? 0.8 : 0, high: 0 };
    look.update(1 / 60, f);
    kick.push(look.rx.kick);
    if (look.rx.stepNow > 0) steps++;
  }
  look.dispose();
  return { kick, steps };
}

describe('R3u2 layer response', () => {
  it('a kick lifts within ~0.1 s and settles in about the variant settle time; a snare steps once', () => {
    for (const v of ['i', 'j', 'k'] as const) {
      const { kick, steps } = run(v);
      const settle = PROFILES[v].react!.settle;
      expect(Math.max(...kick.slice(10, 17))).toBeGreaterThan(0.5); // up within ~0.1 s
      expect(kick[10 + Math.round(settle * 60 * 1.3)]).toBeLessThan(0.1); // settled
      expect(steps).toBe(1);
    }
  });
  it('stays still under reduced motion, and R3t B has no response', () => {
    const { kick, steps } = run('j', true);
    expect(Math.max(...kick)).toBe(0);
    expect(steps).toBe(0);
    expect(stageLook('b', false, defaults).react).toBeNull();
  });
});
