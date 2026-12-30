import { describe, expect, it } from 'vitest';
import { barAt, crossing, crossingInto, fadeIn, fadeOut, laterBar, leaveAt, match, startOf, trimFor, type SongMap } from '@/player/drop/plan';
import { createBlend, type BlendHost } from '@/player/drop/blend';
import { createRateOwner } from '@/player/rate';
import { finish } from '@/player/playLog';
import type { Track } from '@/library/model';

/** A song with a steady beat: bar lines from `first` on. */
const song = (bpm: number, drop: number, dur = 200, more: Partial<SongMap> = {}): SongMap => {
  const bar = 240 / bpm, first = drop % bar;
  return { bpm, bpmConf: 0.9, durationSec: dur, downbeats: Array.from({ length: Math.floor((dur - first) / bar) + 1 }, (_, i) => first + i * bar), entry: { time: drop, kind: 'drop', conf: 1 }, ...more };
};

describe('drop mode: where a song starts and ends', () => {
  it('starts on the bar line nearest to 10 s before the drop, leaves N bars after it', () => {
    const m = song(120, 60);
    expect(startOf(m)).toBe(50);
    for (const n of [8, 16, 32]) expect(leaveAt(m, n, 50, 200)).toBe(60 + n * 2);
    expect(crossing(m, 92)).toBe(8);
  });
  it('leaves where the catchy part ends, on the nearest bar line; 16 bars when no end is known', () => {
    const m = song(120, 60), e = { ...m, entry: { ...m.entry, end: 83.2 } };
    expect([leaveAt(e, 'end', 0, 200), leaveAt(m, 'end', 0, 200), leaveAt(e, 8, 0, 200)]).toEqual([84, 92, 76]);
    // Past it: as late as a crossing fits.
    expect(leaveAt(e, 'end', 100, 200)).toBe(leaveAt(e, 8, 100, 200));
  });
  it('the whole part starts with the lines that lead up to it; so many bars do not', () => {
    const m = song(120, 60), e = { ...m, entry: { ...m.entry, end: 84, from: 33 } };
    expect([startOf(e, 'end'), startOf(e, 8), startOf(m, 'end')]).toEqual([32, 50, 50]);
    // Never so close that the crossing runs into the catchy part.
    expect(startOf({ ...e, entry: { ...e.entry, from: 58 } }, 'end')).toBe(50);
  });
  it('the crossing brings the next song in there', async () => {
    const b = song(120, 60), x = world(song(120, 60), { ...b, entry: { ...b.entry, end: 84, from: 32 } });
    (x.w as { bars: number | 'end' }).bars = 'end';
    await x.run(50);
    expect([x.w.swaps, x.w.cur.trackKey]).toEqual([1, 'b']);
    expect(x.w.main.currentTime - (32 + x.w.t - 42)).toBeLessThan(0.3);
    expect(x.blend.info() === null || x.blend.info()!.out === null).toBe(true);
  });
  it('an early drop: from the first bar line with room for the unheard run, else the first one', () => {
    expect(startOf(song(120, 12))).toBe(4);
    expect(startOf(song(120, 6))).toBe(0);
    expect(startOf(null)).toBe(0);
    expect(startOf(song(120, 60, 200, { downbeats: [] }))).toBe(50);
  });
  it('slow bars: early enough that the crossing is over a whole bar before the drop', () => {
    const m = song(108, 60), bar = 240 / 108;
    expect(60 - startOf(m)).toBeGreaterThanOrEqual(8 + bar - 0.06);
    expect(crossing(m, 60)).toBe(8);
  });
  it('a drop that comes too early for a whole crossing gets a shorter one, never under two bars', () => {
    const a = song(120, 60), early = song(120, 12), first = song(120, 6);
    expect(crossingInto(a, 92, song(120, 60), 50, 1)).toBe(8);
    expect(crossingInto(a, 92, early, startOf(early), 1)).toBe(4);
    expect(crossingInto(a, 92, first, startOf(first), 1)).toBe(4);
    expect(crossingInto(a, 92, null, 0, null)).toBe(8);
  });
  it('no drop and no chorus: the whole song, crossing at its end', () => {
    const m = song(120, 0, 200, { entry: { time: 0, kind: 'start', conf: 0 } });
    expect([startOf(m), leaveAt(m, 8, 0, 200)]).toEqual([0, 190]);
  });
  it('a drop near the end, or a listener who went past the bars: as late as a whole crossing fits', () => {
    expect(leaveAt(song(120, 180), 16, 170, 200)).toBe(190);
    expect(leaveAt(song(120, 60), 16, 100, 200)).toBe(190);
    expect(leaveAt(song(120, 60), 16, 195, 200)).toBeNull();
    expect(leaveAt(null, 16, 10, 100)).toBe(94.5);
    expect(leaveAt(null, 16, 98, 100)).toBeNull();
  });
  it('the next bar line when the next song is not ready, never past the end', () => {
    expect(laterBar(song(120, 60), 92, 200)).toBe(94);
    expect(laterBar(song(120, 60), 190, 200)).toBeNull();
  });
  it('tempo: near ones match, double time counts, far ones and guessed beats do not', () => {
    const a = song(120, 60);
    expect(match(a, 92, song(126, 60), 50)).toBeCloseTo(120 / 126, 3);
    expect(match(a, 92, song(62, 60), 50)).toBeCloseTo(120 / 124, 2);
    expect(match(a, 92, song(150, 60), 50)).toBeNull();
    expect(match(a, 92, song(120, 60, 200, { bpmConf: 0.2 }), 50)).toBeNull();
    expect(match(a, 92, null, 0)).toBeNull();
    expect(barAt(a, 0)).toBe(2);
  });
  it('the fades: the new song is there early, never a hole and never more than 2.5 dB on top', () => {
    const i = fadeIn(), o = fadeOut();
    expect([i[0], i[63], o[0]]).toEqual([0, 1, 1]);
    expect(o[63]).toBeCloseTo(0, 6);
    for (let k = 0; k < i.length; k++) (expect(i[k] ** 2 + o[k] ** 2).toBeGreaterThan(0.999), expect(i[k] ** 2 + o[k] ** 2).toBeLessThan(1.78));
  });
  it('four bars, 8 s at most, also when the beat is a guess', () => {
    expect([crossing(song(120, 60), 76), crossing(song(80, 60), 76), crossing(song(120, 60, 200, { bpmConf: 0.1 }), 76), crossing(null, 0)]).toEqual([8, 8, 8, 5]);
    expect(crossing(song(160, 60), 76)).toBeCloseTo(6, 5);
  });
  it('as loud as the song before it, by 4 dB at most, and only when both were really heard', () => {
    const db = (x: number) => 20 * Math.log10(x);
    expect(db(trimFor(0.01, 0.005, null, 30))).toBeCloseTo(3.01, 1);
    expect(db(trimFor(0.1, 0.001, null, 30))).toBeCloseTo(4, 5);
    expect(db(trimFor(0.001, 0.1, null, 30))).toBeCloseTo(-4, 5);
    expect([trimFor(null, 0.1, null, 30), trimFor(0.1, 1e-9, null, 30)]).toEqual([1, 1]);
    // Quiet before its start, 10 dB louder from there on: that is known from its own curve.
    const m = song(120, 40, 200, { curveHz: 1, energy: Array.from({ length: 200 }, (_, i) => (i < 30 ? 0.5 : 0.75)) });
    expect(db(trimFor(0.01, 0.001, m, 30))).toBeCloseTo(0, 5);
    const quiet = song(120, 40, 200, { curveHz: 1, energy: Array.from({ length: 200 }, (_, i) => (i < 30 ? 0 : 0.75)) });
    expect(trimFor(0.01, 0.001, quiet, 30)).toBe(1);
  });
});

