import { afterEach, describe, expect, it } from 'vitest';
import { catchyPart, firstTime, withCatchy } from '@/analysis/catchy/pick';
import { ANALYSIS_VERSION, PARTS_BY, type SongAnalysis } from '@/analysis/model';
import { prefs, PrefsSchema } from '@/prefs/prefs';
import { slimAnalysis } from '@/together/library/songInfo';

/** "Which part": the strongest time of a song's catchy part, or the first. Made-up songs. */
type Piece = [label: SongAnalysis['sections'][number]['label'], start: number, loud?: number];
const song = (pieces: Piece[], at: number, end: number, more: object = {}): SongAnalysis => ({
  version: ANALYSIS_VERSION, trackKey: 'k', durationSec: 240, analysedAt: 0, ms: 0, bpm: 120, bpmConf: 1, beats: [], downbeats: Array.from({ length: 120 }, (_, i) => i * 2), downbeatConf: 1, curveHz: 2, energy: [], bass: [],
  sections: pieces.map(([label, start, loud = 0], i) => ({ label, start, end: pieces[i + 1]?.[1] ?? 240, group: 'A', loud })),
  hook: null, drops: [], chorusEntry: null, entry: { time: 0, kind: 'start', conf: 0 }, catchy: { all: [at], ends: { all: end }, ...more }, parts: { by: PARTS_BY, words: false },
});
const pop: Piece[] = [['intro', 0], ['verse', 12], ['chorus', 50], ['chorus', 64], ['verse', 80], ['chorus', 120], ['bridge', 150], ['chorus', 180], ['outro', 220]];
afterEach(() => prefs.set({ catchyWhich: 'best', catchyPick: 'indian' }));

describe('Which part: Strongest or First time', () => {
  it('strongest unless chosen otherwise, also for settings saved before there was a choice', () => {
    expect(PrefsSchema.parse({ dropMode: true }).catchyWhich).toBe('best');
    expect(withCatchy(song(pop, 180, 220)).entry).toMatchObject({ time: 180, end: 220 });
  });
  it('a song analysed before follows the switch: its first chorus, all of it, with the lines that lead up to it; what is stored stays', () => {
    const a = song(pop, 180, 220), stored = JSON.stringify(a);
    prefs.set({ catchyWhich: 'first' });
    expect(withCatchy(a).entry).toEqual({ time: 50, end: 80, from: 12, kind: 'hook', conf: 1 });
    expect(withCatchy(a).hook).toEqual({ start: 48.5, end: 80, conf: 1 });
    expect(JSON.stringify(a)).toBe(stored);
    prefs.set({ catchyWhich: 'best' });
    expect(withCatchy(a).entry).toMatchObject({ time: 180, end: 220 });
  });
  it('the strongest is the first already, or nothing before it is like it: it stays', () => {
    expect(firstTime(song(pop, 50, 80), 50, 80)).toEqual({ time: 50, end: 80 });
    expect(firstTime(song([['intro', 0], ['verse', 20], ['chorus', 90], ['outro', 130]], 90, 130), 90, 130)).toEqual({ time: 90, end: 130 });
    expect(firstTime(song(pop, 150, 180), 150, 180)).toEqual({ time: 150, end: 180 }); // (not in a chorus: nothing to compare)
  });
  it('a much quieter chorus and a taste of a few seconds are passed over', () => {
    const quiet: Piece[] = [['chorus', 0, -9], ['verse', 30], ['chorus', 60], ['chorus', 72], ['verse', 82], ['drop', 100, -1], ['verse', 130], ['chorus', 180], ['outro', 220]];
    expect(firstTime(song(quiet, 180, 220), 180, 220)).toEqual({ time: 100, end: 130 });
  });
  it('the first one good enough that the analyser kept goes before the guess from the sections', () => {
    prefs.set({ catchyWhich: 'first' });
    expect(withCatchy(song(pop, 180, 220, { first: [120, 148] })).entry).toMatchObject({ time: 120, end: 150 });
    expect(withCatchy(song(pop, 180, 220, { first: [180, 220] })).entry).toMatchObject({ time: 180, end: 220 });
  });
  it('the way "Before" and a song that plays whole are as they were', () => {
    prefs.set({ catchyWhich: 'first' });
    expect(withCatchy({ ...song(pop, 180, 220), catchy: null }).entry.kind).toBe('start');
    prefs.set({ catchyPick: 'old' });
    const a = song(pop, 180, 220);
    expect(withCatchy(a)).toBe(a);
  });
  it('a session: the host’s choice, also for a song only a guest has; what that guest chose is not in what it sends', () => {
    const a = song(pop, 180, 220);
    prefs.set({ catchyWhich: 'first' }); // (on the guest)
    expect(slimAnalysis(withCatchy(a)).cat).toEqual({ at: 180, end: 220 });
    expect(slimAnalysis(song(pop, 180, 220, { first: [50, 80.004] })).cat).toEqual({ at: 180, end: 220, f: [50, 80] });
    expect(catchyPart(withCatchy(a), 'best').entry).toMatchObject({ time: 180, end: 220 });
    expect(catchyPart(withCatchy(a, 'indian', 'best'), 'first').entry).toMatchObject({ time: 50, end: 80, from: 12 });
  });
  it('a strongest part that runs to the end of the song (no end is stored): the switch still works', () => {
    const last: Piece[] = [['verse', 0], ['chorus', 50], ['verse', 80], ['chorus', 200]], a = (more = {}) => ({ ...song(last, 200, 240), catchy: { all: [200], ends: { all: null }, ...more } });
    expect(catchyPart(a(), 'first').entry).toMatchObject({ time: 50, end: 80 });
    expect(catchyPart(a({ first: [50, 80] }), 'first').entry).toMatchObject({ time: 50, end: 80 });
    expect(catchyPart(a(), 'best').entry).toEqual({ time: 200, kind: 'hook', conf: 1 });
    expect(catchyPart(a({ first: [200, 240] }), 'first').entry).toEqual({ time: 200, kind: 'hook', conf: 1 });
  });
});
