import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSleep, SONG_FADE, words, type Kept, type Look, type View } from '@/night/sleep';

/** The sleep timer's rules with a made-up player and a clock that runs as fast as wanted (night/sleep.ts). */
const MIN = 60_000;
function night(fade = 120) {
  const w = { playing: true, left: 1000 as number | null, last: false, remote: false, sid: null as string | null, armed: false };
  const log: string[] = [];
  let shown: View | null = null, kept: Kept | null = null;
  const d = {
    now: () => Date.now(), look: (): Look => ({ ...w }), fadeSec: () => fade,
    level: (to: number, sec: number) => void log.push(`level ${+to.toFixed(2)} in ${Math.round(sec * 10) / 10}`),
    stopAfter: (x: string | null) => void (w.armed = x !== null),
    stop: async () => void (log.push(w.remote ? 'to Local' : 'pause'), (w.playing = false), (w.remote = false)),
    keep: (k: Kept | null) => void (kept = k), show: (v: View | null) => void (shown = v), soon: () => void log.push('ten minutes left'), slept: (r: boolean) => void log.push(r ? 'slept, the others go on' : 'slept'),
  };
  const t = createSleep(d);
  /** Seconds go by: the clock ticks every second, the song goes on while it plays. */
  const run = async (sec: number, step = 1, ticks = true) => {
    for (let i = 0; i < sec / step; i++) {
      await vi.advanceTimersByTimeAsync(step * 1000);
      if (w.playing && w.left !== null) w.left = Math.max(0, w.left - step);
      if (ticks) t.tick();
    }
    await vi.advanceTimersByTimeAsync(0);
  };
  return { w, d, log, t, run, view: () => shown, kept: () => kept };
}
beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => void vi.useRealTimers());

describe('minutes', () => {
  it('fade once on the audio clock, then a pause at the minute, and the level is back only with the next Play', async () => {
    const n = night();
    n.t.start({ by: 'time', at: Date.now() + 15 * MIN });
    await n.run(13 * 60 - 1);
    expect(n.log).toEqual(['ten minutes left']);
    expect(words(n.view()!)).toBe('in 3 min');
    await n.run(119);
    expect(n.log.slice(1)).toEqual(['level 0 in 120']); // (one order for the whole way: it goes on while the page's timers sleep)
    expect([n.w.playing, words(n.view()!)]).toEqual([true, 'in less than a minute, getting quieter']);
    await n.run(2);
    expect(n.log.slice(2)).toEqual(['pause', 'slept']);
    expect([n.view(), n.kept()]).toEqual([null, null]);
    await n.run(2);
    expect(n.log).toHaveLength(4); // (an echo of the last song must not be heard at full level)
    n.w.playing = true;
    await n.run(1);
    expect(n.log.slice(4)).toEqual(['level 1 in 0.1']);
    expect(n.t.busy()).toBe(false);
  });
  it('the level comes back without a Play too, when the echo is over', async () => {
    const n = night(30);
    n.t.start({ by: 'time', at: Date.now() + MIN });
    await n.run(70);
    expect(n.log).toEqual(['level 0 in 30', 'pause', 'slept', 'level 1 in 0.1']);
  });
  it('a page that stood still is quiet at once when it comes back late; music paused by hand stays paused', async () => {
    const n = night();
    n.t.start({ by: 'time', at: Date.now() + 15 * MIN });
    await n.run(20 * 60, 20 * 60);
    await vi.advanceTimersByTimeAsync(300);
    expect(n.log).toEqual(['level 0 in 0.3', 'pause', 'slept']);
    const m = night();
    m.t.start({ by: 'time', at: Date.now() + 5 * MIN });
    m.w.playing = false;
    await m.run(6 * 60);
    expect(m.log.filter((x) => x.startsWith('level 0'))).toEqual([]);
    expect(m.view()).toBe(null);
  });
  it('more minutes in the middle of the fade bring the sound back; cancel too, in 2 seconds', async () => {
    const n = night();
    n.t.start({ by: 'time', at: Date.now() + 3 * MIN });
    await n.run(100);
    n.t.add(15);
    expect(n.log).toEqual(['level 0 in 120', 'level 1 in 2']);
    await n.run(14 * 60);
    expect(n.w.playing).toBe(true);
    await n.run(80);
    expect(n.log.at(-1)).toMatch(/^level 0 in/);
    n.t.cancel();
    expect(n.log.at(-1)).toBe('level 1 in 2');
    await n.run(600);
    expect([n.w.playing, n.view()]).toEqual([true, null]);
  });
  it('stop now: quiet in 1.5 s; a new length pressed in that moment wins', async () => {
    const n = night();
    n.t.start({ by: 'time', at: Date.now() + 30 * MIN });
    void n.t.now();
    await vi.advanceTimersByTimeAsync(1500);
    expect(n.log).toEqual(['level 0 in 1.5', 'pause', 'slept']);
    const m = night();
    m.t.start({ by: 'time', at: Date.now() + 30 * MIN });
    void m.t.now();
    await vi.advanceTimersByTimeAsync(500);
    m.t.start({ by: 'time', at: Date.now() + 30 * MIN });
    await vi.advanceTimersByTimeAsync(1500);
    expect(m.log).toEqual(['level 0 in 1.5', 'level 1 in 2']);
    expect(m.w.playing).toBe(true);
  });
  it('the ten minutes are said once, and not when it was set for less', async () => {
    const n = night();
    n.t.start({ by: 'time', at: Date.now() + 10 * MIN });
    await n.run(60);
    expect(n.log).toEqual([]);
    n.t.add(15);
    await n.run(20 * 60);
    expect(n.log.filter((x) => x.startsWith('ten'))).toHaveLength(1);
  });
});

