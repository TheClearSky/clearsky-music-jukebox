import type { FrameFeatures } from './features';
import type { Drop, Section, SectionLabel } from './model';

/**
 * Song structure from bar-level features (M9; research note section 4.2-4.4).
 *
 *  bars      the downbeat grid, extended backwards/forwards with the bar length so it covers the whole song
 *  features  per bar: chroma of each quarter (48 dims, melody + harmony), MFCC mean (timbre), loudness / bass / highs
 *  SSM       bar x bar self-similarity: harmony, timbre and loudness averaged (for boundaries); a repetition matrix
 *            (harmony with a +-2 semitone key-change allowance, plus timbre) for grouping
 *  novelty   Foote's checkerboard kernel along the SSM diagonal, at 4 and 8 bars, averaged
 *  boundaries a dynamic programme over bar lines: novelty at each boundary minus a cost per section that prefers
 *            phrase lengths of 8 / 16 / 4 bars; drops and build starts are forced boundaries
 *  groups    sections compared by their best bar-aligned diagonal in the repetition matrix, average-link clustering
 *  labels    rules on groups, loudness and position (chorus = the loud repeated group, verse = the other repeated
 *            group, intro/outro at the ends, a unique middle section = bridge, before a drop = build)
 *  drops     a bar where the bass and loudness jump up into the song's loudest level after bars with the bass pulled out
 *  hook      the short window (about 8 s) that repeats most, weighted by loudness and by being in a chorus
 */

export type Bars = { start: Float64Array; n: number; barSec: number };
export type BarFeatures = {
  chroma: Float64Array; // n * 48
  timbre: Float64Array; // n * 12
  energy: Float64Array; // dB
  bass: Float64Array; // dB
  high: Float64Array; // dB
};

export function makeBars(downbeatTimes: number[], beatPeriod: number, durationSec: number): Bars {
  const barSec = downbeatTimes.length >= 2 ? (downbeatTimes[downbeatTimes.length - 1] - downbeatTimes[0]) / (downbeatTimes.length - 1) : Math.max(1, beatPeriod * 4);
  const starts: number[] = [];
  const first = downbeatTimes[0] ?? 0;
  // Whole bars before the first downbeat (an intro the tracker missed); a stub shorter than 3/4 bar joins bar 0.
  for (let t = first - barSec; t > -0.25 * barSec; t -= barSec) starts.unshift(Math.max(0, t));
  for (const t of downbeatTimes) if (!starts.length || t > starts[starts.length - 1] + 0.25 * barSec) starts.push(t);
  if (!starts.length) starts.push(0);
  for (let t = starts[starts.length - 1] + barSec; t < durationSec - 0.5 * barSec; t += barSec) starts.push(t);
  return { start: Float64Array.from(starts), n: starts.length, barSec };
}

const barEnd = (bars: Bars, j: number, dur: number) => (j + 1 < bars.n ? bars.start[j + 1] : dur);

