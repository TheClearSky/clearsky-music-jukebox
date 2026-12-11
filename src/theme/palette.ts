/**
 * Cover palette: the colours of the playing cover, made SAFE to use on the dark ClearSky UI.
 *
 * Deepak (2026-12-10): "i want the cover of the song playing to influence the color of bottom bar ... the stage should
 * have more ways the song and colors etc of the cover influence it. Text and designs should always stay readable and
 * looking good tho."
 *
 * So every colour here comes out of a clamp in OKLCH (perceptual lightness / chroma / hue), and two contrast floors
 * are enforced with the WCAG formula:
 *   - paper text (#f4f1e8) on `deep` >= 7:1   (the bar / panel background tint)
 *   - `accent` on `deep`              >= 4.5:1 (accent text such as "Now playing", the progress fill)
 * A grey or black-and-white cover (no real colour) falls back to the ClearSky defaults: gold + lilac on night.
 * Pure: no DOM. The browser half (decode a cover, sample its pixels) lives in nowPalette.ts.
 */
export type RGB = readonly [number, number, number]; // 0-255
export type Palette = {
  /** Bright accent: glows, the progress fill, accent text. L 0.72-0.86 in OKLCH. */
  accent: RGB;
  /** A second hue from the cover (or a neighbour of the accent): particles, secondary lights. */
  accent2: RGB;
  /** A dark tint of the cover's main hue: backgrounds behind paper text. */
  deep: RGB;
  /** How colourful the cover is, 0-1 (stages may use it for motion energy). */
  energy: number;
  /** Four light tones from the cover (its main hues, then neighbours of the accent), L 0.66-0.82: per-particle colours
   * and slow colour drifts on the stage. Always 4 entries. */
  tones: RGB[];
  /** True when the cover has no usable colour (the ClearSky fallback is in use). */
  mono: boolean;
};

export const PAPER: RGB = [244, 241, 232];
export const DEFAULT_PALETTE: Palette = {
  accent: [217, 169, 60],
  accent2: [179, 153, 203],
  deep: [10, 8, 38],
  energy: 0,
  tones: [[217, 169, 60], [179, 153, 203], [190, 196, 249], [244, 226, 166]], // gold, lilac, spell, gold light
  mono: true,
};

// ---- colour maths -------------------------------------------------------------------------------------------------
const toLin = (c: number) => {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};
const fromLin = (x: number) => 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);

/** WCAG relative luminance. */
export function luminance([r, g, b]: RGB): number {
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}
/** WCAG contrast ratio, 1-21. */
export function contrast(a: RGB, b: RGB): number {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

type Lch = { L: number; C: number; h: number };
export function toOklch([r, g, b]: RGB): Lch {
  const R = toLin(r), G = toLin(g), B = toLin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const h = (Math.atan2(bb, a) * 180) / Math.PI;
  return { L, C: Math.hypot(a, bb), h: h < 0 ? h + 360 : h };
}
/** OKLCH -> linear RGB (may be out of gamut). */
function lchToLin({ L, C, h }: Lch): [number, number, number] {
  const a = C * Math.cos((h * Math.PI) / 180), b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}
const inGamut = (v: number[]) => v.every((x) => x >= -1e-4 && x <= 1 + 1e-4);
/** OKLCH -> sRGB, lowering chroma (keeping lightness and hue) until it fits the sRGB gamut. */
export function fromOklch(c: Lch): RGB {
  let lo = 0, hi = c.C;
  if (!inGamut(lchToLin(c))) {
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(lchToLin({ ...c, C: mid }))) lo = mid;
      else hi = mid;
    }
  } else lo = c.C;
  const v = lchToLin({ ...c, C: lo });
  return v.map((x) => Math.round(Math.min(255, Math.max(0, fromLin(Math.min(1, Math.max(0, x))))))) as unknown as RGB;
}
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const hueDist = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

// ---- extraction ---------------------------------------------------------------------------------------------------
type Swatch = { rgb: RGB; n: number; lch: Lch };

/** Bucket RGBA pixels (4 bits per channel), skipping transparent ones; each bucket keeps its mean colour. */
export function swatches(px: ArrayLike<number>): Swatch[] {
  const n = new Map<number, [number, number, number, number]>();
  for (let i = 0; i + 3 < px.length; i += 4) {
    if (px[i + 3] < 128) continue;
    const k = ((px[i] >> 4) << 8) | ((px[i + 1] >> 4) << 4) | (px[i + 2] >> 4);
    const e = n.get(k);
    if (e) (e[0] += px[i], e[1] += px[i + 1], e[2] += px[i + 2], e[3]++);
    else n.set(k, [px[i], px[i + 1], px[i + 2], 1]);
  }
  return [...n.values()]
    .map(([r, g, b, c]) => {
      const rgb = [Math.round(r / c), Math.round(g / c), Math.round(b / c)] as const;
      return { rgb, n: c, lch: toOklch(rgb) };
    })
    .sort((a, b) => b.n - a.n);
}

