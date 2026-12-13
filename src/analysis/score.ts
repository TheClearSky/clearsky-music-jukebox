import type { SongAnalysis } from './model';

/**
 * M9 WP3: hand labels and the scorer that compares them with the analyser. Pure; used by the #/label page and by
 * scripts/m9/score.ts. Metrics follow the MIREX structural segmentation task (boundary hit rate at 0.5 s and 3 s) plus
 * the things drop mode needs (drop time, beat phase).
 */
export const LABEL_NAMES = ['intro', 'verse', 'chorus', 'bridge', 'build', 'drop', 'outro', 'hook'] as const;
export type LabelName = (typeof LABEL_NAMES)[number];
export type LabelMark = { t: number; label: LabelName };
export type SongLabels = {
  trackKey: string;
  fileKey: string;
  title: string;
  artist: string;
  durationSec: number;
  /** Section starts, sorted by time. A mark starts a section that runs to the next mark. */
  marks: LabelMark[];
  updatedAt: number;
  note?: string;
};

export type Prf = { p: number; r: number; f: number; hits: number };
export type SongScore = {
  refCount: number;
  estCount: number;
  hit05: Prf;
  hit3: Prf;
  /** Share of the labelled time (0.25 s frames) where the analyser's label equals the hand label (hook = chorus). */
  labelAcc: number;
  /** Analyser drop - hand drop (s) for the first hand-marked drop; null when either side has none. */
  dropErr: number | null;
  dropMissed: boolean;
  dropFalse: boolean;
  /** Median distance from each hand mark to the nearest analyser beat, in beats (0 = on a beat, 0.5 = between). */
  beatPhaseErr: number | null;
  /** Share of hand marks whose nearest analyser beat is a downbeat (a section starts on "one"). */
  onDownbeat: number | null;
};

/** One-to-one greedy matching of boundaries within +-window seconds. */
export function hitRate(ref: number[], est: number[], window: number): Prf {
  const pairs: [number, number, number][] = [];
  ref.forEach((r, i) => est.forEach((e, j) => Math.abs(r - e) <= window && pairs.push([Math.abs(r - e), i, j])));
  pairs.sort((a, b) => a[0] - b[0]);
  const ur = new Set<number>(), ue = new Set<number>();
  for (const [, i, j] of pairs) if (!ur.has(i) && !ue.has(j)) (ur.add(i), ue.add(j));
  const hits = ur.size;
  const p = est.length ? hits / est.length : ref.length ? 0 : 1;
  const r = ref.length ? hits / ref.length : 1;
  return { p, r, f: p + r ? (2 * p * r) / (p + r) : 0, hits };
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};

export function scoreSong(labels: SongLabels, a: SongAnalysis): SongScore {
  const dur = Math.min(labels.durationSec || a.durationSec, a.durationSec);
  const marks = [...labels.marks].sort((x, y) => x.t - y.t);
  // The song's start is not a boundary on either side (MIREX trims it); nor is anything in the last second.
  const ref = marks.map((m) => m.t).filter((t) => t > 1 && t < dur - 1);
  const est = a.sections.map((s) => s.start).filter((t) => t > 1 && t < dur - 1);
  const labelAtRef = (t: number) => {
    let l: LabelName | null = null;
    for (const m of marks) if (m.t <= t + 1e-6) l = m.label;
    return l;
  };
  let frames = 0, same = 0;
  for (let t = marks[0]?.t ?? 0; t < dur; t += 0.25) {
    const r = labelAtRef(t);
    const e = a.sections.find((s) => t >= s.start && t < s.end)?.label;
    if (!r || !e) continue;
    frames++;
    if (r === e || (r === 'hook' && e === 'chorus')) same++;
  }
  const refDrop = marks.find((m) => m.label === 'drop')?.t ?? null;
  const estDrops = a.drops.filter((d) => d.conf >= 0.5).map((d) => d.time);
  const dropErr = refDrop !== null && estDrops.length ? estDrops.reduce((b, x) => (Math.abs(x - refDrop) < Math.abs(b - refDrop) ? x : b)) - refDrop : null;
  let beatPhaseErr: number | null = null, onDownbeat: number | null = null;
  if (a.beats.length > 4 && ref.length) {
    const period = 60 / (a.bpm || 120);
    const db = new Set(a.downbeats.map((x) => Math.round(x * 1000)));
    const near = ref.map((t) => a.beats.reduce((b, x) => (Math.abs(x - t) < Math.abs(b - t) ? x : b)));
    beatPhaseErr = median(ref.map((t, i) => Math.min(0.5, Math.abs(near[i] - t) / period)));
    onDownbeat = near.filter((x) => db.has(Math.round(x * 1000))).length / near.length;
  }
  return {
    refCount: ref.length,
    estCount: est.length,
    hit05: hitRate(ref, est, 0.5),
    hit3: hitRate(ref, est, 3),
    labelAcc: frames ? same / frames : 0,
    dropErr,
    dropMissed: refDrop !== null && !estDrops.length,
    dropFalse: refDrop === null && estDrops.length > 0,
    beatPhaseErr,
    onDownbeat,
  };
}

export type OverallScore = { songs: number; hit05F: number; hit3F: number; labelAcc: number; dropMedianAbsErr: number | null; dropsMissed: number; dropsFalse: number; beatPhaseErr: number | null; onDownbeat: number | null };

export function scoreAll(scores: SongScore[]): OverallScore {
  const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN);
  const drops = scores.map((s) => s.dropErr).filter((x): x is number => x !== null).map(Math.abs);
  const bp = scores.map((s) => s.beatPhaseErr).filter((x): x is number => x !== null);
  const od = scores.map((s) => s.onDownbeat).filter((x): x is number => x !== null);
  return {
    songs: scores.length,
    hit05F: mean(scores.map((s) => s.hit05.f)),
    hit3F: mean(scores.map((s) => s.hit3.f)),
    labelAcc: mean(scores.map((s) => s.labelAcc)),
    dropMedianAbsErr: drops.length ? median(drops) : null,
    dropsMissed: scores.filter((s) => s.dropMissed).length,
    dropsFalse: scores.filter((s) => s.dropFalse).length,
    beatPhaseErr: bp.length ? median(bp) : null,
    onDownbeat: od.length ? mean(od) : null,
  };
}