export function barFeatures(f: FrameFeatures, bars: Bars): BarFeatures {
  const n = bars.n;
  const out: BarFeatures = { chroma: new Float64Array(n * 48), timbre: new Float64Array(n * 12), energy: new Float64Array(n), bass: new Float64Array(n), high: new Float64Array(n) };
  const fr = (t: number) => Math.max(0, Math.min(f.n, Math.round((t - f.t0) * f.fps)));
  const pw = (db: number) => 10 ** (db / 10);
  for (let j = 0; j < n; j++) {
    const t0 = bars.start[j], t1 = barEnd(bars, j, f.durationSec);
    const a = fr(t0), b = Math.max(a + 1, fr(t1));
    let e = 0, bs = 0, h = 0, m = 0;
    for (let k = a; k < b && k < f.n; k++) {
      e += pw(f.energy[k]);
      bs += pw(f.bass[k]);
      h += pw(f.high[k]);
      for (let c = 0; c < 12; c++) out.timbre[j * 12 + c] += f.mfcc[k * 12 + c];
      const q = Math.min(3, Math.floor((4 * (k - a)) / (b - a)));
      for (let c = 0; c < 12; c++) out.chroma[j * 48 + q * 12 + c] += f.chroma[k * 12 + c];
      m++;
    }
    m = Math.max(1, m);
    out.energy[j] = 10 * Math.log10(e / m + 1e-12);
    out.bass[j] = 10 * Math.log10(bs / m + 1e-12);
    out.high[j] = 10 * Math.log10(h / m + 1e-12);
    for (let c = 0; c < 12; c++) out.timbre[j * 12 + c] /= m;
    // Each quarter's chroma normalised to sum 1, then centred on the uniform 1/12 (rotation-safe centring).
    for (let q = 0; q < 4; q++) {
      let s = 0;
      for (let c = 0; c < 12; c++) s += out.chroma[j * 48 + q * 12 + c];
      for (let c = 0; c < 12; c++) out.chroma[j * 48 + q * 12 + c] = s > 0 ? out.chroma[j * 48 + q * 12 + c] / s - 1 / 12 : 0;
    }
  }
  return out;
}

export const quantile = (xs: ArrayLike<number>, q: number) => {
  const s = Array.from(xs).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))] : 0;
};

function cosine(a: Float64Array, ao: number, b: Float64Array, bo: number, len: number, rot = 0, block = 12): number {
  let ab = 0, aa = 0, bb = 0;
  for (let k = 0; k < len; k++) {
    const x = a[ao + k];
    const kb = rot ? Math.floor(k / block) * block + ((k % block) + rot + block) % block : k;
    const y = b[bo + kb];
    (ab += x * y), (aa += x * x), (bb += y * y);
  }
  return aa > 1e-12 && bb > 1e-12 ? ab / Math.sqrt(aa * bb) : 0;
}

export type Ssm = { n: number; s: Float64Array; r: Float64Array };

/** Self-similarity (`s`, 0..1, for boundaries) and repetition (`r`, -1..1, for grouping) matrices over bars. */
export function selfSimilarity(bf: BarFeatures, n: number): Ssm {
  // Timbre and loudness z-scored per dimension.
  const tz = Float64Array.from(bf.timbre);
  for (let c = 0; c < 12; c++) {
    let m = 0, v = 0;
    for (let j = 0; j < n; j++) m += tz[j * 12 + c];
    m /= n;
    for (let j = 0; j < n; j++) v += (tz[j * 12 + c] - m) ** 2;
    const sd = Math.sqrt(v / n) || 1;
    for (let j = 0; j < n; j++) tz[j * 12 + c] = (tz[j * 12 + c] - m) / sd;
  }
  const loud = [bf.energy, bf.bass, bf.high].map((x) => {
    const m = x.reduce((a, b) => a + b, 0) / n;
    const sd = Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / n) || 1;
    return x.map((v) => (v - m) / Math.max(sd, 3)); // 3 dB floor: a flat song does not blow tiny wobbles up
  });
  // Distances per feature; similarity = exp(-(d / median d)^2) (a median bandwidth, as in McFee & Ellis 2014), so
  // each feature contrasts as sharply in a quiet folk song as in a loud club track.
  const dc = new Float64Array(n * n), dt = new Float64Array(n * n), dl = new Float64Array(n * n), r = new Float64Array(n * n);
  const dist = (x: Float64Array, i: number, j: number, len: number) => {
    let d = 0;
    for (let k = 0; k < len; k++) d += (x[i * len + k] - x[j * len + k]) ** 2;
    return Math.sqrt(d);
  };
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let cr = cosine(bf.chroma, i * 48, bf.chroma, j * 48, 48);
      for (const rot of [-2, -1, 1, 2]) cr = Math.max(cr, cosine(bf.chroma, i * 48, bf.chroma, j * 48, 48, rot));
      const ct = cosine(tz, i * 12, tz, j * 12, 12);
      let d2 = 0;
      for (const x of loud) d2 += (x[i] - x[j]) ** 2;
      dc[i * n + j] = dc[j * n + i] = dist(bf.chroma, i, j, 48);
      dt[i * n + j] = dt[j * n + i] = dist(tz, i, j, 12);
      dl[i * n + j] = dl[j * n + i] = Math.sqrt(d2);
      r[i * n + j] = r[j * n + i] = 0.6 * cr + 0.4 * ct;
    }
    r[i * n + i] = 1;
  }
  // Self-tuning bandwidth (Zelnik-Manor & Perona 2004, as McFee & Ellis 2014 use it): sigma_i = distance from bar i to
  // its k-th nearest bar, sim = exp(-d^2 / (sigma_i sigma_j)). A quiet verse next to a loud chorus contrasts even when
  // the song also has a silent intro and a huge drop that would swamp one global bandwidth.
  const K = Math.max(3, Math.min(12, Math.round(n / 10)));
  const sigmas = (d: Float64Array, floor: number) => {
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const row: number[] = [];
      for (let j = 0; j < n; j++) if (j !== i) row.push(d[i * n + j]);
      row.sort((x, y) => x - y);
      out[i] = Math.max(floor, row[Math.min(row.length - 1, K - 1)] ?? 1);
    }
    return out;
  };
  const [sc, st, sl] = [sigmas(dc, 1e-4), sigmas(dt, 1e-3), sigmas(dl, 0.35)];
  const s = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const k = i * n + j;
      s[k] = i === j ? 1 : (Math.exp(-(dc[k] ** 2) / (sc[i] * sc[j])) + Math.exp(-(dt[k] ** 2) / (st[i] * st[j])) + Math.exp(-(dl[k] ** 2) / (sl[i] * sl[j]))) / 3;
    }
  }
  return { n, s, r };
}

