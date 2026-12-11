import { describe, expect, it } from 'vitest';
import { DEFAULT_PALETTE, PAPER, contrast, extractPalette, fromOklch, toOklch, type RGB } from '@/theme/palette';

/** A fake 48x48 cover: `parts` = [colour, share] filled in order. */
function cover(parts: [RGB, number][]): Uint8ClampedArray {
  const n = 48 * 48;
  const px = new Uint8ClampedArray(n * 4);
  let i = 0;
  for (const [c, share] of parts) {
    const end = Math.min(n, i + Math.round(share * n));
    for (; i < end; i++) px.set([c[0], c[1], c[2], 255], i * 4);
  }
  return px;
}

const CASES: [string, [RGB, number][]][] = [
  ['red', [[[200, 20, 30], 1]]],
  ['navy + orange', [[[10, 20, 80], 0.7], [[240, 130, 20], 0.3]]],
  ['pastel pink', [[[250, 200, 220], 1]]],
  ['neon green', [[[40, 255, 60], 1]]],
  ['yellow', [[[250, 230, 40], 1]]],
  ['deep blue', [[[0, 0, 255], 1]]],
  ['mostly black, a little magenta', [[[4, 4, 6], 0.9], [[220, 30, 200], 0.1]]],
  ['muted photo (skin + blue-grey)', [[[190, 160, 140], 0.4], [[110, 125, 140], 0.6]]],
];

describe('cover palette', () => {
  it('round-trips OKLCH', () => {
    for (const c of [[200, 20, 30], [10, 200, 90], [128, 128, 128]] as RGB[]) {
      const back = fromOklch(toOklch(c));
      back.forEach((v, i) => expect(Math.abs(v - c[i])).toBeLessThanOrEqual(1));
    }
  });

  it.each(CASES)('%s: readable (paper on deep >= 7, accent on deep >= 4.5)', (_n, parts) => {
    const p = extractPalette(cover(parts));
    expect(p.mono).toBe(false);
    expect(contrast(PAPER, p.deep)).toBeGreaterThanOrEqual(7);
    expect(contrast(p.accent, p.deep)).toBeGreaterThanOrEqual(4.5);
    // deep stays dark, the accents stay light enough to glow
    expect(toOklch(p.deep).L).toBeLessThanOrEqual(0.23);
    expect(toOklch(p.accent).L).toBeGreaterThanOrEqual(0.72);
    expect(toOklch(p.accent2).L).toBeGreaterThanOrEqual(0.62);
  });

  it('keeps the cover hue', () => {
    const red = extractPalette(cover([[[200, 20, 30], 1]]));
    const blue = extractPalette(cover([[[0, 0, 255], 1]]));
    expect(Math.abs(toOklch(red.accent).h - toOklch([200, 20, 30]).h)).toBeLessThan(12);
    expect(Math.abs(toOklch(blue.accent).h - toOklch([0, 0, 255]).h)).toBeLessThan(12);
  });

  it('finds a second hue when the cover has one', () => {
    const p = extractPalette(cover([[[10, 20, 80], 0.7], [[240, 130, 20], 0.3]]));
    const d = Math.abs(toOklch(p.accent).h - toOklch(p.accent2).h);
    expect(Math.min(d, 360 - d)).toBeGreaterThan(35);
  });

  it.each([
    ['grey', [[[128, 128, 128], 1]]],
    ['near-grey jpeg noise', [[[128, 128, 128], 0.5], [[131, 128, 126], 0.5]]],
    ['black and white', [[[0, 0, 0], 0.5], [[255, 255, 255], 0.5]]],
    ['empty', []],
  ] as [string, [RGB, number][]][])('%s cover falls back to the ClearSky palette', (_n, parts) => {
    expect(extractPalette(cover(parts))).toEqual(DEFAULT_PALETTE);
  });

  it('energy: a vivid cover is more energetic than a muted one', () => {
    const vivid = extractPalette(cover([[[230, 20, 40], 1]]));
    const muted = extractPalette(cover([[[150, 120, 110], 1]]));
    expect(vivid.energy).toBeGreaterThan(muted.energy);
  });
});
