import { expect, test, type Browser, type Page } from '@playwright/test';
import { device, join, openPanel, rulesBroken, songs, SRC, start, together, tone } from './helpers';

/** Lighter sound on a slow line (together/light/): two browsers, the owner's line to the guest made slow (bytes/server.ts). */
type Light = { level: number; playing: number; using: Record<string, string>; asks: Record<string, string> };
type Bytes = { stats(): { light: Light; copies: { id: string; is: string; size: number }[] }; setMemberLimit(m: string, bps: number | null): void; fetchStats(id: string): { complete: boolean; size: number } | null };
type Lib = { list(): { rows: { title: string; ms: number; src: { sid: string }[] }[] }; people(): { id: string; me: boolean }[]; play: { play(s: string[], i?: number): Promise<boolean>; state(): { verified: Record<string, string> } }; line(): { position: number; row: { title: string; src: { sid: string }[] } } | null; request(op: string, sec?: number): void; keepCopy(sid: string): Promise<{ blob: Blob }>; shareTracks(t: unknown[]): Promise<{ took: string[] }>; shared(): Map<string, string> };
const light = (p: Page) => p.evaluate(() => (window as unknown as { __jukeboxBytes: Bytes }).__jukeboxBytes.stats().light);
const copies = (p: Page) => p.evaluate(() => (window as unknown as { __jukeboxBytes?: Bytes }).__jukeboxBytes?.stats().copies.map((c) => `${c.id.slice(0, 3)} ${c.is}`) ?? []);
const log = (p: Page) => p.evaluate(() => (window as unknown as { __jukeboxTogether: { debugLog: () => string } }).__jukeboxTogether.debugLog());
const media = (p: Page) =>
  p.evaluate(async (src) => {
    const m = (await import(/* @vite-ignore */ src + 'player/sessionTrack.ts')).getSessionPlayer()?.media();
    const l = (window as unknown as { __jukeboxLibrary: Lib }).__jukeboxLibrary.line();
    return m && l && l.row.src.some((x) => x.sid === m.sid) ? { sid: m.sid as string, t: m.t as number, d: m.duration as number, off: (m.t as number) - l.position, paused: m.paused as boolean, title: l.row.title } : null;
  }, SRC);
/** The name of a Chrome with a window: the app plays Ogg Opus through its exact view (bytes/virtualWebm.ts) only there, not in "HeadlessChrome".
 *  (The file itself, from its start, sounds 6.5 ms early in Chromium.) */
const asChrome = async (b: Browser) => {
  const p = await b.newPage(), ua = await p.evaluate(() => navigator.userAgent);
  await p.close();
  return ua.replace('Headless', '');
};
/** Seconds. Measured here with the ORIGINAL songs: 35 to 86 ms, at most 91; with the copies 60 to 82, at most 91. */
const IN_STEP = 0.12;
/** All of this device's songs into the mix, and the first one plays. */
const shareAll = (p: Page) =>
  p.evaluate(async (src) => {
    const lib = (window as unknown as { __jukeboxLibrary: Lib }).__jukeboxLibrary;
    const all = (await import(/* @vite-ignore */ src + 'library/store.ts')).libraryStore.get().tracks as { title: string }[];
    const r = await lib.shareTracks([...all].sort((a, b) => a.title.localeCompare(b.title)));
    await lib.play.play(r.took);
    return r.took;
  }, SRC);