describe('the end of the song, the end of the queue', () => {
  it('on Local the player stops by itself; the last 20 s fade, also after a jump in the song', async () => {
    const n = night();
    n.w.left = 60;
    n.t.start({ by: 'song' });
    expect(n.w.armed).toBe(true);
    await n.run(41);
    expect(n.log).toEqual([`level 0 in ${SONG_FADE}`]);
    n.w.left = 90; // (back in the song)
    await n.run(1);
    expect(n.log.at(-1)).toBe('level 1 in 2');
    n.w.left = 9;
    await n.run(1);
    expect(n.log.at(-1)).toBe('level 0 in 8');
    await n.run(8);
    n.w.armed = n.w.playing = false; // (the player's own stop)
    await n.run(1);
    expect(n.log.slice(3)).toEqual(['pause', 'slept']);
  });
  it('the queue: only its last song fades; a song that is added takes the fade back', async () => {
    const n = night(30);
    n.w.left = 20;
    n.t.start({ by: 'queue' });
    expect(n.log).toEqual([]);
    [n.w.left, n.w.last] = [60, true];
    await n.run(35);
    expect(n.log).toEqual(['level 0 in 30']);
    n.w.last = false;
    await n.run(1);
    expect(n.log.at(-1)).toBe('level 1 in 2');
    expect(n.view()).toMatchObject({ left: null, fading: false });
  });
  it('without music for ten minutes it is forgotten: it would end the first song of tomorrow', async () => {
    const n = night();
    n.t.start({ by: 'song' });
    n.w.playing = false;
    await n.run(9 * 60);
    expect(n.view()).not.toBe(null);
    await n.run(2 * 60);
    expect([n.view(), n.w.armed, n.w.playing]).toEqual([null, false, false]);
    expect(n.log).not.toContain('pause');
  });
});

/** What is really heard: the level on a clock that runs on while the music stands (player/joints.ts createFader). */
function ear(n: ReturnType<typeof night>) {
  let f = { from: 1, to: 1, t0: 0, t1: 0 };
  const at = (t = Date.now()) => (t >= f.t1 ? f.to : f.from + ((f.to - f.from) * (t - f.t0)) / (f.t1 - f.t0));
  n.d.level = (to, sec) => void (f = { from: at(), to, t0: Date.now(), t1: Date.now() + Math.max(10, sec * 1000) });
  return at;
}
describe('the music stands in the middle of the fade', () => {
  it('of a song or the queue, here and on Remote: after Play the rest is as loud as it was, and still ends in silence', async () => {
    for (const [by, want, remote] of [['song', SONG_FADE, false], ['queue', 120, false], ['song', SONG_FADE, true]] as const) {
      const n = night(120), at = ear(n);
      Object.assign(n.w, { left: want, last: true, remote, sid: remote ? 'a' : null });
      n.t.start({ by });
      await n.run(want / 2);
      n.w.playing = false;
      n.t.tick();
      await n.run(180);
      expect(at(), `${by}: paused`).toBeCloseTo(0.5, 1);
      expect([n.view()!.fading, n.kept()!.low]).toEqual([true, true]);
      n.w.playing = true;
      n.t.tick();
      await n.run(1);
      expect(at(), `${by}: plays again`).toBeGreaterThan(0.4);
      await n.run(want / 2 - 3);
      expect(at(), `${by}: near the end`).toBeLessThan(0.15);
      expect(at()).toBeGreaterThan(0);
    }
  });
  it('a jump back inside the fade is loud enough too, and a pause never makes a late fade quieter', async () => {
    const n = night(120), at = ear(n);
    Object.assign(n.w, { left: 120, last: true });
    n.t.start({ by: 'queue' });
    await n.run(110);
    expect(at()).toBeLessThan(0.1);
    n.w.left = 110;
    await n.run(2);
    expect(at()).toBeGreaterThan(0.85);
    const m = night(), is = ear(m);
    m.w.left = 10; // (half of a song's fade is over when it is set)
    m.t.start({ by: 'song' });
    await m.run(2);
    m.w.playing = false;
    m.t.tick();
    await m.run(5);
    expect(is()).toBeCloseTo(0.8, 1);
  });
  it('minutes go on, whether the music plays or not', async () => {
    const n = night(120), at = ear(n);
    n.t.start({ by: 'time', at: Date.now() + 2 * MIN });
    await n.run(30);
    n.w.playing = false;
    await n.run(30);
    n.w.playing = true;
    await n.run(1);
    expect(at()).toBeCloseTo(0.5, 1);
  });
});