/**
 * Foote novelty at each bar line (index j = boundary before bar j): Gaussian-tapered checkerboard of half-width w,
 * computed as (mean similarity inside the block before + inside the block after) / 2 - mean similarity across, the
 * diagonal left out. Near the song's ends the kernel is cut short; the result is scaled by how much of it is there,
 * so a song's first and last bars do not light up just because the kernel runs out.
 */
export function footeNovelty(ssm: Ssm, w: number): Float64Array {
  const { n, s } = ssm, out = new Float64Array(n + 1), sig = w / 2;
  const g = (a: number) => Math.exp(-(((a < 0 ? -a - 0.5 : a + 0.5) / sig) ** 2) / 2);
  for (let j = 1; j < n; j++) {
    const lo = Math.max(0, j - w), hi = Math.min(n, j + w);
    let wb = 0, sb = 0, wa = 0, sa = 0, wx = 0, sx = 0;
    for (let i1 = lo; i1 < hi; i1++) {
      for (let i2 = lo; i2 < hi; i2++) {
        if (i1 === i2) continue;
        const wt = g(i1 - j) * g(i2 - j), v = s[i1 * n + i2];
        if (i1 < j && i2 < j) (sb += wt * v), (wb += wt);
        else if (i1 >= j && i2 >= j) (sa += wt * v), (wa += wt);
        else (sx += wt * v), (wx += wt);
      }
    }
    const inside = wb && wa ? (sb / wb + sa / wa) / 2 : wb ? sb / wb : wa ? sa / wa : 0;
    const across = wx ? sx / wx : 0;
    const avail = Math.min(j - lo, hi - j) / w;
    out[j] = Math.max(0, inside - across) * Math.min(1, avail * 1.5);
  }
  return out;
}

export function noveltyCurve(ssm: Ssm): Float64Array {
  const a = footeNovelty(ssm, 4), b = footeNovelty(ssm, 8);
  const top = (x: Float64Array) => Math.max(1e-9, quantile(x.slice(2, Math.max(3, x.length - 2)), 0.97));
  const ta = top(a), tb = top(b);
  return a.map((v, i) => Math.min(1.2, 0.6 * (v / ta) + 0.4 * (b[i] / tb)));
}

