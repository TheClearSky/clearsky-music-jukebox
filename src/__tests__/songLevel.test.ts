import { afterEach, describe, expect, it } from 'vitest';
import { LEVEL, QUIET_STAGE, songLevel, TO_LUFS } from '@/stage/songLevel';
import { songLoudness } from '@/stage/songLoudness';

/** M22: how many dB a song is lifted for the stage, so a quiet song moves it as a loud one does. */
const DT = 1000 / 60;
/** `s` seconds heard at `lufs`; returns the lift of every frame. */
function play(g: ReturnType<typeof songLevel>, s: number, lufs: number, known: number | null): number[] {
  const out: number[] = [];
  for (let k = 0; k < s * 60; k++) out.push(g.frame(lufs - TO_LUFS, DT, known).boostDb);
  return out;
}
const last = (a: number[]) => a[a.length - 1];

afterEach(() => void (QUIET_STAGE.lift = 1));

describe('the lift', () => {
  it('a song at -9 or louder gets no lift', () => {
    for (const l of [-9, -6, -4]) expect(Math.max(...play(songLevel(), 10, l, l))).toBe(0);
    const g = songLevel();
    play(g, 5, -9, -9);
    play(g, 20, -90, -9); // a pause
    expect(Math.max(...play(g, 5, -9, -9))).toBe(0);
  });
  it('a -35 song gets 26 dB, at once when the stage opens, and never more than 30', () => {
    const lift = play(songLevel(), 10, -35, -35);
    expect(last(lift)).toBeCloseTo(26, 1);
    expect(lift[60]).toBeGreaterThan(20);
    const g = songLevel();
    play(g, 5, -40, -40);
    const all = play(g, 20, -54, -40);
    expect(Math.max(...all)).toBeLessThanOrEqual(LEVEL.maxAll);
    expect(last(all)).toBeCloseTo(LEVEL.maxAll, 1); // (the limit really holds it back: 27 + 4 would be more)
  });
  it('hiss at -70 gets no lift, also after a quiet song', () => {
    expect(Math.max(...play(songLevel(), 10, -70, -35))).toBe(0);
    const g = songLevel();
    play(g, 10, -35, -35);
    expect(last(play(g, 5, -70, -35))).toBe(0);
  });
  it('a passage 20 dB down gets half back, never as loud as the song', () => {
    const g = songLevel();
    play(g, 10, -15, -15);
    const lift = last(play(g, 20, -35, -15));
    expect(lift).toBeCloseTo(6 + (20 - LEVEL.partFree) / 2, 1);
    expect(-35 + lift).toBeLessThan(-15 + 6 - 5);
    expect(g.frame(-35 - TO_LUFS, DT, -15).quiet).toBeGreaterThan(0.5);
  });
  it('without a loudness the guess settles and does not jump by more than 12 dB a second up', () => {
    const g = songLevel();
    const lift = [...play(g, 2, -12, null), ...play(g, 60, -35, null)];
    for (let k = 31; k < lift.length; k++) expect(lift[k] - lift[k - 1]).toBeLessThanOrEqual(12 / 60 + 1e-6);
    expect(last(lift)).toBeGreaterThan(20);
    expect(last(lift)).toBeLessThanOrEqual(LEVEL.maxAll);
    expect(Math.abs(last(lift) - lift[lift.length - 120])).toBeLessThan(0.5); // settled
    expect(last(play(g, 3, -8, null))).toBeLessThan(4); // the loud part comes: the lift is gone within seconds
  });
  it('a new song starts the guess again and glides', () => {
    const g = songLevel();
    const before = last(play(g, 60, -35, null));
    g.reset();
    const after = play(g, 1, -35, null);
    expect(Math.abs(after[0] - before)).toBeLessThan(1);
  });
  it('steady noise gets no lift and no help; the help grows with what is missing', () => {
    const g = songLevel();
    play(g, 5, -35, -35);
    for (let k = 0; k < 300; k++) g.frame(-50 - TO_LUFS, DT, -35, 1);
    expect(g.frame(-50 - TO_LUFS, DT, -35, 1)).toMatchObject({ boostDb: 0, lively: 0 });
    const help = (l: number) => songLevel().frame(l - TO_LUFS, DT, l).lively;
    expect([-5, -9, -12, -15, -35].map(help)).toEqual([0, 0, 0.5, 1, 1]);
  });
  it('one number turns the lift to half or off', () => {
    QUIET_STAGE.lift = 0.5;
    expect(last(play(songLevel(), 10, -35, -35))).toBeCloseTo(13, 1);
    QUIET_STAGE.lift = 0;
    expect(last(play(songLevel(), 10, -35, -35))).toBe(0);
  });
});

describe('the loudness of the playing song', () => {
  function world() {
    let key = '', tell = () => {};
    const found = new Map<string, number>(), waits = new Map<string, { ok(l: number | null): void; no(): void }>();
    const s = songLoudness({
      playing: () => key,
      stored: (k) => new Promise((ok, no) => waits.set(k, { ok, no: () => no(new Error('no storage')) })),
      fresh: (k) => found.get(k) ?? null,
      onFresh: (l) => ((tell = l), () => (tell = () => {})),
    });
    return { s, waits, play: (k: string) => ((key = k), s.get()), find: (k: string, l: number) => (found.set(k, l), tell()) };
  }
  it('comes from storage, and an answer for a song that no longer plays is dropped', async () => {
    const w = world();
    expect(w.play('a')).toEqual({ key: 'a', lufs: null });
    w.play('b');
    w.waits.get('a')!.ok(-20);
    await Promise.resolve();
    expect(w.s.get()).toEqual({ key: 'b', lufs: null });
    w.waits.get('b')!.ok(-31);
    await Promise.resolve();
    expect(w.s.get()).toEqual({ key: 'b', lufs: -31 });
    expect(w.play('c').lufs).toBeNull();
  });
  it('arrives while the song plays; storage that cannot be read = not known', async () => {
    const w = world();
    w.play('a');
    w.waits.get('a')!.no();
    await new Promise((r) => setTimeout(r));
    expect(w.s.get().lufs).toBeNull();
    w.find('other', -12);
    expect(w.s.get().lufs).toBeNull();
    w.find('a', -27);
    expect(w.s.get().lufs).toBe(-27);
    w.s.stop();
  });
});
