import { describe, expect, it } from 'vitest';
import { closestApproach, tonearmAngle, tonearmHead } from '@/stage/scenes/tonearm';

// The turntable scene's geometry: pivot (3.1, -2.0), arm length 3.45, grooves from r 2.45 (outer) to 1.05 (inner).
const P = { x: 3.1, z: -2.0 }, L = 3.45;
const r = (th: number) => {
  const h = tonearmHead(P.x, P.z, L, th);
  return Math.hypot(h.x, h.z);
};

describe('tonearm geometry', () => {
  it('finds the true closest approach to the spindle (|pivot| - L)', () => {
    expect(r(closestApproach(P.x, P.z))).toBeCloseTo(Math.hypot(P.x, P.z) - L, 2);
  });

  it('puts the head over each requested groove', () => {
    for (const R of [3.4, 2.45, 1.75, 1.05]) expect(r(tonearmAngle(P.x, P.z, L, R))).toBeCloseTo(R, 2);
  });

  it('stays on ONE branch: rest -> outer -> inner in order, and the radius shrinks steadily as the song plays', () => {
    const rest = tonearmAngle(P.x, P.z, L, 3.4), outer = tonearmAngle(P.x, P.z, L, 2.45), inner = tonearmAngle(P.x, P.z, L, 1.05);
    expect(rest).toBeGreaterThan(outer);
    expect(outer).toBeGreaterThan(inner);
    let prev = Infinity;
    for (let p = 0; p <= 1.0001; p += 0.05) {
      const now = r(outer + (inner - outer) * p);
      expect(now).toBeLessThanOrEqual(prev + 1e-9);
      prev = now;
    }
  });
});