/* ---- the crossing, on a made-up clock ---- */
class El {
  currentTime = 0; paused = true; ended = false; seeking = false; readyState = 4; duration = 200; src = '';
  playbackRate = 1; defaultPlaybackRate = 1; preservesPitch = true;
  addEventListener(_: string, f: () => void) { f(); }
  removeEventListener() {}
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  removeAttribute() { this.src = ''; }
  load() { this.currentTime = 0; }
}
function world(a: SongMap | false, b: SongMap | false, opt: { slowOpen?: number; failOpen?: boolean; lag?: number } = {}) {
  const T = (k: string) => ({ trackKey: k, title: k }) as Track, A = T('a'), B = T('b');
  const maps: Record<string, SongMap | false> = { a, b }, asks: string[] = [], revoked: string[] = [], els: El[] = [new El()];
  const w = { t: 0, main: els[0], cur: A as Track, next: B as Track | null, on: true, swaps: 0, bars: 8, asleep: false, speed: 1 };
  let spare: El | null = null;
  const param = () => ({ value: 1, events: [] as string[], cancelScheduledValues() {}, setTargetAtTime(v: number) { this.value = v; }, setValueAtTime(v: number, t: number) { this.value = v; this.line = [[t, v]]; }, linearRampToValueAtTime(v: number, t: number) { this.value = v; this.line.push([t, v]); }, line: [] as [number, number][], setValueCurveAtTime(c: Float32Array) { this.value = c[c.length - 1]; } });
  const decks = new Map<El, Record<'vol' | 'trim' | 'dry' | 'mid' | 'thin', { gain: ReturnType<typeof param> }> & { power(): number }>();
  const deck = (e: El) => decks.get(e) ?? (decks.set(e, { vol: { gain: param() }, trim: { gain: param() }, dry: { gain: param() }, mid: { gain: param() }, thin: { gain: param() }, power: () => (e === els[0] ? 0.02 : 0.01) }), decks.get(e)!);
  const sound = () => ({ on: true, speed: w.speed, keepPitch: w.speed === 1 });
  const main = createRateOwner({ el: () => w.main, sound, log: () => {} }), sp = createRateOwner({ el: () => spare, sound, log: () => {} });
  const host = {
    audio: () => w.main, ctx: () => (w.asleep ? null : { currentTime: w.t }), anyCtx: () => ({ currentTime: w.t }), deck, element: () => (els.push(new El()), els.at(-1)!), on: () => w.on, bars: () => w.bars, current: () => w.cur, duration: () => 200, upcoming: () => w.next,
    map: async (t: Track) => (asks.push(t.trackKey), maps[t.trackKey]),
    open: async (t: Track) => { if (opt.failOpen) throw new Error('gone'); await wait(opt.slowOpen ?? 0); return { url: t.trackKey, revoke: () => void revoked.push(t.trackKey) }; },
    swap(e: El) { const old = w.cur; w.swaps++; w.main = e; w.cur = w.next!; w.next = null; spare = null; main.setNudge(1, ''); main.setMatch(sp.match, ''); main.apply(''); return { url: old.trackKey, revoke: () => void revoked.push(old.trackKey) }; },
    using: (e: El | null) => void (spare = e), main, spare: sp, log: () => {}, now: () => w.t * 1000,
  };
  const blend = createBlend(host as unknown as BlendHost);
  const waits: { at: number; go: () => void }[] = [];
  const wait = (s: number) => (s ? new Promise<void>((go) => waits.push({ at: w.t + s, go })) : Promise.resolve());
  const run = async (sec: number, each?: () => void) => {
    for (let i = 0; i < sec * 10; i++) {
      w.t += 0.1;
      for (const e of els) if (!e.paused) e.currentTime += 0.1 * e.playbackRate;
      for (const x of waits.splice(0)) if (x.at <= w.t) x.go(); else waits.push(x);
      blend.tick();
      for (let k = 0; k < 8; k++) await Promise.resolve();
      each?.();
    }
  };
  w.main.currentTime = startOf(a || null);
  void w.main.play();
  return { w, els, blend, run, asks, maps, T, revoked, deck, main, playing: () => els.filter((e) => !e.paused).length };
}