const phraseCost = (len: number) => (len % 8 === 0 ? 0 : len % 4 === 0 ? 0.12 : len % 2 === 0 ? 0.45 : 0.8);

/** Boundaries (bar indices, including 0 and n) maximising novelty minus section costs; `forced` bars are always cut. */
export function segmentBars(nov: Float64Array, n: number, forced: Set<number>, opts = { lambda: 0.45, gamma: 0.35 }): number[] {
  const best = new Float64Array(n + 1).fill(-Infinity), back = new Int32Array(n + 1).fill(-1);
  best[0] = 0;
  for (let b = 1; b <= n; b++) {
    const node = b === n ? 0 : (forced.has(b) ? 50 : 0) + nov[b];
    for (let a = Math.max(0, b - 64); a <= b - 1; a++) {
      if (best[a] === -Infinity) continue;
      const len = b - a;
      const short = len < 2 ? ((forced.has(a) || a === 0) && (forced.has(b) || b === n) ? 1 : 30) : len < 4 ? 0.5 : 0;
      const v = best[a] + node - opts.lambda - opts.gamma * phraseCost(len) - short - (len > 32 ? 0.03 * (len - 32) : 0);
      if (v > best[b]) (best[b] = v), (back[b] = a);
    }
  }
  const cuts: number[] = [];
  for (let b = n; b >= 0; b = back[b]) {
    cuts.push(b);
    if (b === 0) break;
  }
  return cuts.reverse();
}

/** Similarity of two bar ranges: the best bar-aligned diagonal mean of the repetition matrix. */
export function rangeSimilarity(ssm: Ssm, a0: number, a1: number, b0: number, b1: number): number {
  const { n, r } = ssm;
  let [s0, s1, l0, l1] = a1 - a0 <= b1 - b0 ? [a0, a1, b0, b1] : [b0, b1, a0, a1];
  const L = s1 - s0, M = l1 - l0;
  if (L <= 0 || M <= 0) return -1;
  let best = -1;
  for (let o = 0; o <= M - L; o++) {
    let acc = 0;
    for (let k = 0; k < L; k++) acc += r[(s0 + k) * n + (l0 + o + k)];
    best = Math.max(best, acc / L);
  }
  // A much shorter section only half-counts as "the same" as a long one.
  return best * (0.6 + 0.4 * (L / M));
}

/** Average-link clustering of sections; returns a group id per section. */
export function groupSections(sim: number[][], threshold: number): number[] {
  const n = sim.length;
  let clusters = Array.from({ length: n }, (_, i) => [i]);
  for (;;) {
    let bi = -1, bj = -1, bs = -Infinity;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        let s = 0;
        for (const a of clusters[i]) for (const b of clusters[j]) s += sim[a][b];
        s /= clusters[i].length * clusters[j].length;
        if (s > bs) (bs = s), (bi = i), (bj = j);
      }
    }
    if (bi < 0 || bs < threshold) break;
    clusters[bi] = [...clusters[bi], ...clusters[bj]];
    clusters = clusters.filter((_, k) => k !== bj);
  }
  const id = new Array<number>(n);
  clusters.sort((x, y) => Math.min(...x) - Math.min(...y)).forEach((c, k) => c.forEach((i) => (id[i] = k)));
  return id;
}

export type DropCandidate = { bar: number; conf: number; buildBar: number | null };

