import { describe, expect, it } from 'vitest';
import { analysePcm } from '@/analysis/analyse';
import { makeFft } from '@/analysis/fft';
import { scoreSong, type SongLabels } from '@/analysis/score';
import { edmSong, popSong, type SynSong } from './synthStructure';

/**
 * M9 song-structure analyser on synthetic songs with exact ground truth (synthStructure.ts). Tolerances:
 * BPM +-1, beats and downbeats +-50 ms, section starts +-0.5 s (the MIREX "HR.5" window), the drop +-0.5 s.
 */
const near = (xs: number[], t: number) => xs.reduce((b, x) => (Math.abs(x - t) < Math.abs(b - t) ? x : b), Infinity);
const labelAt = (a: ReturnType<typeof analysePcm>, t: number) => a.sections.find((s) => t >= s.start && t < s.end)?.label;

function checkGrid(song: SynSong, a: ReturnType<typeof analysePcm>) {
  expect(Math.abs(a.bpm - song.bpm)).toBeLessThan(1);
  expect(a.bpmConf).toBeGreaterThan(0.8);
  // Every tracked beat sits on a true beat (or the pickup), within 50 ms.
  const truth = [song.firstDownbeat - 60 / song.bpm, ...song.beatTimes];
  const beatErr = a.beats.map((b) => Math.abs(near(truth, b) - b));
  expect(Math.max(...beatErr)).toBeLessThan(0.05);
  // Downbeat phase: at least 90 % of the bar starts land on true downbeats.
  const onBar = a.downbeats.filter((d) => Math.abs(near(song.downbeatTimes, d) - d) < 0.05).length;
  expect(onBar / a.downbeats.length).toBeGreaterThan(0.9);
}

// Synthesised and analysed once; shared by the analyser and scorer tests.
const EDM = edmSong();
const EDM_A = analysePcm(EDM.pcm, EDM.sr, 'edm', { rules: true });

describe('song-structure analyser: EDM song (intro/verse/chorus/verse/chorus/build/drop/outro at 128 BPM)', () => {
  const song = EDM;
  const a = EDM_A;

  it('finds the tempo, the beats and the bar phase', () => checkGrid(song, a));

  it('puts a section start within 0.5 s of every true one, and no extra ones', () => {
    const truth = song.sections.slice(1).map((s) => s.start);
    const est = a.sections.slice(1).map((s) => s.start);
    for (const t of truth) expect(Math.abs(near(est, t) - t)).toBeLessThan(0.5);
    expect(est.length).toBeLessThanOrEqual(truth.length + 1);
  });

  it('labels the repeated loud block chorus, the quieter repeated block verse, and the build and drop', () => {
    const mid = (label: string, k = 0) => {
      const s = song.sections.filter((x) => x.label === label)[k];
      return s.start + (s.bars * 4 * 60) / song.bpm / 2;
    };
    expect(labelAt(a, mid('chorus', 0))).toBe('chorus');
    expect(labelAt(a, mid('chorus', 1))).toBe('chorus');
    expect(labelAt(a, mid('verse', 0))).toBe('verse');
    expect(labelAt(a, mid('verse', 1))).toBe('verse');
    expect(labelAt(a, mid('build'))).toBe('build');
    expect(labelAt(a, mid('drop'))).toBe('drop');
    expect(labelAt(a, mid('intro'))).toBe('intro');
    expect(labelAt(a, mid('outro'))).toBe('outro');
  });

  it('finds the drop within 0.5 s, confidently, with its build start, and drop mode enters there', () => {
    expect(a.drops.length).toBe(1);
    expect(Math.abs(a.drops[0].time - song.dropTime!)).toBeLessThan(0.5);
    expect(a.drops[0].conf).toBeGreaterThan(0.7);
    const buildStart = song.sections.find((s) => s.label === 'build')!.start;
    expect(Math.abs(a.drops[0].buildStart! - buildStart)).toBeLessThan(0.5);
    expect(a.entry.kind).toBe('drop');
    expect(Math.abs(a.entry.time - song.dropTime!)).toBeLessThan(0.5);
  });

  it('gives curves at 2 Hz and a hook inside a chorus or the drop', () => {
    expect(a.energy.length).toBeCloseTo(a.durationSec * 2, -1);
    expect(a.bass.every((v) => v >= 0 && v <= 1)).toBe(true);
    expect(a.hook).not.toBeNull();
    expect(['chorus', 'drop']).toContain(labelAt(a, (a.hook!.start + a.hook!.end) / 2));
  });
});

describe('song-structure analyser: pop song without a drop (96 BPM, bass throughout)', () => {
  const song = popSong();
  const a = analysePcm(song.pcm, song.sr, 'pop', { rules: true });

  it('finds the tempo, the beats and the bar phase', () => checkGrid(song, a));

  it('finds the section starts, the three choruses, and no drop', () => {
    for (const s of song.sections.slice(1)) expect(Math.abs(near(a.sections.map((x) => x.start), s.start) - s.start)).toBeLessThan(0.5);
    for (const s of song.sections.filter((x) => x.label === 'chorus')) expect(labelAt(a, s.start + 5)).toBe('chorus');
    expect(a.drops.filter((d) => d.conf >= 0.5)).toEqual([]);
  });

  it('falls back to the first chorus for drop mode', () => {
    const first = song.sections.find((s) => s.label === 'chorus')!.start;
    expect(a.chorusEntry).not.toBeNull();
    expect(Math.abs(a.chorusEntry! - first)).toBeLessThan(0.5);
    expect(a.entry.kind).toBe('chorus');
  });
});

describe('analyser building blocks', () => {
  it('FFT power of a bin-centred sine peaks in that bin', () => {
    const fft = makeFft(256), x = new Float32Array(256), out = new Float32Array(129);
    for (let i = 0; i < 256; i++) x[i] = Math.sin((2 * Math.PI * 10 * i) / 256);
    fft.power(x, out);
    expect(out.indexOf(Math.max(...out))).toBe(10);
    expect(out[10]).toBeCloseTo(128 * 128, 0);
  });

  it('handles silence and very short input without throwing', () => {
    const a = analysePcm(new Float32Array(22050 * 5), 22050);
    expect(a.bpmConf).toBe(0);
    expect(a.sections.length).toBeGreaterThanOrEqual(1);
    expect(a.entry.kind).not.toBe('drop');
  });
});

describe('scorer', () => {
  const song = EDM;
  const a = EDM_A;
  const truth: SongLabels = {
    trackKey: 'edm', fileKey: 'edm.opus', title: 'edm', artist: 'synth', durationSec: a.durationSec, updatedAt: 0,
    marks: song.sections.map((s) => ({ t: s.start, label: s.label as SongLabels['marks'][number]['label'] })),
  };

  it('scores the analyser against the true sections of the synthetic song as (nearly) perfect', () => {
    const s = scoreSong(truth, a);
    expect(s.hit05.f).toBeGreaterThan(0.9);
    expect(s.hit3.f).toBeGreaterThan(0.9);
    expect(s.labelAcc).toBeGreaterThan(0.85);
    expect(s.dropErr).not.toBeNull();
    expect(Math.abs(s.dropErr!)).toBeLessThan(0.5);
    expect(s.beatPhaseErr!).toBeLessThan(0.1);
  });

  it('penalises boundaries that are off', () => {
    const shifted = { ...truth, marks: truth.marks.map((m) => ({ ...m, t: m.t + 2 })) };
    const s = scoreSong(shifted, a);
    expect(s.hit05.f).toBeLessThan(0.2);
    expect(s.hit3.f).toBeGreaterThan(0.9);
  });
});
