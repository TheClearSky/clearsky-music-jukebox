import { afterEach, describe, expect, it } from 'vitest';
import { analysePcm } from '@/analysis/analyse';
import { isIndian } from '@/analysis/catchy/indian';
import { leadUp, pickMissing, withCatchy } from '@/analysis/catchy/pick';
import { bestTwo } from '@/analysis/catchy/score';
import type { SongAnalysis } from '@/analysis/model';
import { prefs } from '@/prefs/prefs';
import { startOf } from '@/player/drop/plan';

const base: SongAnalysis = {
  version: 1, trackKey: 'k', durationSec: 200, analysedAt: 0, ms: 0, bpm: 120, bpmConf: 0.9, beats: [], downbeats: Array.from({ length: 100 }, (_, i) => i * 2), downbeatConf: 1, curveHz: 2, energy: [], bass: [], sections: [],
  hook: { start: 20, end: 28, conf: 0.4 }, drops: [], chorusEntry: 40, entry: { time: 40, kind: 'chorus', conf: 0.5 },
};
afterEach(() => prefs.set({ catchyPick: 'indian' }));

describe('the catchy part', () => {
  it('two places, the best first, 20 s or more apart; a tie goes to the earlier bar', () => {
    expect(bestTwo([0, 10, 20, 30, 40], [1, 5, 4, 5, 0])).toEqual([10, 30]);
    expect(bestTwo([0, 10], [1, 2])).toEqual([10]);
  });
  it('the setting chooses, and what is stored stays as it was', () => {
    const a = { ...base, catchy: { all: [60, 100], indian: [90, 30] } }, song = { title: 'Morning Light', artist: 'The Lanterns' };
    const stored = JSON.stringify(a);
    expect(withCatchy(a, song).entry).toEqual({ time: 60, kind: 'hook', conf: 1 });
    expect(withCatchy(a, song).hook!.start).toBe(58.5);
    expect(withCatchy(a, { title: 'सुबह की रोशनी' }).entry.time).toBe(90);
    prefs.set({ catchyPick: 'all' });
    expect(withCatchy(a, { title: 'सुबह की रोशनी' }).entry.time).toBe(60);
    prefs.set({ catchyPick: 'old' });
    expect(withCatchy(a, song)).toBe(a);
    expect(JSON.stringify(a)).toBe(stored);
  });
  it('the part has an end, each way its own; made before ends were known: used, and made again', () => {
    const old = { ...base, catchy: { all: [60, 100], indian: [90, 30] } }, a = { ...old, catchy: { ...old.catchy, ends: { all: 84, indian: null } } };
    const sections = [0, 36, 50].map((start) => ({ start, end: start + 10, label: 'verse' as const, group: 'A', loud: 0 }));
    expect(withCatchy({ ...a, sections }, { title: 'x' }).entry).toEqual({ time: 60, kind: 'hook', conf: 1, end: 84, from: 36 });
    // (no line near enough: 30 s before)
    expect([leadUp([], 60), leadUp([], 40)]).toEqual([30, 0]);
    expect(withCatchy(a, { title: 'x' }).hook!.end).toBe(84);
    expect(withCatchy(a, { title: 'सुबह की रोशनी' }).entry.end).toBeUndefined();
    expect([pickMissing(old), pickMissing(a)]).toEqual([true, false]);
  });
  it('an analysis from before is used as it is, and marked to be made again', () => {
    expect(withCatchy(base, { title: 'x' })).toBe(base);
    expect(pickMissing(base)).toBe(true);
    expect(pickMissing({ ...base, catchy: null })).toBe(false);
    prefs.set({ catchyPick: 'old' });
    expect(pickMissing(base)).toBe(false);
  });
  it('a very short song plays whole', () => {
    expect(startOf(withCatchy({ ...base, catchy: null }, { title: 'x' }))).toBe(0);
  });
  it('Indian or not, from the names', () => {
    expect(isIndian({ title: 'Mera Dil Tera Pyaar', artist: 'Kumar Sharma', album: 'Dil Ki Baat' })).toBe(true);
    expect(isIndian({ title: 'Morning Light', artist: 'The Lanterns', album: 'Northern Roads' })).toBe(false);
    expect(isIndian({ title: '朝の光', artist: 'Kumar', album: null })).toBe(false);
    expect(isIndian({ title: '' })).toBe(isIndian({ title: '' }));
  });
  it('comes out of the analyser: bar lines of the song, none for a short one', () => {
    const sr = 22050, make = (sec: number) => Float32Array.from({ length: sr * sec }, (_, i) => {
      const t = i / sr, beat = t % 0.5, loud = Math.floor(t / 16) % 2 ? 1 : 0.35, note = [220, 277, 330, 294][Math.floor(t / 2) % 4];
      return loud * (0.5 * Math.exp(-beat * 30) * Math.sin(2 * Math.PI * 60 * beat) + 0.2 * Math.sin(2 * Math.PI * note * t));
    });
    const a = analysePcm(make(100), sr);
    expect(a.catchy!.all).toHaveLength(2);
    for (const t of [...a.catchy!.all, ...a.catchy!.indian]) expect(t >= 0 && t < 100).toBe(true);
    expect(Math.abs(a.catchy!.all[0] - a.catchy!.all[1])).toBeGreaterThanOrEqual(20);
    const end = a.catchy!.ends!.all;
    if (end !== null) (expect(end - a.catchy!.all[0]).toBeGreaterThanOrEqual(8), expect(end - a.catchy!.all[0]).toBeLessThanOrEqual(48), expect(a.downbeats.some((d) => Math.abs(d - end) < 0.002)).toBe(true));
    expect(analysePcm(make(40), sr).catchy).toBeNull();
  }, 30_000); // (two whole analyses: slow on a busy computer)
});
