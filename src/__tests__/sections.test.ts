import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Section, SongAnalysis } from '@/analysis/model';
import {
  NIGHT, PAPER, SECTION_STYLE, clock, contrast, displaySections, dropCountdown, highlights, jumpLabel, mixHex, nextUp, progressIn, quickActions, sectionAt, sectionName, smartSkip,
} from '@/sections/sections';

const sec = (label: Section['label'], start: number, end: number): Section => ({ label, start, end, group: 'A', loud: 0 });
/** Demo song 1's real analysis (bundled demo copy): intro, verse x2, chorus, build, drop, chorus, build, drop, chorus, outro. */
const demo1 = JSON.parse(readFileSync(new URL('../sections/demo/demo-1.json', import.meta.url), 'utf8')) as SongAnalysis;
const demo2 = JSON.parse(readFileSync(new URL('../sections/demo/demo-2.json', import.meta.url), 'utf8')) as SongAnalysis;

describe('displaySections', () => {
  it('merges runs of one label and numbers repeated labels', () => {
    const d = displaySections(demo1);
    expect(d.map((s) => s.label)).toEqual(['intro', 'verse', 'chorus', 'build', 'drop', 'chorus', 'build', 'drop', 'chorus', 'outro']);
    expect(d[1]).toMatchObject({ start: demo1.sections[1].start, end: demo1.sections[2].end }); // verse + verse
    expect(d.map((s) => s.i)).toEqual(d.map((_, i) => i));
    expect(sectionName(d[5])).toBe('Chorus 2');
    expect(sectionName(d[0])).toBe('Intro');
    expect(d[d.length - 1].end).toBe(demo1.durationSec);
  });
  it('handles an empty analysis', () => expect(displaySections({ sections: [], durationSec: 10 })).toEqual([]));
});

describe('sectionAt', () => {
  const d = displaySections({ sections: [sec('intro', 0, 10), sec('verse', 10, 20), sec('chorus', 20, 30)], durationSec: 30 });
  it('finds the section playing at t (boundaries belong to the next section)', () => {
    expect(sectionAt(d, 0)!.label).toBe('intro');
    expect(sectionAt(d, 9.99)!.label).toBe('intro');
    expect(sectionAt(d, 10)!.label).toBe('verse');
    expect(sectionAt(d, 29)!.label).toBe('chorus');
    expect(sectionAt(d, 99)!.label).toBe('chorus');
    expect(sectionAt(d, -1)!.label).toBe('intro');
    expect(sectionAt([], 3)).toBeNull();
  });
});

describe('smartSkip', () => {
  const d = displaySections(demo1);
  const at = (t: number) => smartSkip(d, t, demo1.durationSec);
  it('walks Skip intro -> Skip to chorus -> Skip to drop as the song plays', () => {
    expect(at(5)).toMatchObject({ kind: 'intro', label: 'Skip intro', time: demo1.sections[1].start });
    expect(at(25)).toMatchObject({ kind: 'chorus', label: 'Skip to chorus', time: d[2].start });
    expect(at(45)).toMatchObject({ kind: 'drop', label: 'Skip to drop', time: 73.072, target: 'Drop 1' });
    expect(at(62)).toMatchObject({ kind: 'drop' }); // in the build
    expect(at(80)).toMatchObject({ kind: 'chorus', target: 'Chorus 2' }); // in drop 1
  });
  it('never offers a skip shorter than 3 s (very short sections)', () => {
    expect(at(20.5)).toMatchObject({ kind: 'chorus' }); // intro ends in 2.1 s: not worth "Skip intro"
    expect(at(71)!.time).not.toBe(73.072); // the drop is 2 s away: offer the one after
  });
  it('offers Skip outro to the end, then nothing', () => {
    expect(at(185)).toMatchObject({ kind: 'outro', time: demo1.durationSec });
    expect(at(190.5)).toBeNull();
  });
  it('uses the chorus when the song has no drop', () => {
    const y = displaySections(demo2);
    const kinds = [3, 30, 70, 110].map((t) => smartSkip(y, t, demo2.durationSec)?.kind);
    expect(kinds).not.toContain('drop');
    expect(kinds[0]).toBe('intro');
    expect(kinds[1]).toBe('chorus');
  });
  it('a song that is one long intro has no "Skip intro" to its own end', () => {
    const one = displaySections({ sections: [sec('intro', 0, 30)], durationSec: 30 });
    expect(smartSkip(one, 2, 30)).toBeNull();
  });
});