// Below this a colour reads as grey. Real photo covers (skin, blue-grey skies) sit around 0.03-0.05, so the floor is low;
// derive() then lifts the accent's chroma to a visible minimum. (0.045 sent a muted photo cover to the fallback, measured.)
const MIN_CHROMA = 0.025;

/** The palette of a cover from its pixels (RGBA, any size; ~48x48 is plenty). Deterministic. */
export function extractPalette(px: ArrayLike<number>): Palette {
  const sw = swatches(px);
  const total = sw.reduce((s, x) => s + x.n, 0) || 1;
  // "Vivid" = enough colour, not near black/white, weighted by how much of the cover it covers.
  const score = (s: Swatch) => (s.lch.C < MIN_CHROMA || s.lch.L < 0.18 || s.lch.L > 0.97 ? 0 : Math.sqrt(s.n / total) * s.lch.C);
  const vivid = sw.filter((s) => score(s) > 0).sort((a, b) => score(b) - score(a));
  const colourShare = vivid.reduce((s, x) => s + x.n, 0) / total;
  if (!vivid.length || colourShare < 0.06) return DEFAULT_PALETTE;

  const a1 = vivid[0];
  const a2 = vivid.find((s) => hueDist(s.lch.h, a1.lch.h) >= 35) ?? null;
  // Weighted mean chroma of the coloured part, scaled so a strongly coloured cover is ~1.
  const meanC = vivid.reduce((s, x) => s + x.lch.C * x.n, 0) / Math.max(1, vivid.reduce((s, x) => s + x.n, 0));
  const energy = clamp((meanC - MIN_CHROMA) / 0.14, 0, 1) * clamp(colourShare * 2, 0, 1);
  // Up to four distinct hues (>= 25 deg apart), most vivid first.
  const picked: Lch[] = [];
  for (const s of vivid) if (picked.length < 4 && picked.every((q) => hueDist(q.h, s.lch.h) >= 25)) picked.push(s.lch);
  return derive(a1.lch, a2?.lch ?? null, energy, picked);
}

/** Four light tones (L 0.66-0.82, C 0.06-0.14) from the cover's hues; missing ones are neighbours of the first. */
export function deriveTones(hues: Lch[]): RGB[] {
  const base = hues[0];
  const out: RGB[] = hues.slice(0, 4).map((c, i) => fromOklch({ L: clamp(c.L, 0.66, 0.82) + (i % 2 ? -0.04 : 0.02), C: clamp(c.C, 0.06, 0.14), h: c.h }));
  const fill = [
    { dL: 0.08, dh: 18 },
    { dL: -0.06, dh: -22 },
    { dL: 0.12, dh: 38 },
  ];
  for (let k = 0; out.length < 4; k++) {
    const f = fill[k % fill.length];
    out.push(fromOklch({ L: clamp(clamp(base.L, 0.66, 0.82) + f.dL, 0.66, 0.86), C: clamp(base.C * 0.85, 0.06, 0.13), h: (base.h + f.dh + 360) % 360 }));
  }
  return out;
}

/** Turn raw cover hues into the safe palette (all the clamps and contrast floors live here). */
export function derive(a1: Lch, a2: Lch | null, energy = 0.5, hues: Lch[] = []): Palette {
  const deepL = 0.22;
  let deep = fromOklch({ L: deepL, C: Math.min(0.07, a1.C * 0.55), h: a1.h });
  for (let L = deepL; contrast(PAPER, deep) < 7 && L > 0.08; L -= 0.01) deep = fromOklch({ L, C: Math.min(0.07, a1.C * 0.55), h: a1.h });

  let accentL = clamp(a1.L, 0.74, 0.86);
  let accent = fromOklch({ L: accentL, C: clamp(a1.C, 0.08, 0.16), h: a1.h });
  while (contrast(accent, deep) < 4.5 && accentL < 0.95) accent = fromOklch({ L: (accentL += 0.02), C: clamp(a1.C, 0.08, 0.16), h: a1.h });

  const second = a2 ?? { L: a1.L, C: a1.C * 0.8, h: (a1.h + 40) % 360 };
  const accent2 = fromOklch({ L: clamp(second.L, 0.64, 0.8), C: clamp(second.C, 0.06, 0.15), h: second.h });
  return { accent, accent2, deep, energy, tones: deriveTones(hues.length ? hues : [a1, ...(a2 ? [a2] : [])]), mono: false };
}

export const rgbCss = ([r, g, b]: RGB) => `rgb(${r} ${g} ${b})`;
export const rgbHex = ([r, g, b]: RGB) => (r << 16) | (g << 8) | b;