test('a slow line gets lighter copies from the next song on, in step, and the original when it is kept', async ({ browser }, info) => {
  const h = await device(browser), g = await device(browser, { userAgent: await asChrome(browser) });
  // (the original of these is 44 kB for every second)
  await songs(h.page, ['One', 'Two', 'Three'].map((t, i) => tone(info.outputPath('s'), `${i + 1} ${t}`, 220 + 90 * i, 50)));
  const link = await start(h.page, 'Desk');
  await join(g.page, link, 'Pocket', h.page);
  await expect.poll(() => h.page.evaluate(() => !!(window as unknown as { __jukeboxBytes?: unknown }).__jukeboxBytes)).toBe(true);
  await h.page.evaluate(() => {
    const w = window as unknown as { __jukeboxBytes: Bytes; __jukeboxLibrary: Lib };
    for (const m of w.__jukeboxLibrary.people()) if (!m.me) w.__jukeboxBytes.setMemberLimit(m.id, 40_000);
  });
  const sids = await shareAll(h.page);
  // The first song plays as it is; the line is measured meanwhile, and the next song's copy is made and fetched.
  await expect.poll(async () => (await light(g.page)).level, { timeout: 60_000 }).toBe(64);
  expect((await light(g.page)).playing).toBe(0);
  await expect.poll(async () => (await light(g.page)).using[sids[1]], { timeout: 40_000 }).toBe(`l64-${sids[1]}`);
  expect(await copies(h.page)).toContain('l64 ready');
  await h.page.evaluate(() => (window as unknown as { __jukeboxLibrary: Lib }).__jukeboxLibrary.request('next'));
  await expect.poll(async () => { const m = await media(g.page); return m && m.title === '2 Two' && !m.paused && m.t > 3; }, { timeout: 40_000 }).toBe(true);
  expect((await light(g.page)).playing, (await log(g.page)).split('\n').slice(-60).join('\n')).toBe(64);
  await expect.poll(async () => (await media(h.page))?.d ?? 0).toBeGreaterThan(49);
  const [a, b] = [(await media(h.page))!, (await media(g.page))!];
  expect(Math.abs(a.d - b.d)).toBeLessThan(0.003); // (the same length to a few ms)
  await expect.poll(async () => Math.abs((await media(g.page))!.off), { timeout: 15_000 }).toBeLessThan(IN_STEP);
  // A jump into it lands in the same place.
  await h.page.evaluate(() => (window as unknown as { __jukeboxLibrary: Lib }).__jukeboxLibrary.request('seek', 30));
  await expect.poll(async () => { const m = await media(g.page); return !!m && m.t > 31 && !m.paused && Math.abs(m.off) < IN_STEP; }, { timeout: 30_000 }).toBe(true);
  // The panel says so, quietly, and has the choice.
  await expect(g.page.locator('.pl-basis')).toHaveText(/Lighter sound$/);
  await openPanel(g.page);
  await g.page.locator('.tg-pop').getByText('Session settings').click();
  await expect(g.page.locator('.tg-pop').getByText(/Lighter sound$/)).toBeVisible();
  await g.page.locator('.tg-pop').getByRole('button', { name: 'Sound quality in sessions' }).click();
  await expect(g.page.getByRole('button', { name: 'Auto', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await g.page.waitForTimeout(500);
  await g.page.locator('.ss-quality').scrollIntoViewIfNeeded();
  await g.page.screenshot({ path: info.outputPath('panel.png') });
  await g.page.setViewportSize({ width: 360, height: 740 });
  await g.page.waitForTimeout(700);
  await g.page.locator('.ss-quality').scrollIntoViewIfNeeded();
  await g.page.screenshot({ path: info.outputPath('phone.png') });
  // Keeping the song takes the original.
  await h.page.evaluate(() => { const w = window as unknown as { __jukeboxBytes: Bytes; __jukeboxLibrary: Lib }; for (const m of w.__jukeboxLibrary.people()) if (!m.me) w.__jukeboxBytes.setMemberLimit(m.id, null); });
  const kept = await g.page.evaluate(async (sid) => { const f = await (window as unknown as { __jukeboxLibrary: Lib }).__jukeboxLibrary.keepCopy(sid); return [f.blob.type, f.blob.size]; }, sids[1]);
  expect(kept).toEqual(['audio/wav', 44 + 22_050 * 50 * 2]);
  // The log says why, without a title. The copies go with the session.
  const text = await log(g.page);
  expect(text).toMatch(/light: level \{"from":"original","to":64,"why":"(slow|ran out)"/);
  expect(text).toMatch(/light: song \{"plays":64/);
  expect(text).toMatch(/sw open \{"sid":"view-l"/);
  expect(text.split('\n').filter((l) => l.includes('light:')).join()).not.toMatch(/One|Two|Three/);
  expect([...(await rulesBroken(h.page)), ...(await rulesBroken(g.page))]).toEqual([]);
  expect([...h.errors, ...g.errors]).toEqual([]);
});

test('"Lighter": also on a good line; the owner goes away in the middle and comes back: the song goes on', async ({ browser }, info) => {
  const h = await device(browser), g = await device(browser, { userAgent: await asChrome(browser) });
  await g.page.evaluate(() => localStorage.setItem('clearsky-music-jukebox-session-quality', 'light'));
  await songs(h.page, ['One', 'Two'].map((t, i) => tone(info.outputPath('s'), `${i + 1} ${t}`, 220 + 90 * i, 60)));
  const link = await start(h.page, 'Desk');
  await join(g.page, link, 'Pocket', h.page);
  await h.page.evaluate(() => { const w = window as unknown as { __jukeboxBytes: Bytes; __jukeboxLibrary: Lib }; for (const m of w.__jukeboxLibrary.people()) if (!m.me) w.__jukeboxBytes.setMemberLimit(m.id, 12_000); });
  const sids = await shareAll(h.page);
  await expect.poll(async () => (await light(g.page)).using[sids[1]], { timeout: 40_000 }).toBe(`l64-${sids[1]}`);
  await h.page.evaluate(() => (window as unknown as { __jukeboxLibrary: Lib }).__jukeboxLibrary.request('next'));
  await expect.poll(async () => { const m = await media(g.page); return !!m && m.title === '2 Two' && m.t > 2; }, { timeout: 40_000 }).toBe(true);
  expect((await light(g.page)).playing).toBe(64);
  expect(await g.page.evaluate((id) => (window as unknown as { __jukeboxBytes: Bytes }).__jukeboxBytes.fetchStats(id)?.complete, `l64-${sids[1]}`)).toBe(false);
  await h.page.reload(); // (its copies are gone with the page)
  await expect.poll(async () => (await together(g.page))?.direct, { timeout: 60_000 }).toBe(true);
  await expect.poll(async () => { const m = await media(g.page); return !!m && m.title === '2 Two' && !m.paused && m.t > 20; }, { timeout: 90_000 }).toBe(true);
  expect(g.errors).toEqual([]);
});
