import { barInputs } from './catchy/inputs';
import { insideLine } from './catchy/voice';
import { bpmOf, downbeatEvidence, downbeats, estimateTempo, onsetEnvelope, refineBeatTimes, trackBeats } from './beats';
import { frameFeatures, toWorkingRate, WORK_SR, type FrameFeatures } from './features';
import { ANALYSIS_VERSION, PARTS_BY, type SongAnalysis } from './model';
import { bands, heardPerBar } from './parts/bands';
import type { Ears } from './parts/ears';
import { hear } from './parts/hearing';
import { enoughLines, type TimedLine } from './parts/lyrics';
import { songParts } from './parts/parts';
import { analyseStructure, describeSegments, LETTERS, makeBars, quantile, type Bars, type StructureResult } from './structure';

/**
 * The whole offline analysis of one song (M9): mono PCM in, a SongAnalysis out. Pure (no DOM, no IndexedDB), so it
 * runs in the analysis worker, in Node scripts and in unit tests alike. Research note: .claude/research/song-structure.md.
 */
export const CURVE_HZ = 2;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r2 = (x: number) => Math.round(x * 100) / 100;

export type AnalysisDebug = StructureResult['debug'] & { tempoSalience: number; beatStability: number; pulse: number; halved: boolean; downbeatSwitches: number };

/** What the app may already know about the song: its timed lyrics and its title. They make the parts more often right. */
export type SongWords = { lines: TimedLine[]; title: string };
/** `features`: the song's frame features when the caller already computed them from the same PCM (M5's sound profile
 * shares one STFT with this analysis); the result is identical either way. `ears`: the song model; without it only the simple
 * rules of structure.ts name the parts (tests, scripts). */
export function analysePcm(pcm: Float32Array, sampleRate: number, trackKey = '', opts: { debug?: boolean; features?: FrameFeatures; words?: SongWords | null; ears?: Ears } = {}): SongAnalysis & { debug?: AnalysisDebug } {
  const t0 = performance.now();
  const x = toWorkingRate(pcm, sampleRate), f = opts.features ?? frameFeatures(x, WORK_SR);
  const env = onsetEnvelope(f);
  const { period, salience } = estimateTempo(env, f.fps);
  let frames = trackBeats(env, period);
  // Octave check: a fast beat whose every other beat is much weaker (hats or 8ths between the kicks and snares) is
  // really half that tempo.
  const half = halveIfAlternating(frames, env, f);
  if (half) frames = trackBeats(env, period * 2);
  const beats = refineBeatTimes(frames, env, f);
  const { bpm, stability } = bpmOf(beats);
  // Pulse: how much stronger the onset envelope is on the beats than on average (1 = no better than chance).
  let onBeat = 0, all = 0;
  for (const b of frames) onBeat += Math.max(env[b - 1] ?? 0, env[b], env[b + 1] ?? 0);
  for (let i = 0; i < env.length; i++) all += env[i];
  const pulse = frames.length && all ? onBeat / frames.length / (all / env.length) : 0;
  const coverage = beats.length >= 2 ? (beats[beats.length - 1] - beats[0]) / Math.max(1, f.durationSec) : 0;
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  const bpmConf = clamp(stability ** 2 * clamp((salience - 0.25) / 0.45) * (0.5 + 0.5 * clamp((pulse - 4) / 5)) * clamp(coverage / 0.6));
  const ev = downbeatEvidence(beats, f);
  const db = downbeats(ev);
  const downbeatTimes = db.idx.map((i) => beats[i]);
  const bars = makeBars(downbeatTimes, bpm ? 60 / bpm : 0.5, f.durationSec);
  const st = analyseStructure(f, bars);
  const { energy, bass } = curves(f);
  const mainDrop = st.drops.filter((d) => d.conf >= 0.5).sort((a, b) => a.time - b.time)[0] ?? null;
  const entry: SongAnalysis['entry'] = mainDrop
    ? { time: mainDrop.time, kind: 'drop', conf: mainDrop.conf }
    : st.chorusEntry !== null
      ? { time: st.chorusEntry, kind: 'chorus', conf: 0.5 }
      : { time: 0, kind: 'start', conf: 0 };
  const out: SongAnalysis & { debug?: AnalysisDebug } = {
    version: ANALYSIS_VERSION,
    trackKey,
    durationSec: r3(f.durationSec),
    analysedAt: Date.now(),
    ms: Math.round(performance.now() - t0),
    bpm: r2(bpm),
    bpmConf: r2(bpmConf),
    beats: beats.map(r3),
    downbeats: downbeatTimes.map(r3),
    downbeatConf: r2(db.conf),
    curveHz: CURVE_HZ,
    energy,
    bass,
    sections: st.sections.map((s) => ({ ...s, start: r3(s.start), end: r3(s.end) })),
    hook: st.hook && { start: r3(st.hook.start), end: r3(st.hook.end), conf: st.hook.conf },
    drops: st.drops.map((d) => ({ ...d, time: r3(d.time), buildStart: d.buildStart === null ? null : r3(d.buildStart) })),
    chorusEntry: st.chorusEntry === null ? null : r3(st.chorusEntry),
    entry: { ...entry, time: r3(entry.time) },
  };
  if (opts.ears) hearParts(out, f, st, bars, opts.words ?? null, x, opts.ears);
  out.ms = Math.round(performance.now() - t0);
  if (opts.debug) out.debug = { ...st.debug, tempoSalience: r2(salience), beatStability: r2(stability), pulse: r2(pulse), halved: half, downbeatSwitches: db.switches };
  return out;
}

