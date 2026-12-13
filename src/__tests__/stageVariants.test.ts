import { describe, expect, it } from 'vitest';
import { DEFAULT_PALETTE, PAPER, contrast, extractPalette, toOklch, type RGB } from '@/theme/palette';
import { PROFILES, driftPeriod, driftTone, nebulaPixel, skyFor, stagePalette, stageSafe, type StageVariant } from '@/stage/variants';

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
const COVERS: [string, [RGB, number][]][] = [
  ['red', [[[200, 20, 30], 1]]],
  ['navy + orange', [[[10, 20, 80], 0.7], [[240, 130, 20], 0.3]]],
  ['pastel pink', [[[250, 200, 220], 1]]],
  ['neon green', [[[40, 255, 60], 1]]],
  ['forest + lime', [[[20, 90, 40], 0.6], [[170, 230, 50], 0.4]]],
  ['teal', [[[0, 140, 130], 1]]],
  ['cyan', [[[40, 220, 255], 1]]],
  ['yellow', [[[250, 230, 40], 1]]],
  ['deep blue', [[[0, 0, 255], 1]]],
  ['four-colour poster', [[[220, 40, 40], 0.3], [[40, 60, 220], 0.3], [[250, 200, 30], 0.2], [[160, 40, 200], 0.2]]],
];
const isGreen = (c: RGB) => {
  const l = toOklch(c);
  return l.C > 0.03 && l.h >= 100 && l.h < 195;
};
const isCyan = (c: RGB) => {
  const l = toOklch(c);
  return l.C > 0.03 && l.h >= 195 && l.h < 250;
};

describe('cover tones', () => {
  it.each(COVERS)('%s: four light tones', (_n, parts) => {
    const p = extractPalette(cover(parts));
    expect(p.tones).toHaveLength(4);
    for (const t of p.tones) {
      expect(toOklch(t).L).toBeGreaterThan(0.6);
      expect(toOklch(t).L).toBeLessThan(0.9);
    }
  });
  it('a many-coloured cover gives tones of different hues', () => {
    const p = extractPalette(cover(COVERS[9][1]));
    const hues = p.tones.map((t) => toOklch(t).h);
    let minD = 360;
    for (let i = 0; i < 4; i++)
      for (let j = i + 1; j < 4; j++) {
        const d = Math.abs(hues[i] - hues[j]) % 360;
        minD = Math.min(minD, d > 180 ? 360 - d : d);
      }
    expect(minD).toBeGreaterThan(20);
  });
  it('grey covers keep the ClearSky tones', () => {
    expect(extractPalette(cover([[[128, 128, 128], 1]])).tones).toEqual(DEFAULT_PALETTE.tones);
  });
});

describe('stage colours', () => {
  it.each(COVERS)('%s: never green, never cyan light on gold, chroma clamped', (_n, parts) => {
    const sp = stagePalette(extractPalette(cover(parts)));
    for (const c of [sp.accent, sp.accent2, sp.deep, sp.lightAccent, sp.lightAccent2, sp.vinyl, sp.enamel, ...sp.tones]) {
      expect(isGreen(c)).toBe(false);
      expect(toOklch(c).C).toBeLessThanOrEqual(0.135);
    }
    expect(isCyan(sp.lightAccent)).toBe(false);
    expect(isCyan(sp.lightAccent2)).toBe(false);
  });

  it.each(COVERS)('%s: every sky stays dark enough for paper text at >= 7:1, in every variant', (_n, parts) => {
    const sp = stagePalette(extractPalette(cover(parts)));
    for (const v of Object.keys(PROFILES) as StageVariant[]) {
      for (const drift of sp.tones) {
        const sky = skyFor(PROFILES[v].look, sp, drift);
        for (const c of [sky.top, sky.horizon, sky.bottom, sky.glow]) {
          expect(contrast(PAPER, c)).toBeGreaterThanOrEqual(7);
          expect(isGreen(c)).toBe(false);
        }
        // The lower stage (under the text) is darker still.
        expect(contrast(PAPER, sky.bottom)).toBeGreaterThanOrEqual(15);
      }
    }
  });

  it('Pressed Vinyl never reads as the plain gold record: a gold-like cover hue presses in the second hue', () => {
    const goldH = toOklch([217, 169, 60]).h;
    for (const parts of [COVERS[4][1], COVERS[7][1], [[[230, 200, 40], 0.7], [[40, 60, 200], 0.3]]] as [RGB, number][][]) {
      const sp = stagePalette(extractPalette(cover(parts)));
      const d = Math.abs(toOklch(sp.vinyl).h - goldH) % 360;
      expect(Math.min(d, 360 - d)).toBeGreaterThan(30);
      const e = Math.abs(toOklch(sp.enamel).h - goldH) % 360;
      expect(Math.min(e, 360 - e)).toBeGreaterThan(30);
    }
  });

  it('a vivid cover tints rather than repaints: chroma is capped', () => {
    expect(toOklch(stageSafe([255, 0, 0])).C).toBeLessThanOrEqual(0.131);
    expect(toOklch(stageSafe([255, 0, 255])).C).toBeLessThanOrEqual(0.131);
  });

  it('green hues are moved off green, toward amber or blue', () => {
    const lime = toOklch(stageSafe([170, 230, 50]));
    const green = toOklch(stageSafe([0, 200, 80]));
    expect(lime.h < 100 || lime.h >= 195).toBe(true);
    expect(green.h < 100 || green.h >= 195).toBe(true);
  });
});