const whole = (d: Record<'trim' | 'dry' | 'mid' | 'thin', { gain: { value: number } }>) => [d.trim, d.dry, d.mid, d.thin].map((g) => g.gain.value);
describe('drop mode: the crossing', () => {
  it('the old song loses its bass in the first quarter and all but its top by the middle; the new one is whole and as loud', async () => {
    const x = world(song(120, 60), song(90, 40));
    await x.run(27.5);
    const [a, b] = x.els.map((e) => x.deck(e)), t0 = a.dry.gain.line[0][0], at = (l: [number, number][]) => l.map(([t, v]) => [+(t - t0).toFixed(3), +v.toFixed(3)]);
    expect(at(a.dry.gain.line)).toEqual([[0, 1], [2, 0]]);
    expect(at(a.mid.gain.line)).toEqual([[0, 0], [2, 1], [4, 0]]);
    expect(at(a.thin.gain.line)).toEqual([[2, 0], [4, 1.3]]);
    expect(whole(b).slice(1)).toEqual([1, 0, 0]);
    // Half as strong: 3 dB up for the crossing, then back to its own loudness over 8 s.
    expect(at(b.trim.gain.line)).toEqual([[0, 1.414], [8, 1.414], [16, 1]]);
  });
  it('tempos that do not match: the new song still comes in on its own bar line, on ours', async () => {
    const x = world(song(120, 60), song(90, 40)), start = startOf(song(90, 40));
    let off: number | null = null;
    await x.run(30, () => {
      const [a, b] = x.els;
      if (off === null && a.currentTime >= 76 && !b.paused) off = b.currentTime - start - (a.currentTime - 76);
    });
    expect(Math.abs(off!)).toBeLessThan(0.02);
    expect(x.els[1].playbackRate).toBe(1);
  });
  it('the bars agree while both are heard, the player changes in the middle, one song is left, its tempo comes back', async () => {
    const x = world(song(120, 60), song(126, 40)), off: number[] = [];
    await x.run(25.9);
    expect([x.w.swaps, x.blend.info()?.out]).toEqual([0, 76]);
    const [a] = x.els;
    await x.run(8, () => {
      const b = x.els[1];
      if (!a.paused && !b.paused && a.currentTime > 76) {
        const bar = (t: number, start: number, len: number) => (((t - start) / len) % 1 + 1) % 1;
        const d = bar(b.currentTime, 40 % (240 / 126), 240 / 126) - bar(a.currentTime, 0, 2);
        off.push(Math.abs(d - Math.round(d)) * 2000);
      }
    });
    expect(x.w.swaps).toBe(1);
    expect(off.length).toBeGreaterThan(60);
    expect(Math.max(...off)).toBeLessThan(15);
    await x.run(1);
    expect([x.playing(), x.w.main, x.revoked, a.src]).toEqual([1, x.els[1], ['a'], '']);
    expect(x.w.main.playbackRate).toBeLessThan(0.97);
    await x.run(9);
    expect(x.w.main.playbackRate).toBe(1);
    expect(x.deck(x.w.main).vol.gain.value).toBeCloseTo(1, 5);
    expect(whole(x.deck(x.w.main))).toEqual([1, 1, 0, 0]);
  });
  for (const [what, act] of [
    ['a pause', (x: ReturnType<typeof world>) => x.w.main.pause()],
    ['a changed queue', (x: ReturnType<typeof world>) => void (x.w.next = null)],
    ['the switch', (x: ReturnType<typeof world>) => void (x.w.on = false)],
    ['a jump', (x: ReturnType<typeof world>) => x.blend.moved()],
  ] as const)
    for (const at of [24, 28, 32]) {
      it(`${what} ${at === 24 ? 'in the unheard run' : at === 28 ? 'in the first half' : 'in the second half'}: never two songs, full level, own tempo`, async () => {
        const x = world(song(120, 60), song(126, 40));
        await x.run(at);
        expect(x.playing()).toBe(2);
        act(x);
        if (what !== 'a jump') x.blend.tick();
        // (past the middle the next song is the player's: what waits behind it does not matter to the crossing)
        const goesOn = what === 'a changed queue' && at === 32;
        expect(x.playing()).toBe(what === 'a pause' ? 0 : goesOn ? 2 : 1);
        if (goesOn) return;
        const m = x.deck(x.w.main);
        expect([x.w.main.paused, m.vol.gain.value, whole(m)]).toEqual([what === 'a pause', 1, [1, 1, 0, 0]]);
        expect(x.main.match).toBe(1);
      });
    }
  it('a slow file: a bar later, still on a bar line', async () => {
    const x = world(song(120, 60), song(120, 40), { slowOpen: 14 });
    await x.run(27);
    expect([x.w.swaps, x.playing()]).toEqual([0, 1]);
    await x.run(10);
    expect(x.w.swaps).toBe(1);
  });
  it('a file that does not open: our song goes on to its end, asked once', async () => {
    const x = world(song(120, 60), song(120, 40), { failOpen: true });
    await x.run(60);
    expect([x.w.swaps, x.playing(), x.els.length]).toEqual([0, 1, 2]);
  });
  it('too far apart: a crossing without a beat lock, at its own tempo', async () => {
    const x = world(song(120, 60), song(90, 40));
    await x.run(36);
    expect([x.w.swaps, x.playing(), x.w.main.playbackRate]).toEqual([1, 1, 1]);
  });
  it('the sound sleeps in the first half (a call, a locked phone): our song is back at full level', async () => {
    const x = world(song(120, 60), song(126, 40));
    await x.run(28);
    x.w.asleep = true;
    x.blend.tick();
    const m = x.deck(x.w.main);
    expect([x.playing(), m.vol.gain.value, whole(m)]).toEqual([1, 1, [1, 1, 0, 0]]);
  });
  it('two crossings close together: nobody stays at a borrowed tempo', async () => {
    const x = world(song(130, 60), song(120, 40));
    x.maps.c = song(150, 40); // (too far to match)
    await x.run(31);
    expect([x.w.cur.trackKey, x.w.main.playbackRate > 1.05]).toEqual(['b', true]);
    x.w.next = x.T('c');
    await x.run(27);
    expect(x.w.cur.trackKey).toBe('c');
    await x.run(10);
    expect(x.w.main.playbackRate).toBe(1);
  });
  it('while our song still eases back, the next one follows it', async () => {
    const x = world(song(130, 60), song(120, 40));
    x.maps.c = song(120, 40);
    await x.run(31);
    x.w.next = x.T('c');
    const off: number[] = [];
    await x.run(27, () => {
      const b = x.w.main, c = x.els.find((e) => e !== b)!;
      if (x.w.cur.trackKey === 'b' && !c.paused && b.currentTime > 56) off.push(Math.abs(((((c.currentTime - b.currentTime) % 2) + 3) % 2) - 1) * 1000);
    });
    expect(off.length).toBeGreaterThan(10);
    expect(Math.max(...off)).toBeLessThan(15);
  });
  it('the listener’s own speed is on the next song from its first sound', async () => {
    const x = world(song(120, 60), song(90, 40));
    x.w.speed = 1.25;
    x.main.apply('');
    await x.run(19.4);
    expect([x.playing(), x.els[1].playbackRate, x.els[1].preservesPitch]).toEqual([2, 1.25, false]);
  });
  it('a song that cannot be analysed is not asked for again and again, and nothing says it is being found', async () => {
    const x = world(song(120, 60), false);
    await x.run(20);
    expect(x.asks.filter((k) => k === 'b').length).toBeLessThanOrEqual(2);
    const y = world(false, false);
    await y.run(2);
    expect(y.blend.info()?.phase).toBe('waiting');
  });
  it('a rough answer is used, asked for again, and gives way to the better one', async () => {
    const x = world(song(120, 60), song(120, 40, 200, { rough: true }));
    await x.run(1);
    expect(await x.blend.start(x.T('b'))).toBe(30);
    x.maps.b = song(120, 80);
    expect(await x.blend.start(x.T('b'))).toBe(70);
    await x.run(5);
    expect(x.blend.startNow(x.T('b'))).toBe(70);
  });
  it('Repeat one: the start before the drop is known although nothing comes next', async () => {
    const x = world(song(120, 60), song(120, 40));
    x.w.next = null;
    await x.run(1);
    expect(x.blend.startNow(x.w.cur)).toBe(50);
  });
  it('the part that drop mode plays counts as a play', () => {
    const row = { trackKey: 'a', d: 200_000, heard: 29_000, bg: 0 } as never;
    expect([finish(row, 'blended').counted, finish(row, 'blended').skip, finish(row, 'next').counted]).toEqual([true, false, false]);
  });
});