/** Drops: bars where the bass and loudness jump into the song's loudest level after bars with the bass pulled out. */
export function detectDrops(bf: BarFeatures, n: number): DropCandidate[] {
  const loudBars = Array.from(bf.energy).filter((e) => e > quantile(bf.energy, 0.9) - 30);
  const p90E = quantile(loudBars, 0.9), p90B = quantile(Array.from(bf.bass).filter((_, j) => bf.energy[j] > p90E - 30), 0.9);
  const mean = (x: Float64Array, a: number, b: number) => {
    let s = 0, m = 0;
    for (let j = Math.max(0, a); j < Math.min(n, b); j++) (s += x[j]), m++;
    return m ? s / m : NaN;
  };
  const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
  let firstMusic = 0;
  while (firstMusic < n - 1 && bf.energy[firstMusic] < p90E - 25) firstMusic++;
  const cands: DropCandidate[] = [];
  for (let j = 2; j < n - 2; j++) {
    const before = mean(bf.bass, j - 2, j), after = mean(bf.bass, j, j + 2), afterLong = mean(bf.bass, j, j + 4);
    const jumpB = after - before, jumpE = mean(bf.energy, j, j + 2) - mean(bf.energy, j - 2, j);
    let minB = Infinity;
    for (let k = Math.max(0, j - 4); k < j; k++) minB = Math.min(minB, bf.bass[k]);
    const dip = p90B - minB, afterTop = mean(bf.energy, j, j + 4) - p90E;
    if (jumpB < 4 || afterTop < -4 || afterLong < p90B - 5 || dip < 6) continue;
    let k = j - 1;
    while (k > 0 && j - k < 16 && bf.bass[k - 1] < p90B - 6) k--;
    const buildLen = bf.bass[j - 1] < p90B - 6 ? j - k : 0;
    // A real drop comes after a build of several bars with the bass pulled out; a one- or two-bar stop in a pop song
    // is a fill, and a quiet intro that the band enters after is an entrance, not a drop.
    const buildF = 0.25 + 0.75 * clamp((buildLen - 2) / 4);
    const introF = k <= firstMusic + 1 ? 0.6 : 1;
    const conf = (0.45 * clamp(jumpB / 12) + 0.3 * clamp((dip - 6) / 12) + 0.15 * clamp(jumpE / 8) + 0.1 * (1 + clamp(afterTop / 4, -1, 0))) * buildF * introF;
    cands.push({ bar: j, conf, buildBar: buildLen ? k : null });
  }
  // Keep local maxima at least 8 bars apart, strongest first.
  cands.sort((a, b) => b.conf - a.conf);
  const kept: DropCandidate[] = [];
  for (const c of cands) if (c.conf >= 0.3 && kept.every((k) => Math.abs(k.bar - c.bar) >= 8)) kept.push(c);
  return kept.slice(0, 4).sort((a, b) => a.bar - b.bar);
}

export const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** Drops at or above this confidence get the drop / build labels and forced boundaries. */
export const DROP_LABEL_CONF = 0.5;

/** Which stretches sound alike (the same number), and how loud each is against the song's loud level, dB. */
export function describeSegments(ssm: Ssm, bf: BarFeatures, segs: readonly { a: number; b: number }[]): { group: number[]; loud: number[] } {
  const top = quantile(bf.energy, 0.9);
  return {
    group: groupSections(segs.map((x) => segs.map((y) => (x === y ? 1 : rangeSimilarity(ssm, x.a, x.b, y.a, y.b)))), 0.42),
    loud: segs.map(({ a, b }) => {
      let s = 0;
      for (let j = a; j < b; j++) s += 10 ** (bf.energy[j] / 10);
      return 10 * Math.log10(s / (b - a) + 1e-12) - top;
    }),
  };
}

export type StructureResult = {
  /** What was measured per bar (not saved; the catchy-part scorer reads it). */
  bars: BarFeatures;
  sections: Section[];
  drops: Drop[];
  hook: { start: number; end: number; conf: number } | null;
  chorusEntry: number | null;
  /** How alike the bars are (not saved). */
  ssm: Ssm;
  /** Debug: bar starts and the novelty curve (not saved). */
  debug: { barStart: number[]; novelty: number[]; cuts: number[]; groups: number[] };
};