/** Up to this long a song plays whole, and the simple rules name its sections. */
const SHORT = 75, FEW_BARS = 16;
/** The bars a song's own lead-up may lie before its drop. */
const NEAR = 1;
/** Replaces what the simple rules found (they are one of the things the model looks at) with what the model hears. */
function hearParts(a: SongAnalysis, f: FrameFeatures, st: StructureResult, bars: Bars, words: SongWords | null, pcm: Float32Array, ears: Ears): void {
  const known = words && enoughLines(words.lines) ? words : null;
  a.parts = { by: PARTS_BY, words: !!known };
  a.catchy = null;
  const start = Array.from(bars.start, r3), n = start.length;
  if (a.durationSec <= SHORT || n < FEW_BARS) return;
  const heard = heardPerBar(hear(ears.net, bands(pcm), ears.times), start, a.durationSec);
  const h = songParts(ears, { bars: st.bars, heard, start, durationSec: a.durationSec, x: barInputs(st.bars, { ...a, start, barSec: bars.barSec }), novelty: st.debug.novelty, inside: insideLine(f), lines: known?.lines, title: known?.title });
  const at = (bar: number) => (bar <= 0 ? 0 : bar >= n ? a.durationSec : start[bar]), { group, loud } = describeSegments(st.ssm, st.bars, h.sections.map((s) => ({ a: s.from, b: s.to })));
  a.sections = h.sections.map((s, i) => ({ start: at(s.from), end: at(s.to), label: s.label, group: LETTERS[group[i] % 26], loud: Math.round(loud[i] * 10) / 10 }));
  a.drops = h.drops.map((d) => {
    const up = h.sections.find((s) => (s.label === 'build' || s.label === 'prechorus') && Math.abs(s.to - d.bar) <= NEAR);
    return { time: start[d.bar], conf: r2(d.conf), buildStart: up ? at(up.from) : null };
  });
  a.chorusEntry = a.sections.find((s) => s.label === 'chorus')?.start ?? null;
  const drop = a.drops.find((d) => d.conf >= 0.5);
  a.entry = drop ? { time: drop.time, kind: 'drop', conf: drop.conf } : a.chorusEntry !== null ? { time: a.chorusEntry, kind: 'chorus', conf: 0.5 } : { time: 0, kind: 'start', conf: 0 };
  if (!h.catchy) return;
  const { from, to, hook, first } = h.catchy;
  a.hook = { start: start[hook], end: at(hook + 4), conf: 0.7 };
  a.catchy = { all: [start[from]], ends: { all: start[to] }, first: [at(first.from), at(first.to)] };
}

/** True when the tracked beats are faster than 135 BPM and alternate strong / weak (ratio over 1.5). */
export function halveIfAlternating(frames: number[], env: Float32Array, f: FrameFeatures): boolean {
  if (frames.length < 16) return false;
  const ibi = (frames[frames.length - 1] - frames[0]) / (frames.length - 1);
  if ((60 * f.fps) / ibi < 135) return false;
  let sd = 0;
  for (let i = 0; i < f.n; i++) sd += f.lowOnset[i] ** 2;
  sd = Math.sqrt(sd / f.n) || 1;
  const at = (b: number) => {
    let m = 0;
    for (let d = -1; d <= 1; d++) m = Math.max(m, (env[b + d] ?? 0) + (2 * (f.lowOnset[b + d] ?? 0)) / sd);
    return m;
  };
  let even = 0, odd = 0;
  frames.forEach((b, i) => (i % 2 ? (odd += at(b)) : (even += at(b))));
  return Math.max(even, odd) / Math.max(1e-9, Math.min(even, odd)) > 1.5;
}

/** Energy and bass at CURVE_HZ, 0..1 on one dB scale: 0 = 40 dB under the song's loud level, 1 = that level. */
function curves(f: FrameFeatures): { energy: number[]; bass: number[] } {
  // Sample k covers [k, k + 1) / CURVE_HZ seconds exactly (frame centres), so index -> time is exact.
  const m = Math.max(1, Math.ceil(f.durationSec * CURVE_HZ));
  const e = new Float64Array(m), b = new Float64Array(m), c = new Float64Array(m);
  for (let i = 0; i < f.n; i++) {
    const k = Math.min(m - 1, Math.floor((f.t0 + i / f.fps) * CURVE_HZ));
    e[k] += 10 ** (f.energy[i] / 10);
    b[k] += 10 ** (f.bass[i] / 10);
    c[k]++;
  }
  for (let k = 0; k < m; k++) {
    if (c[k]) (e[k] = 10 * Math.log10(e[k] / c[k] + 1e-12)), (b[k] = 10 * Math.log10(b[k] / c[k] + 1e-12));
    // An empty bin (the last half second) copies its neighbour.
    else (e[k] = k ? e[k - 1] : -120), (b[k] = k ? b[k - 1] : -120);
  }
  const top = quantile(e, 0.95);
  const map = (v: number) => r3(Math.max(0, Math.min(1, (v - (top - 40)) / 40)));
  return { energy: Array.from(e, map), bass: Array.from(b, map) };
}