describe('cover nebula pixels', () => {
  it('any cover pixel becomes a dark, never-green sky pixel that keeps paper text >= 7:1 with no scrim', () => {
    const out: [number, number, number] = [0, 0, 0];
    for (let r = 0; r <= 255; r += 51)
      for (let g = 0; g <= 255; g += 51)
        for (let b = 0; b <= 255; b += 51) {
          const c = nebulaPixel(r, g, b, out).slice() as unknown as RGB;
          expect(contrast(PAPER, c)).toBeGreaterThanOrEqual(7);
          expect(isGreen(c)).toBe(false);
        }
  });
  it('keeps the cover recognisable: brighter pixels stay brighter, hues are kept (red stays red)', () => {
    const out: [number, number, number] = [0, 0, 0];
    const dark = toOklch(nebulaPixel(40, 20, 30, out).slice() as unknown as RGB).L;
    const red = toOklch(nebulaPixel(230, 40, 40, out).slice() as unknown as RGB);
    expect(red.L).toBeGreaterThan(dark + 0.15);
    expect(Math.abs(red.h - toOklch([230, 40, 40]).h)).toBeLessThan(15);
  });
});

describe('swatch drift', () => {
  const tones: RGB[] = [[217, 169, 60], [120, 140, 250], [230, 120, 160], [190, 196, 249]];
  it('never jumps: the colour changes smoothly and one change takes more than a second even at the fastest pace', () => {
    const period = driftPeriod(1);
    const dt = 1 / 60;
    let phase = 0, maxStep = 0;
    let prev = driftTone(tones, 0, [0, 0, 0]).slice();
    for (let t = 0; t < 40; t += dt) {
      phase += dt / period;
      const c = driftTone(tones, phase, [0, 0, 0]);
      maxStep = Math.max(maxStep, Math.abs(c[0] - prev[0]), Math.abs(c[1] - prev[1]), Math.abs(c[2] - prev[2]));
      prev = c.slice();
    }
    expect(maxStep).toBeLessThan(2); // < 2/255 per frame
    // Measured: 10 % -> 90 % of the first cross-fade (red channel 217 -> 120) lasts longer than 1 s.
    let t10 = -1, t90 = -1;
    for (let t = 0; t < period; t += dt) {
      const x = (217 - driftTone(tones, t / period)[0]) / (217 - 120);
      if (t10 < 0 && x >= 0.1) t10 = t;
      if (t90 < 0 && x >= 0.9) t90 = t;
    }
    expect(t90 - t10).toBeGreaterThan(1);
  });
});

describe('variant profiles', () => {
  it('five different looks, and no two map the music to motion the same way', () => {
    expect(Object.keys(PROFILES)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k']);
    const ids = ['a', 'b', 'c', 'd', 'e'] as StageVariant[]; // round R3t: five looks, five motion maps
    expect(new Set(ids.map((v) => PROFILES[v].look)).size).toBe(5);
    const sigs = ids.map((v) => JSON.stringify(PROFILES[v].motion));
    expect(new Set(sigs).size).toBe(5);
  });

  it('round R3u: all three are B vinyl under the C cover nebula with B smoke, and each moves its particles its own way', () => {
    const u = ['f', 'g', 'h'] as StageVariant[];
    for (const v of u) {
      expect(PROFILES[v].look).toBe('vinyl');
      expect(PROFILES[v].sky).toBe('vinyl');
      expect(PROFILES[v].cover).toBe(true);
      expect(PROFILES[v].smoke).toBeGreaterThan(0);
    }
    expect(new Set(u.map((v) => PROFILES[v].particles)).size).toBe(3);
  });
  it('round R3u2: R3t B exactly (no new particles, no cover sky), smoke all round, only the response differs', () => {
    const u = ['i', 'j', 'k'] as StageVariant[];
    for (const v of u) {
      const p = PROFILES[v];
      expect(p.look).toBe(PROFILES.b.look);
      expect(p.sky ?? p.look).toBe(PROFILES.b.sky ?? PROFILES.b.look);
      expect(p.particles).toBeUndefined();
      expect(p.cover ?? false).toBe(false);
      expect(p.smoke ?? 0).toBe(0);
      expect(p.smokeSphere).toBe(true);
      expect(p.react).toBeDefined();
      expect(p.idea).toMatch(/Kick: the dust lifts \d+ %/);
    }
    // Calm < Balanced < Lively in every way, and Lively settles fastest.
    const [a, b, c] = u.map((v) => PROFILES[v].react!);
    for (const k of ['kickLift', 'tilt', 'step', 'ring', 'sparkle', 'swell', 'gather'] as const) {
      expect(a[k]).toBeLessThan(b[k]);
      expect(b[k]).toBeLessThan(c[k]);
    }
    expect(a.settle).toBeGreaterThan(b.settle);
    expect(b.settle).toBeGreaterThan(c.settle);
  });
});