export function analyseStructure(f: FrameFeatures, bars: Bars): StructureResult {
  const n = bars.n, dur = f.durationSec;
  const bf = barFeatures(f, bars);
  const ssm = selfSimilarity(bf, n);
  const nov = noveltyCurve(ssm);
  const dropC = n >= 8 ? detectDrops(bf, n) : [];
  // Strong drops (and their build starts) are forced boundaries; weaker candidates only add novelty.
  const forced = new Set<number>();
  const nov2 = Float64Array.from(nov);
  for (const d of dropC) {
    if (d.conf >= DROP_LABEL_CONF) {
      forced.add(d.bar);
      if (d.buildBar !== null && d.bar - d.buildBar >= 2) forced.add(d.buildBar);
    } else nov2[d.bar] += 0.3;
  }
  const cuts = n >= 4 ? segmentBars(nov2, n, forced) : [0, n];
  const segs = cuts.slice(0, -1).map((a, i) => ({ a, b: cuts[i + 1] }));
  const m = segs.length;
  const { group, loud } = describeSegments(ssm, bf, segs);
  const hookBars = findHookBars(ssm, bf, bars);
  const hookSeg = hookBars ? segs.findIndex((x) => hookBars.bar >= x.a && hookBars.bar < x.b) : -1;
  const count = new Map<number, number>();
  for (const g of group) count.set(g, (count.get(g) ?? 0) + 1);
  const label: (SectionLabel | null)[] = new Array(m).fill(null);
  // Drops (confident ones only) and their builds.
  const dropBars = new Set(dropC.filter((d) => d.conf >= DROP_LABEL_CONF).map((d) => d.bar));
  for (let i = 0; i < m; i++) if (dropBars.has(segs[i].a)) label[i] = 'drop';
  for (let i = 1; i < m; i++) {
    if (label[i] === 'drop' && label[i - 1] === null && segs[i - 1].b - segs[i - 1].a <= 16) label[i - 1] = 'build';
  }
  // A section repeating a drop's music (same group, as loud) that also starts with a (weaker) drop is a drop too; the
  // rest of that group is left to the chorus / verse rules (a pop chorus that once comes back after a break).
  const candBars = new Set(dropC.map((d) => d.bar));
  for (let i = 0; i < m; i++) {
    if (label[i] !== null || !candBars.has(segs[i].a)) continue;
    const twin = segs.findIndex((_, k) => label[k] === 'drop' && group[k] === group[i]);
    if (twin >= 0 && loud[i] > loud[twin] - 2) label[i] = 'drop';
  }
  // Chorus: the repeated group that is loud and holds the hook (drops excluded).
  const groupStats = [...count.keys()].map((g) => {
    const idx = segs.map((_, i) => i).filter((i) => group[i] === g && label[i] === null);
    const l = idx.length ? idx.reduce((s, i) => s + loud[i], 0) / idx.length : -99;
    return { g, idx, l, reps: idx.length, hook: hookSeg >= 0 && group[hookSeg] === g && label[hookSeg] === null };
  });
  const repeated = groupStats.filter((x) => x.reps >= 2);
  const chorusScore = (x: (typeof groupStats)[number]) => x.l + (x.hook ? 3 : 0) + 0.5 * Math.min(4, x.reps);
  const chorus = [...repeated].sort((a, b) => chorusScore(b) - chorusScore(a))[0] ?? null;
  const chorusG = chorus ? chorus.g : null;
  if (chorus) for (const i of chorus.idx) label[i] = 'chorus';
  const chorusLoud = chorus ? chorus.l : -99;
  // Other repeated groups: verses (a group clearly louder than the chosen chorus is a chorus too).
  for (const x of repeated) {
    if (x.g === chorusG) continue;
    for (const i of x.idx) if (label[i] === null) label[i] = x.l > chorusLoud + 1.5 ? 'chorus' : 'verse';
  }
  // No repeated group at all: the loudest long section is the chorus.
  if (chorusG === null && !label.includes('drop')) {
    const cand = segs.map((s, i) => ({ i, l: loud[i], len: s.b - s.a })).filter((x) => x.len >= 4 && x.i > 0 && x.i < m - 1).sort((a, b) => b.l - a.l)[0];
    if (cand && cand.l > -4) label[cand.i] = 'chorus';
  }
  // Intro: unlabelled or quiet sections before the first main section.
  const firstMain = label.findIndex((l) => l === 'verse' || l === 'chorus' || l === 'drop' || l === 'build');
  for (let i = 0; i < (firstMain < 0 ? Math.min(1, m) : firstMain); i++) if (label[i] === null || (i === 0 && loud[i] < -6 && m > 2)) label[i] = 'intro';
  if (m > 2 && label[0] === 'verse' && loud[0] < (loud[1] ?? 0) - 4 && segs[0].b - segs[0].a <= 8) label[0] = 'intro';
  // Outro: the last section when unique or much quieter.
  const last = m - 1;
  if (m > 2 && (label[last] === null || (count.get(group[last]) === 1 && label[last] !== 'drop') || loud[last] < -10)) label[last] = 'outro';
  // The rest: unique middle sections are bridges (after the first chorus/drop), else verses.
  const firstHigh = label.findIndex((l) => l === 'chorus' || l === 'drop');
  for (let i = 0; i < m; i++) if (label[i] === null) label[i] = firstHigh >= 0 && i > firstHigh ? 'bridge' : 'verse';

  const tOf = (bar: number) => (bar <= 0 ? 0 : bar >= n ? dur : bars.start[bar]);
  const sections: Section[] = segs.map((s, i) => ({ start: tOf(s.a), end: tOf(s.b), label: label[i]!, group: LETTERS[group[i] % 26], loud: Math.round(loud[i] * 10) / 10 }));
  const drops: Drop[] = dropC.map((d) => ({ time: tOf(d.bar), conf: Math.round(d.conf * 100) / 100, buildStart: d.buildBar !== null ? tOf(d.buildBar) : null }));
  const firstChorus = sections.find((s) => s.label === 'chorus' && s.loud >= chorusLoud - 1.5) ?? sections.find((s) => s.label === 'chorus');
  return {
    bars: bf,
    ssm,
    sections,
    drops,
    hook: hookBars ? { start: tOf(hookBars.bar), end: tOf(hookBars.bar + hookBars.len), conf: hookBars.conf } : null,
    chorusEntry: firstChorus ? firstChorus.start : null,
    debug: { barStart: Array.from(bars.start), novelty: Array.from(nov), cuts, groups: group },
  };
}

