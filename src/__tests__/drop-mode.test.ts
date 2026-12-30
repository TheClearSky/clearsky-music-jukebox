import { describe, expect, it } from 'vitest';
import { barAt, crossing, crossingInto, fadeIn, fadeOut, laterBar, leaveAt, match, startOf, type SongMap } from '@/player/drop/plan';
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
  it('an early drop: from the first bar line with room for the unheard run, else the first one', () => {
    expect(startOf(song(120, 12))).toBe(4);
    expect(startOf(song(120, 6))).toBe(0);
    expect(startOf(null)).toBe(0);
    expect(startOf(song(120, 60, 200, { downbeats: [] }))).toBe(50);
  });
  it('slow bars: early enough that the crossing is over a whole bar before the drop', () => {
    const m = song(108, 60), bar = 240 / 108;
    expect(60 - startOf(m)).toBeGreaterThanOrEqual(5 * bar - 0.06);
    expect(crossing(m, 60)).toBeCloseTo(4 * bar, 5);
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
  it('the two fades together keep the power', () => {
    const i = fadeIn(), o = fadeOut();
    for (let k = 0; k < i.length; k++) expect(i[k] ** 2 + o[k] ** 2).toBeCloseTo(1, 5);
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
  const param = () => ({ value: 1, events: [] as string[], cancelScheduledValues() {}, setTargetAtTime(v: number) { this.value = v; }, setValueCurveAtTime(c: Float32Array) { this.value = c[c.length - 1]; } });
  const decks = new Map<El, { vol: { gain: ReturnType<typeof param> }; bass: { gain: ReturnType<typeof param> } }>();
  const deck = (e: El) => decks.get(e) ?? (decks.set(e, { vol: { gain: param() }, bass: { gain: param() } }), decks.get(e)!);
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

describe('drop mode: the crossing', () => {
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
    expect(x.deck(x.w.main).bass.gain.value).toBe(0);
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
        expect([x.w.main.paused, m.vol.gain.value, m.bass.gain.value]).toEqual([what === 'a pause', 1, 0]);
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
    expect([x.playing(), m.vol.gain.value, m.bass.gain.value]).toEqual([1, 1, 0]);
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
