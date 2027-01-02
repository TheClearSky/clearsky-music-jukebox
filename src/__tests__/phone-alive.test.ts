import { describe, expect, it } from 'vitest';
import { ALIVE_QUIET_MS, createPhoneAlive, quietWav } from '@/together/phoneAlive';

describe('a phone in a session keeps its sound and its internet with the screen off', () => {
  const setup = (android = true) => {
    const x = { now: 1e6, playing: false, paused: true, plays: 0 };
    const a = createPhoneAlive({ playing: () => x.playing, log: () => {}, android: () => android, now: () => x.now, make: () => ({ play: async () => void ((x.paused = false), x.plays++), pause: () => void (x.paused = true), get paused() { return x.paused; } }) });
    const run = async (s: number) => { for (let i = 0; i < s; i++) (a.check(), await Promise.resolve(), (x.now += 1000)); };
    return { x, a, run };
  };
  it('plays in the gap between two songs and never next to one, ends a while after the music and with the session', async () => {
    const { x, a, run } = setup();
    await run(5);
    expect(x.paused).toBe(true);
    x.playing = true;
    await run(3);
    expect(x.paused).toBe(true);
    x.playing = false;
    await run(20);
    expect(x.paused).toBe(false);
    expect(x.plays).toBe(1);
    await run(ALIVE_QUIET_MS / 1000);
    expect(x.paused).toBe(true);
    x.playing = true;
    await run(6);
    expect(x.paused).toBe(true);
    x.playing = false;
    await run(1);
    expect(x.paused).toBe(false);
    x.paused = true; // (a call came in)
    await run(6);
    expect(x.paused).toBe(false);
    a.end();
    expect(x.paused).toBe(true);
  });
  it('only on an Android phone', async () => {
    const { x, run } = setup(false);
    x.playing = true;
    await run(2);
    x.playing = false;
    await run(10);
    expect(x.plays).toBe(0);
  });
  it('is a sound file of 20 s that nobody hears', () => {
    const v = new DataView(quietWav().buffer);
    expect(v.byteLength).toBe(44 + 20 * 8000 * 2);
    expect(v.getInt16(44, true)).toBe(16);
  });
});
