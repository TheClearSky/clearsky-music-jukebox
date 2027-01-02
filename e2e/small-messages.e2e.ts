import { expect, test } from '@playwright/test';
import { device, join, rulesBroken, songs, SRC, start, tone } from './helpers';
import { slowLine } from './line';

type Bytes = { rtt(member: string, n?: number, gapMs?: number): Promise<number[]>; stats(): { server: { peers: { key: string; sent: number }[] } } };
type Lib = { people(): { id: string; me: boolean }[]; shareTracks(t: unknown[]): Promise<{ took: string[] }>; play: { play(s: string[]): Promise<boolean> } };
type W = { __jukeboxBytes: Bytes; __jukeboxLibrary: Lib };

/** 2027-01-02: a chat line, a reaction, the clock's question: each waited 1.5 to 4 s behind the song on an uplink of 40 kB/s. */
test('small messages are quick while the host sends a song over a slow line', async ({ browser }, info) => {
  const line = await slowLine(), h = await device(browser), g = await device(browser);
  try {
    await line.through(h.page, 'host', { kBps: 40 });
    await line.through(g.page, 'guest', { kBps: 3000 });
    await h.page.reload();
    await h.page.waitForSelector('.tg-seal', { timeout: 90_000 });
    await songs(h.page, [tone(info.outputPath('s'), '1 One', 220, 90)]); // (44 kB for every second: the line is full all the time)
    const link = await start(h.page, 'Desk');
    await join(g.page, link, 'Pocket', h.page);
    await expect.poll(() => h.page.evaluate(() => !!(window as unknown as W).__jukeboxBytes)).toBe(true);
    await h.page.evaluate(async (src) => {
      const lib = (window as unknown as W).__jukeboxLibrary;
      await lib.play.play((await lib.shareTracks((await import(/* @vite-ignore */ src + 'library/store.ts')).libraryStore.get().tracks)).took);
    }, SRC);
    const sent = () => h.page.evaluate(() => (window as unknown as W).__jukeboxBytes.stats().server.peers.reduce((n, p) => n + p.sent, 0));
    await expect.poll(sent, { timeout: 30_000 }).toBeGreaterThan(150_000);
    const from = [await sent(), Date.now()];
    // (there and back: the way back is free)
    const ms = await h.page.evaluate(() => { const w = window as unknown as W; return w.__jukeboxBytes.rtt(w.__jukeboxLibrary.people().find((m) => !m.me)!.id, 24, 400); });
    const rate = ((await sent()) - from[0]) / (Date.now() - from[1]);
    ms.sort((a, b) => a - b);
    console.log(`small messages: middle ${ms[ms.length >> 1]} ms, most ${ms.at(-1)} ms, ${ms.length} of 24; song ${rate.toFixed(1)} kB/s`);
    expect(ms.length).toBeGreaterThan(20);
    expect(ms[ms.length >> 1]).toBeLessThan(1000);
    expect(rate).toBeGreaterThan(18); // (the song still goes out; 31 to 34 on a quiet PC)
    for (const d of [h, g]) expect(await rulesBroken(d.page)).toEqual([]);
    expect([...h.errors, ...g.errors]).toEqual([]);
  } finally {
    await line.end();
  }
});
