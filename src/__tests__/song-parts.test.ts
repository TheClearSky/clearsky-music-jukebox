import { describe, expect, it } from 'vitest';
import { SECTION_LABELS } from '@/analysis/model';
import { bands, heardPerBar } from '@/analysis/parts/bands';
import type { Candidates } from '@/analysis/parts/candidates';
import { bestOf } from '@/analysis/parts/chooser';
import { BANDS, hear, HEARD, look } from '@/analysis/parts/hearing';
import habits from '@/analysis/parts/habits.json';
import { likeness } from '@/analysis/parts/likeness';
import { LINE } from '@/analysis/parts/net';
import { midLine, songParts } from '@/analysis/parts/parts';
import { bestPath, type Habits } from '@/analysis/parts/path';
import { enoughLines, lyricsPerBar, readLyrics, type TimedLine } from '@/analysis/parts/lyrics';
import { makeTimes, plainTimes } from '@/analysis/parts/times';
import { barInputs } from '@/analysis/catchy/inputs';
import { LibSndSchema } from '@/together/library/protocol';
import { slimAnalysis } from '@/together/library/songInfo';
import { quickParse } from '@/chat/quick';
import { testEars } from './ears';

const n = 60, start = Array.from({ length: n }, (_, i) => i * 2);

describe('the parts of a song', () => {
  it('the catchy part is the passage with the most chance, near choices counted together, however long it is', () => {
    const c = (spans: [number, number][]): Candidates => ({ count: spans.length, from: Int32Array.from(spans, (q) => q[0]), to: Int32Array.from(spans, (q) => q[1]), a: Float64Array.from(spans, (q) => q[0] * 2), b: Float64Array.from(spans, (q) => q[1] * 2), cols: [] });
    // (two that differ by a bar outweigh one that is a little likelier than either)
    expect(bestOf(c([[10, 20], [30, 90], [31, 90]]), Float64Array.of(0.4, 0.35, 0.25), () => 0)).toMatchObject({ from: 30, to: 90 });
    expect(bestOf(c([]), new Float64Array(0), () => 0)).toBeNull();
  });
  it('a catchy part does not end while a line is being sung (reported: "it ends while the singer is still singing")', () => {
    const c: Candidates = { count: 2, from: Int32Array.of(10, 10), to: Int32Array.of(30, 31), a: Float64Array.of(20, 20), b: Float64Array.of(60, 62), cols: [] }, p = Float64Array.of(0.6, 0.4), inside = new Float32Array(1200).fill(-2);
    expect(bestOf(c, p, (t) => midLine(inside, t))!.to).toBe(30);
    inside.fill(2, 560, 612);
    expect(bestOf(c, p, (t) => midLine(inside, t))!.to).toBe(31);
    // Sung without a break: there is an end all the same.
    inside.fill(2);
    expect(bestOf(c, p, (t) => midLine(inside, t))!.to).toBe(30);
    expect(midLine(inside, 119.9)).toBe(0);
  });
  it('the fast multiplication says the same as the plain one, for any size', () => {
    const fast = makeTimes();
    expect(fast).not.toBe(plainTimes);
    for (const [rows, K, O] of [[1, 1, 1], [5, 7, 9], [3, 16, 8], [300, 33, 21]]) {
      const x = Float32Array.from({ length: rows * K }, (_, i) => Math.sin(i * 1.7)), w = Float32Array.from({ length: O * K }, (_, i) => Math.cos(i * 0.9)), b = Float32Array.from({ length: O }, (_, i) => i / 10), p = new Float32Array(rows * O + 2), q = new Float32Array(rows * O + 2);
      plainTimes(x, rows, K, w, O, b, p, 2);
      fast(x, rows, K, w, O, b, q, 2);
      p.forEach((v, i) => expect(Math.abs(v - q[i])).toBeLessThan(1e-4));
    }
  });
  it('a long song is heard in slices, and no seam shows', () => {
    // 50 s: the second slice starts at 20 s. The middle of the song must be heard the same when 20 s are cut off its start (each slice then begins elsewhere).
    const { net, times } = testEars(), rows = 2500, mel = Uint8Array.from({ length: rows * BANDS }, (_, i) => 128 + 60 * Math.sin(i / 700) * Math.cos(i * 0.37)), whole = look(net, mel.subarray(0, 1300 * BANDS), 1300, times), part = look(net, mel.subarray(992 * BANDS, 1300 * BANDS), 308, times), skip = (1000 - 992) / 2;
    for (let i = skip; i < part.n - 4; i++) for (let k = 0; k < part.K; k += 37) expect(Math.abs(part.v[i * part.K + k] - whole.v[(992 / 2 + i) * part.K + k])).toBeLessThan(1e-3);
    const y = hear(net, mel, times);
    expect(y).toHaveLength((rows / 10) * HEARD);
    expect(y.every(Number.isFinite)).toBe(true);
    expect(hear(net, mel.subarray(0, 5 * BANDS), times)).toHaveLength(0);
  }, 60_000);
  it('80 bands of sound: a tone is loudest in its own band, and a bar holds what was heard in it', () => {
    const m = bands(Float32Array.from({ length: 22050 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 1000 * i) / 22050))), row = Array.from(m.subarray(25 * BANDS, 26 * BANDS)), mel = (f: number) => 2595 * Math.log10(1 + f / 700), own = Math.round(((mel(1000) - mel(30)) / (mel(8000) - mel(30))) * 81) - 1;
    expect(m.length / BANDS).toBe(51);
    expect(Math.abs(row.indexOf(Math.max(...row)) - own)).toBeLessThanOrEqual(1);
    const heard = Float32Array.from({ length: 20 * HEARD }, (_, i) => Math.floor(i / HEARD)), b = heardPerBar(heard, [0, 2], 4);
    expect([b[0], b[HEARD]].map((v) => Math.round(v * 10) / 10)).toEqual([4.5, 14.5]);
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
    const ears = testEars();
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647), make = (w: number, f: () => number) => Float64Array.from({ length: n * w }, f);
    for (const f of [rnd, () => 0, () => (rnd() < 0.02 ? NaN : rnd())]) {
      const bars = { chroma: make(48, f), timbre: make(12, f), energy: make(1, () => -20 + 9 * f()), bass: make(1, () => -25 + 9 * f()), high: make(1, () => -30 + 9 * f()) }, base = { start, durationSec: 121, bars, novelty: new Float64Array(n), inside: new Float32Array(1210), heard: Float32Array.from({ length: n * HEARD }, () => rnd() - 0.5) };
      const x = barInputs(bars, { start, durationSec: 121, bpm: 120, barSec: 2, drops: [], sections: [{ start: 0, end: 121, label: 'verse', group: 'A', loud: 0 }] });
      for (const lines of [null, start.slice(0, 30).map((t, i) => ({ t: t * 2, text: i % 6 < 2 ? 'Carry me home tonight' : `Another line about number ${i}` }))]) {
        const p = songParts(ears, { ...base, x, lines, title: 'Carry me' });
        expect(p.words).toBe(!!lines);
        expect([p.sections[0].from, p.sections.at(-1)!.to]).toEqual([0, n]);
        p.sections.forEach((s, i) => (expect(s.from).toBe(i ? p.sections[i - 1].to : 0), expect(s.to > s.from && SECTION_LABELS.includes(s.label)).toBe(true)));
        expect(p.catchy && p.catchy.to > p.catchy.from).toBe(true);
        for (const d of p.drops) expect(d.conf >= 0 && d.conf <= 1).toBe(true);
      }
    }
  }, 60_000);
  it('lyrics: which words come again, the title, and too few lines say nothing', () => {
    const lines = Array.from({ length: 12 }, (_, i) => ({ t: i * 10, text: i % 4 === 0 ? 'Carry me home' : `${'abcdefghijkl'[i].repeat(5)} words ${'mnopqrstuvwx'[i].repeat(7)}` })), read = (l: TimedLine[], t: string) => { const y = readLyrics(l, t); return y && lyricsPerBar(y, start, 120); }, w = read(lines, 'Carry me home (live)')!;
    const at = (bar: number) => Array.from(w.f.slice(bar * 7, bar * 7 + 7));
    // The repeated line: sung here, the same words elsewhere, twice more, the whole title, a line starts, not sung before.
    expect(at(0)).toEqual([1, 1, 1, 0.5, 1, 1, 0]);
    expect(at(20)[6]).toBe(1);
    expect(at(5)[3]).toBe(0);
    expect(w.like[0 * n + 20]).toBe(1);
    expect(enoughLines(lines.slice(0, 5))).toBe(false);
    expect(read(lines.slice(0, 5), 'x')).toBeNull();
    // (empty lines are pauses, not lines)
    expect(enoughLines(lines.map((l, i) => (i > 4 ? { ...l, text: '' } : l)))).toBe(false);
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
