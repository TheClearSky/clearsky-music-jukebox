/**
 * How a stamp moves over the stage. Three ways, one constant (the pick page of 2027-01-02 shows them all):
 *   lanterns  they rise like paper lanterns and go out at the top
 *   edge      they are pressed onto the edge of the stage, stay a moment and fade
 *   record    they come up around the record and go with it for a part of a turn
 * Only `transform` and `opacity` move, so the browser draws them without the page's own work.
 */
export type Move = 'lanterns' | 'edge' | 'record';
export const MOVE: Move = 'lanterns';

export type Box = { /** What there is to move in. */ w: number; h: number; /** The stamp with its name. */ sw: number; sh: number; /** Lyrics are in the middle. */ sides: boolean; /** The small place above the player. */ small: boolean };
export type Path = { x: number; y: number; frames: Keyframe[]; ms: number };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(Math.max(lo, hi), v));
const at = (x: number, y: number, turn = 0, scale = 1) => `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${turn.toFixed(1)}deg) scale(${scale})`;

/** `r`: a number 0..1 each time it is asked. `n`: the how manieth stamp this is (two in a row never take the same side). */
export function pathOf(move: Move, b: Box, n: number, r: () => number): Path {
  const left = n % 2 === 0, maxX = Math.max(0, b.w - b.sw), maxY = Math.max(0, b.h - b.sh);
  if (move === 'edge') {
    // (three places on each side, and a little disorder)
    const row = Math.floor(n / 2) % 3, turn = (r() - 0.5) * 22;
    const x = b.small ? (maxX * (n % 3)) / 2 : left ? 6 + r() * 14 : maxX - 6 - r() * 14;
    const y = b.small ? maxY - r() * 20 : maxY * (0.1 + row * 0.34 + r() * 0.1);
    return { x: clamp(x, 0, maxX), y: clamp(y, 0, maxY), ms: 3600, frames: [
      { transform: at(0, 0, turn + 9, 1.6), opacity: 0, easing: 'cubic-bezier(.5, 0, .9, .4)' },
      { transform: at(0, 0, turn, 0.94), opacity: 1, offset: 0.05 },
      { transform: at(0, 0, turn), opacity: 1, offset: 0.09 },
      { transform: at(0, 0, turn), opacity: 1, offset: 0.8 },
      { transform: at(0, 6, turn), opacity: 0 },
    ] };
  }
  if (move === 'record' && !b.small) {
    const rx = Math.min(maxX / 2, b.sides ? maxX / 2 : b.h * 0.62 + 30), ry = Math.min(maxY / 2, b.h * 0.42), from = n * 2.4 + r() * 0.5, cx = maxX / 2, cy = maxY * 0.48;
    const p = (a: number, grow = 1) => [cx + Math.cos(a) * rx * grow, cy + Math.sin(a) * ry * grow] as const;
    const [x, y] = p(from, 0.7), steps = 12;
    return { x, y, ms: 4200, frames: Array.from({ length: steps + 1 }, (_, i) => {
      const t = i / steps, [px, py] = p(from + t * 1.5, 0.7 + 0.3 * Math.min(1, t * 5));
      return { transform: at(px - x, py - y, 0, i ? 1 : 0.5), opacity: i === 0 || i === steps ? 0 : 1, easing: 'linear' };
    }) };
  }
  // Lanterns: they begin just above the keys, at the sides of the record, sway a little and go out near the top.
  const lane = b.sides ? r() * 0.06 : 0.02 + (Math.floor(n / 2) % 3) * 0.1 + r() * 0.05; // (three lanes on each side: one after the other does not cover it)
  // (the small place: as many lanes as fit, each third one next, so that neighbours do not touch)
  const lanes = Math.max(1, Math.floor(b.w / b.sw));
  const x = clamp(b.small ? (maxX * ((n * (lanes % 3 ? 3 : 2)) % lanes)) / Math.max(1, lanes - 1) : left ? maxX * lane : maxX * (1 - lane), 0, maxX);
  const way = b.small ? maxY : maxY * (0.72 + r() * 0.26), sway = Math.min(b.small ? 4 : 16, b.w * 0.03) * (left ? 1 : -1) * (0.6 + r() * 0.6), steps = 10;
  // (the sway may not carry it over the edge)
  const dx = (t: number) => clamp(x + Math.sin(t * Math.PI * 2.5) * sway, 0, maxX) - x;
  return { x, y: maxY, ms: b.small ? 3200 : 5200, frames: Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps, up = way * (1 - (1 - t) ** 1.45);
    return { transform: at(dx(t), -up, Math.sin(t * Math.PI * 2.5 + 0.6) * 4, i ? 1 : 0.5), opacity: i === 0 || i === steps ? 0 : 1, easing: 'linear' };
  }) };
}

/** The large one for many people: pressed once, held, gone. The same in every way of moving. */
export const bigPath = (b: Box): Path => ({ x: Math.max(0, (b.w - b.sw) / 2), y: Math.max(0, (b.h - b.sh) * (b.small ? 1 : 0.24)), ms: 2800, frames: [
  { transform: at(0, 0, -7, 1.35), opacity: 0, easing: 'cubic-bezier(.5, 0, .9, .4)' },
  { transform: at(0, 0, -3, 0.96), opacity: 1, offset: 0.08 },
  { transform: at(0, 0, -3), opacity: 1, offset: 0.12 },
  { transform: at(0, 0, -3), opacity: 1, offset: 0.84 },
  { transform: at(0, -14, -3), opacity: 0 },
] });
