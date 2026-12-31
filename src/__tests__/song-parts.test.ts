import { describe, expect, it } from 'vitest';
import { SECTION_LABELS } from '@/analysis/model';
import { chooseParts } from '@/analysis/parts/choose';
import habits from '@/analysis/parts/habits.json';
import { likeness } from '@/analysis/parts/likeness';
import { CATCHY, CATCHY_END, HOOK, LINE, OUTS } from '@/analysis/parts/net';
import { songParts } from '@/analysis/parts/parts';
import { bestPath, type Habits } from '@/analysis/parts/path';
import { enoughLines, wordInputs } from '@/analysis/parts/words';
import { barInputs } from '@/analysis/catchy/inputs';
import { LibSndSchema } from '@/together/library/protocol';
import { slimAnalysis } from '@/together/library/songInfo';
import { quickParse } from '@/chat/quick';

const n = 60, start = Array.from({ length: n }, (_, i) => i * 2);
/** 60 bars of 2 s where the network says nothing, but for what `say` adds. */
const answer = (say: [bar: number, what: number, much: number][]) => {
  const z = new Float32Array(n * OUTS).fill(-4);
  for (const [b, q, v] of say) z[b * OUTS + q] = v;
  return z;
};

describe('the parts of a song', () => {
  it('a catchy part does not end while a line is being sung (reported: "it ends while the singer is still singing")', () => {
    const z = answer([[20, CATCHY, 6], [32, CATCHY_END, 1], [34, CATCHY_END, 0.6], [22, HOOK, 5]]);
    expect(chooseParts(z, start, () => false)).toEqual({ from: 20, to: 32, hook: 22 });
    expect(chooseParts(z, start, (b) => b === 32)!.to).toBe(34);
    // Sung without a break: there is an end all the same.
    expect(chooseParts(z, start, () => true)!.to).toBe(32);
    expect(chooseParts(z.slice(0, OUTS * 3), start.slice(0, 3), () => false)).toBeNull();
  });
  it('sections cover the song without a gap, change where a line is heard, and keep the name that most bars say', () => {
    const v = new Float64Array(n * 6);
    for (let i = 0; i < n; i++) {
      const name = i < 4 ? 0 : i < 20 ? 4 : i < 32 ? 3 : i < 48 ? 4 : 3;
      for (let q = 0; q < 5; q++) v[i * 6 + q] = q === name ? -0.1 : -3;
      v[i * 6 + LINE] = [4, 20, 32, 48].includes(i) ? 3 : -5;
    }
    expect(bestPath(v, start, habits as unknown as Habits)).toEqual([[0, 4, 0], [4, 20, 4], [20, 32, 3], [32, 48, 4], [48, 60, 3]].map(([from, to, name]) => ({ from, to, name })));
  });
  it('any sound gives sound parts: noise, silence, with lyrics and without', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647), make = (w: number, f: () => number) => Float64Array.from({ length: n * w }, f);
    for (const f of [rnd, () => 0, () => (rnd() < 0.02 ? NaN : rnd())]) {
      const bars = { chroma: make(48, f), timbre: make(12, f), energy: make(1, () => -20 + 9 * f()), bass: make(1, () => -25 + 9 * f()), high: make(1, () => -30 + 9 * f()) }, base = { start, durationSec: 121, bars, novelty: new Float64Array(n), inside: new Float32Array(1210) };
      const x = barInputs(bars, { start, durationSec: 121, bpm: 120, barSec: 2, drops: [], sections: [{ start: 0, end: 121, label: 'verse', group: 'A', loud: 0 }] });
      for (const lines of [null, start.slice(0, 30).map((t, i) => ({ t: t * 2, text: i % 6 < 2 ? 'Carry me home tonight' : `Another line about number ${i}` }))]) {
        const p = songParts({ ...base, x, lines, title: 'Carry me' });
        expect(p.words).toBe(!!lines);
        expect([p.sections[0].from, p.sections.at(-1)!.to]).toEqual([0, n]);
        p.sections.forEach((s, i) => (expect(s.from).toBe(i ? p.sections[i - 1].to : 0), expect(s.to > s.from && SECTION_LABELS.includes(s.label)).toBe(true)));
        expect(p.catchy && p.catchy.to > p.catchy.from).toBe(true);
        for (const d of p.drops) expect(d.conf >= 0 && d.conf <= 1).toBe(true);
      }
    }
  });
  it('lyrics: which words come again, the title, and too few lines say nothing', () => {
    const lines = Array.from({ length: 12 }, (_, i) => ({ t: i * 10, text: i % 4 === 0 ? 'Carry me home' : `Verse words ${'abcdefghijkl'[i].repeat(5)}` })), w = wordInputs(lines, 'Carry me home (live)', start, 120)!;
    const at = (bar: number) => Array.from(w.f.slice(bar * 7, bar * 7 + 7));
    // The repeated line: sung here, the same words elsewhere, twice more, the whole title, a line starts, not sung before.
    expect(at(0)).toEqual([1, 1, 1, 0.5, 1, 1, 0]);
    expect(at(20)[6]).toBe(1);
    expect(at(5)[3]).toBe(0);
    expect(w.like[0 * n + 20]).toBe(1);
    expect(enoughLines(lines.slice(0, 7))).toBe(false);
    expect(wordInputs(lines.slice(0, 7), 'x', start, 120)).toBeNull();
    // (empty lines are pauses, not lines)
    expect(enoughLines(lines.map((l, i) => (i > 5 ? { ...l, text: '' } : l)))).toBe(false);
  });
  it('how alike bars are: a bar and its copy are the same, also two semitones up', () => {
    const chroma = new Float64Array(3 * 48), timbre = Float64Array.from({ length: 36 }, (_, i) => (i < 12 ? i : i < 24 ? i : -i));
    for (const [bar, note] of [[0, 3], [1, 5], [2, 9]]) for (let q = 0; q < 4; q++) chroma[bar * 48 + q * 12 + note] = 1;
    const l = likeness({ chroma, timbre }, 3);
    expect(l.harmony[1]).toBeCloseTo(1, 4);
    expect(l.harmony[2]).toBeCloseTo(0, 4);
  });
  it('a newer name travels so that an older version still takes the answer', () => {
    const s = (label: 'instrumental' | 'prechorus' | 'verse', at: number) => ({ start: at, end: at + 10, label, group: 'A', loud: -1 });
    const a = slimAnalysis({ durationSec: 30, bpm: 100, sections: [s('verse', 0), s('instrumental', 10), s('prechorus', 20)], hook: null, drops: [], chorusEntry: null, entry: { time: 0, kind: 'start', conf: 0 } } as never);
    expect(a.sections.map((x) => [x.label, x.as])).toEqual([['verse', undefined], ['bridge', 'instrumental'], ['build', 'prechorus']]);
    const sent = JSON.parse(JSON.stringify({ t: 'iv', v: 1, of: 'a'.repeat(12), a })), got = LibSndSchema.safeParse(sent);
    expect(got.success && got.data.t === 'iv' && got.data.a!.sections[1].as).toBe('instrumental');
    // A name from a later version is not a reason to refuse it.
    sent.a.sections[1].as = 'interlude';
    expect(LibSndSchema.safeParse(sent).success).toBe(true);
  });
  it('the chat goes to the new parts by name, and "instrumental" songs are still songs', () => {
    const to = (t: string) => quickParse(t)?.calls[0]?.args;
    expect([to('go to the pre-chorus'), to('skip to the instrumental'), to('jump to the chorus')]).toEqual([{ section: 'prechorus' }, { section: 'instrumental' }, { section: 'chorus' }]);
    expect(to('go to an instrumental playlist')).not.toEqual({ section: 'instrumental' });
  });
});