describe('in a session, on Remote', () => {
  const remote = (left: number, last = false) => {
    const n = night();
    Object.assign(n.w, { remote: true, sid: 'a', left, last });
    return n;
  };
  it('this device goes to Local at the time; nothing is paused for the others', async () => {
    const n = remote(1000);
    n.t.start({ by: 'time', at: Date.now() + 3 * MIN });
    await n.run(181);
    expect(n.log).toEqual(['level 0 in 120', 'to Local', 'slept, the others go on']);
  });
  it('at the end of the song, before the next one is heard', async () => {
    const n = remote(30);
    n.t.start({ by: 'song' });
    await n.run(29.8, 0.2);
    await vi.advanceTimersByTimeAsync(100);
    expect(n.log[0]).toMatch(/^level 0 in (20|19.8)$/);
    expect(n.log.slice(1)).toEqual(['level 0 in 0.1', 'to Local', 'slept, the others go on']);
  });
  it('somebody skips it, or it repeats and the moment was missed: quiet in 0.3 s', async () => {
    for (const next of [{ sid: 'b', left: 200 }, { sid: 'a', left: 200 }]) {
      const n = remote(30);
      n.t.start({ by: 'song' });
      await n.run(next.sid === 'a' ? 29 : 5);
      Object.assign(n.w, next);
      await n.run(2);
      expect(n.log.slice(-3)).toEqual(['level 0 in 0.3', 'to Local', 'slept, the others go on']);
    }
  });
  it('the queue: songs that change before its last one do not end it', async () => {
    const n = remote(30);
    n.t.start({ by: 'queue' });
    await n.run(5);
    Object.assign(n.w, { sid: 'b', left: 200 });
    await n.run(5);
    expect(n.log).toEqual([]);
    n.w.last = true;
    await n.run(5);
    Object.assign(n.w, { sid: 'c', left: 100, last: false }); // (the next round has begun)
    await n.run(2);
    expect(n.log.at(-2)).toBe('to Local');
  });
});

describe('a reload in the middle', () => {
  it('the time goes on, as quiet as it was', async () => {
    const n = night();
    n.t.start({ by: 'time', at: Date.now() + 3 * MIN });
    await n.run(120);
    const kept = n.kept()!, m = night();
    expect(kept.low).toBe(true);
    m.w.playing = false; // (the page has just come up)
    m.t.goOn(kept);
    expect(m.log).toEqual(['level 0.5 in 0']);
    m.w.playing = true;
    await m.run(1);
    expect(m.log.at(-1)).toBe('level 0 in 59');
    await m.run(60);
    expect(m.log.slice(-2)).toEqual(['pause', 'slept']);
  });
  it('a time that is over, or a song of long ago: nothing starts', () => {
    const n = night();
    n.t.goOn({ end: { by: 'time', at: Date.now() - 1 }, low: true, at: Date.now() - 5 });
    n.t.goOn({ end: { by: 'song' }, low: false, at: Date.now() - 11 * MIN });
    expect([n.t.get(), n.log]).toEqual([null, []]);
    n.t.goOn({ end: { by: 'song' }, low: false, at: Date.now() - MIN });
    expect([n.t.get(), n.w.armed]).toEqual([{ by: 'song' }, true]);
  });
});

it('says the time left in words', () => {
  const at = (left: number) => words({ end: { by: 'time', at: 0 }, left, fading: false });
  expect([at(24 * 60), at(61), at(60), at(90 * 60), at(120 * 60)]).toEqual(['in 24 min', 'in 2 min', 'in less than a minute', 'in 1 h 30 min', 'in 2 h']);
  expect(words({ end: { by: 'song' }, left: 5, fading: true })).toBe('after this song, getting quieter');
});
