import { afterEach, describe, expect, it } from 'vitest';
import { analysePcm } from '@/analysis/analyse';
import { leadUp, outdated, withCatchy } from '@/analysis/catchy/pick';
import { insideLine } from '@/analysis/catchy/voice';
import { frameFeatures } from '@/analysis/features';
import { PARTS_BY, type SongAnalysis } from '@/analysis/model';
import { prefs } from '@/prefs/prefs';
import { startOf } from '@/player/drop/plan';

const base: SongAnalysis = {
  version: 1, trackKey: 'k', durationSec: 200, analysedAt: 0, ms: 0, bpm: 120, bpmConf: 0.9, beats: [], downbeats: Array.from({ length: 100 }, (_, i) => i * 2), downbeatConf: 1, curveHz: 2, energy: [], bass: [], sections: [],
  hook: { start: 20, end: 28, conf: 0.4 }, drops: [], chorusEntry: 40, entry: { time: 40, kind: 'chorus', conf: 0.5 },
};
afterEach(() => prefs.set({ catchyPick: 'indian' }));

describe('the catchy part', () => {
  it('the setting chooses, and what is stored stays as it was', () => {
    const a = { ...base, catchy: { all: [60], ends: { all: 84 } } }, stored = JSON.stringify(a), sections = [0, 36, 50].map((start) => ({ start, end: start + 10, label: 'verse' as const, group: 'A', loud: 0 }));
    expect(withCatchy({ ...a, sections }).entry).toEqual({ time: 60, kind: 'hook', conf: 1, end: 84, from: 36 });
    // (no line near enough: 30 s before)
    expect([leadUp([], 60), leadUp([], 40)]).toEqual([30, 0]);
    expect(withCatchy(a).hook).toEqual({ start: 58.5, end: 84, conf: 1 });
    // From an older version: two places each way, perhaps without ends.
    expect(withCatchy({ ...base, catchy: { all: [60, 100], indian: [90, 30] } }).entry).toEqual({ time: 60, kind: 'hook', conf: 1 });
    prefs.set({ catchyPick: 'old' });
    expect(withCatchy(a)).toBe(a);
    expect(JSON.stringify(a)).toBe(stored);
  });
  it('an analysis from before is used as it is, and made again; also when timed lyrics came since', () => {
    expect(withCatchy(base)).toBe(base);
    expect([outdated(base, false), outdated({ ...base, catchy: null }, false)]).toEqual([true, true]);
    const now = { ...base, parts: { by: PARTS_BY, words: false } }, sung = { ...base, parts: { by: PARTS_BY, words: true } };
    expect([outdated(now, false), outdated(now, true), outdated(sung, true), outdated(sung, false)]).toEqual([false, true, false, false]);
  });
  it('a very short song plays whole', () => {
    expect(startOf(withCatchy({ ...base, catchy: null }))).toBe(0);
  });
  it('listening for singing: ten answers a second, also for silence', () => {
    for (const make of [() => 0, (i: number) => 0.3 * Math.sin(i / 9)]) {
      const v = insideLine(frameFeatures(Float32Array.from({ length: 22050 * 6 }, (_, i) => make(i)), 22050));
      expect(v).toHaveLength(60);
      expect(v.every(Number.isFinite)).toBe(true);
    }
  });
  it('comes out of the analyser: bar lines of the song, none for a short one', () => {
    const sr = 22050, make = (sec: number) => Float32Array.from({ length: sr * sec }, (_, i) => {
      const t = i / sr, beat = t % 0.5, loud = Math.floor(t / 16) % 2 ? 1 : 0.35, note = [220, 277, 330, 294][Math.floor(t / 2) % 4];
      return loud * (0.5 * Math.exp(-beat * 30) * Math.sin(2 * Math.PI * 60 * beat) + 0.2 * Math.sin(2 * Math.PI * note * t));
    });
    const a = analysePcm(make(100), sr);
    const from = a.catchy!.all[0], end = a.catchy!.ends!.all!, line = (t: number) => a.downbeats.some((d) => Math.abs(d - t) < 0.002);
    expect([line(from), line(end), end - from >= 8, end - from <= 64]).toEqual([true, true, true, true]);
    expect(a.parts).toEqual({ by: PARTS_BY, words: false });
    // The sections tile the song.
    expect([a.sections[0].start, a.sections.at(-1)!.end]).toEqual([0, a.durationSec]);
    a.sections.forEach((s, i) => expect(s.start).toBe(i ? a.sections[i - 1].end : 0));
    // One damaged sample in the file changes nothing that matters.
    const hurt = make(100);
    hurt[sr * 50] = NaN;
    expect(analysePcm(hurt, sr).sections).toEqual(a.sections);
    expect(analysePcm(make(40), sr).catchy).toBeNull();
  }, 60_000); // (three whole analyses: slow on a busy computer)
});