describe('nextUp and progressIn', () => {
  const d = displaySections(demo1);
  it('says what comes next and when', () => {
    expect(nextUp(d, 60)).toMatchObject({ sec: { label: 'drop' } });
    expect(nextUp(d, 60)!.inSec).toBeCloseTo(13.072, 3);
    expect(nextUp(d, 191)).toBeNull();
  });
  it('measures progress through a section', () => {
    expect(progressIn({ start: 10, end: 20 }, 15)).toBe(0.5);
    expect(progressIn({ start: 10, end: 20 }, 5)).toBe(0);
    expect(progressIn({ start: 10, end: 20 }, 25)).toBe(1);
    expect(progressIn({ start: 10, end: 10 }, 10)).toBe(0);
  });
});

describe('highlights and the drop countdown', () => {
  const d = displaySections(demo1);
  const hs = highlights(d, demo1, demo1.durationSec * 0.035);
  it('pins choruses and drops with their build-ups; close pins keep the strongest', () => {
    expect(hs.filter((h) => h.kind === 'drop').map((h) => [h.time, h.buildStart])).toEqual([
      [73.072, 41.866],
      [134.512, 107.423],
    ]);
    expect(hs.filter((h) => h.kind === 'chorus')).toHaveLength(3);
    // the hook (138.5 s) sits 4 s after drop 2: within the 6.7 s gap, so the drop wins
    expect(hs.some((h) => h.kind === 'hook')).toBe(false);
    for (let i = 1; i < hs.length; i++) expect(hs[i].time - hs[i - 1].time).toBeGreaterThanOrEqual(demo1.durationSec * 0.035);
  });
  it('skips a moment in the first second (the song start)', () => {
    const d2 = displaySections({ sections: [sec('chorus', 0, 1.4), sec('build', 1.4, 30), sec('drop', 30, 60)], durationSec: 60 });
    expect(highlights(d2, { hook: null, drops: [] }, 2).map((h) => h.kind)).toEqual(['drop']);
    expect(highlights(d2, { hook: null, drops: [] }, 2)[0].buildStart).toBe(1.4); // from the build section before it
  });
  it('counts down only in the last seconds before a drop', () => {
    expect(dropCountdown(hs, 50)).toBeNull();
    expect(dropCountdown(hs, 60)).toMatchObject({ drop: { time: 73.072 } });
    expect(dropCountdown(hs, 60)!.inSec).toBeCloseTo(13.072, 3);
    expect(dropCountdown(hs, 73.5)).toBeNull(); // the drop has landed; drop 2 is far
    expect(dropCountdown(highlights(displaySections(demo2), demo2, 9), 100)).toBeNull(); // no drop at all
  });
});

describe('quickActions', () => {
  const d = displaySections(demo1);
  it('offers skip intro, the next chorus, the next drop and the hook', () => {
    expect(quickActions(d, demo1, 5).map((a) => a.id)).toEqual(['intro', 'chorus', 'drop', 'hook']);
    // in drop 2: no later drop; the hook (138.5 s) is only 1.5 s away, so it is not offered
    expect(quickActions(d, demo1, 140).map((a) => a.id)).toEqual(['chorus']);
  });
});

describe('labels', () => {
  it('formats clocks and jump labels', () => {
    expect(clock(62.9)).toBe('1:02');
    expect(clock(-3)).toBe('0:00');
    expect(clock(3725)).toBe('1:02:05');
    expect(jumpLabel('Chorus', 62)).toBe('Jump to chorus, 1:02');
    expect(jumpLabel('Chorus 2', 107.4)).toBe('Jump to chorus 2, 1:47');
  });
});

describe('section colours', () => {
  it('paper text on every section tile is at least 7:1', () => {
    for (const [k, s] of Object.entries(SECTION_STYLE)) expect(contrast(PAPER, s.tile), k).toBeGreaterThanOrEqual(7);
  });
  it('tile hover (70 % tile, 30 % black) stays at least 7:1', () => {
    for (const [k, s] of Object.entries(SECTION_STYLE)) expect(contrast(PAPER, mixHex(s.tile, '#000000', 0.7)), k).toBeGreaterThanOrEqual(7);
  });
  it('paper on the night pills is at least 7:1', () => expect(contrast(PAPER, '#0a0826')).toBeGreaterThan(15));
  it('no section colour is green or cyan', () => {
    for (const [k, s] of Object.entries(SECTION_STYLE)) {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(s.fill.slice(i, i + 2), 16));
      expect(g > r && g > b, `${k} is green-dominant`).toBe(false);
    }
  });
  it('mixes like CSS color-mix in srgb', () => {
    expect(mixHex('#ffffff', '#000000', 0.5)).toBe('#808080');
    expect(mixHex('#d9a93c', NIGHT, 1)).toBe('#d9a93c');
  });
});
