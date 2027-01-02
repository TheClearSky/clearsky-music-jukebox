import { expect, test } from '@playwright/test';
import { speaker } from './speaker';
import { device, join, songs, SRC, start, tone } from './helpers';
import { slowLine } from './line';

test.use({ launchOptions: speaker() });

type Bytes = { stats(): { server: { peers: { sent: number }[] } } };
type Lib = { shareTracks(t: unknown[]): Promise<{ took: string[] }>; play: { play(s: string[]): Promise<boolean> } };
type W = { __jukeboxBytes: Bytes; __jukeboxLibrary: Lib };

/** Songs go first (M16 3.7): a song needs 44 kB/s and the line gives 30, so a voice beside it would only make more gaps. */
test('voice on a slow line: the voices wait for the music, unless the person wants them', async ({ browser }, info) => {
  const line = await slowLine(), h = await device(browser), g = await device(browser);
  try {
    await line.through(h.page, 'host', { kBps: 30 });
    await line.through(g.page, 'guest', { kBps: 3000 });
    await h.page.reload();
    await h.page.waitForSelector('.tg-seal', { timeout: 90_000 });
    await songs(h.page, [tone(info.outputPath('s'), '1 One', 220, 240)]);
    const link = await start(h.page, 'Desk');
    await join(g.page, link, 'Pocket', h.page);
    const card = (p = g.page) => p.getByRole('dialog', { name: 'Voice' });
    for (const d of [h, g]) await d.page.locator('.tk-strip .vx-strip').click();
    await card().getByRole('button', { name: /^Just listen/ }).click();
    await card(h.page).getByRole('button', { name: /^Join and talk/ }).click();
    await expect(card().locator('.vx-p', { hasText: 'Desk' })).toContainText('talking', { timeout: 20_000 });
    await expect.poll(() => h.page.evaluate(() => !!(window as unknown as W).__jukeboxBytes)).toBe(true);
    await h.page.evaluate(async (src) => {
      const lib = (window as unknown as W).__jukeboxLibrary;
      await lib.play.play((await lib.shareTracks((await import(/* @vite-ignore */ src + 'library/store.ts')).libraryStore.get().tracks)).took);
    }, SRC);
    const head = () => g.page.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'together/voice/hub.ts')).voiceHub.get().s?.run?.head() as string, SRC);
    const coming = () => g.page.evaluate(async (src) => JSON.stringify((await import(/* @vite-ignore */ src + 'together/sessionLib.ts')).sessionLib.get()?.coming()), SRC);
    /** Packets of the host's voice in the next two seconds, and the song's kB/s. */
    const flow = async () => {
      const read = () => h.page.evaluate(async (src) => {
        const { live } = await import(/* @vite-ignore */ src + 'together/sessionCore.ts');
        let n = 0;
        for (const pc of Object.values(live.room.mediaRoom?.getPeers() ?? {}) as RTCPeerConnection[]) for (const s of (await pc.getStats()).values() as Iterable<{ type: string; kind?: string; packetsSent: number }>) if (s.type === 'outbound-rtp' && s.kind === 'audio') n += s.packetsSent;
        return [n, (window as unknown as W).__jukeboxBytes.stats().server.peers.reduce((x, p) => x + p.sent, 0), Date.now()];
      }, SRC);
      const a = await read();
      await h.page.waitForTimeout(3000);
      const b = await read();
      return { voice: b[0] - a[0], song: (b[1] - a[1]) / (b[2] - a[2]) };
    };
    const seen: string[] = [];
    await expect.poll(async () => (seen.push(`${await head()} ${await coming()}`), seen.at(-1)), { timeout: 90_000, intervals: [1000] }).toContain('takes none').finally(() => console.log(seen.join('\n')));
    await expect(card()).toContainText('the voices wait for the music');
    await h.page.waitForTimeout(1000);
    const quiet = await flow();
    console.log('voices wait:', quiet);
    expect(quiet.voice).toBeLessThan(3);
    await card().getByRole('button', { name: 'Keep the voices on' }).click();
    await expect.poll(head).toContain('takes low');
    const kept = await flow();
    console.log('voices kept:', kept);
    expect(kept.voice).toBeGreaterThan(10);
    expect([...h.errors, ...g.errors]).toEqual([]);
  } finally {
    await line.end();
  }
});