/** The ~8 s window (in bars) that repeats most in the repetition matrix, weighted by loudness. */
export function findHookBars(ssm: Ssm, bf: BarFeatures, bars: Bars): { bar: number; len: number; conf: number } | null {
  const n = bars.n;
  let H = Math.round(8 / Math.max(0.5, bars.barSec));
  H = Math.max(2, Math.min(8, H + (H % 2)));
  if (n < 3 * H) return null;
  const p90E = quantile(bf.energy, 0.9);
  let best = -1, arg = -1, total = 0;
  for (let i = 0; i + H <= n; i++) {
    let rep = 0;
    for (let j = 0; j + H <= n; j++) {
      if (Math.abs(i - j) < H) continue;
      let acc = 0;
      for (let k = 0; k < H; k++) acc += ssm.r[(i + k) * n + (j + k)];
      rep += Math.max(0, acc / H - 0.5);
    }
    let e = 0;
    for (let k = 0; k < H; k++) e += bf.energy[i + k];
    const score = rep * Math.max(0.2, 1 + (e / H - p90E) / 12);
    total += score;
    if (score > best) (best = score), (arg = i);
  }
  if (arg < 0 || best <= 0) return null;
  const mean = total / (n - H + 1);
  return { bar: arg, len: H, conf: Math.round(Math.max(0, Math.min(1, (best - mean) / (best + 1e-9))) * 100) / 100 };
}
