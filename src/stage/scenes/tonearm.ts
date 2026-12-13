/**
 * Tonearm geometry (pure, unit-tested). The arm pivots at (px, pz) on the record's plane; with rotation.y = θ its head
 * (local (-L, 0, 0)) sits at (px - L cosθ, pz + L sinθ). Every groove radius is reachable at TWO angles, one on each side
 * of the closest approach to the spindle. A real arm stays on ONE branch, so every radius is solved on the branch from the
 * closest-approach angle towards larger θ. (Mixing branches made the arm sweep across the record the wrong way, and a
 * sign error put the closest approach on the far side: both caught 2026-12-10.)
 */
export function tonearmHead(px: number, pz: number, armLen: number, theta: number): { x: number; z: number } {
  return { x: px - armLen * Math.cos(theta), z: pz + armLen * Math.sin(theta) };
}

/** The angle at which the head is closest to the spindle: (-cosθ, sinθ) points along (-px, -pz). */
export function closestApproach(px: number, pz: number): number {
  return Math.atan2(-pz, px);
}

/** θ (on the one branch) that puts the head over `radius`. */
export function tonearmAngle(px: number, pz: number, armLen: number, radius: number, steps = 1440): number {
  const c = closestApproach(px, pz);
  let best = c, bestErr = Infinity;
  for (let i = 0; i <= steps; i++) {
    const th = c + (i / steps) * Math.PI;
    const h = tonearmHead(px, pz, armLen, th);
    const err = Math.abs(Math.hypot(h.x, h.z) - radius);
    if (err < bestErr) (bestErr = err), (best = th);
  }
  return best;
}
