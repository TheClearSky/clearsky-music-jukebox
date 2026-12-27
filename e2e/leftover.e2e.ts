import { expect, test, type Page } from '@playwright/test';
import { join as joinPath } from 'node:path';
import { SRC, device, join, playing, row, songs, start, together, tone, type Device } from './helpers';

/* What stays after a session: its queue (Queue history), the songs that arrived, and playlists with songs that are not here. */
const DIR = joinPath(import.meta.dirname, '.out', 'tones');
const shot = (p: Page, n: string) => p.screenshot({ path: joinPath(import.meta.dirname, '.out', `left-${n}.png`) });
const TITLES = ['Dry Lantern', 'Moth Lantern', 'Salt Wire', 'Tin Harbour']; // (in the library's order)
let host: Device, guest: Device;
test.afterEach(async () => {
  expect(host?.errors ?? []).toEqual([]);
  expect(guest?.errors ?? []).toEqual([]);
  await host?.page.context().close();
  await guest?.page.context().close();
});
type W = { __jukeboxLibrary: { shareTracks(t: unknown[]): Promise<{ took: string[] }>; play: { play(s: string[]): Promise<boolean> }; list(): { rows: unknown[] } }; __jukeboxBytes: { fetchStats(s: string): { complete: boolean } | null } };
const share = (p: Page): Promise<string[]> =>
  p.evaluate(async (src) => {
    const st = (await import(/* @vite-ignore */ src + 'library/store.ts')).libraryStore.get();
    return (await (window as unknown as W).__jukeboxLibrary.shareTracks(st.tracks)).took;
  }, SRC);
const play = (p: Page, sids: string[]) => p.evaluate((x) => (window as unknown as W).__jukeboxLibrary.play.play(x), sids);
const mine = (p: Page): Promise<string[]> => p.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'library/store.ts')).libraryStore.get().tracks.map((t: { title: string }) => t.title).sort(), SRC);
const tab = (p: Page, name: RegExp) => p.locator('nav button, [role=tab]', { hasText: name }).filter({ visible: true }).first().click();
const key = (p: Page, name: RegExp) => p.getByRole('button', { name }).filter({ visible: true }).first();
const ask = (p: Page) => p.getByRole('alertdialog', { name: 'Keep listening here?' });

test('a session ends: the queue goes on here with the songs that came, the rest is a list to get later', async ({ browser }) => {
  test.setTimeout(300_000); // (two sessions)
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  await Promise.all([songs(H, TITLES.map((t, i) => tone(DIR, t, 300 + i * 60, 90))), songs(G, [tone(DIR, 'Low Orbit', 550)])]);
  await join(G, await start(H, 'Desk'), 'Pocket', H);
  const sids = await share(H);
  await play(H, sids);
  await expect.poll(() => G.evaluate((s) => !!(window as unknown as W).__jukeboxBytes.fetchStats(s)?.complete, sids[0]), { timeout: 60_000 }).toBe(true);
  await expect.poll(() => playing(G), { timeout: 20_000 }).toBe(true);
  await G.waitForTimeout(4000); // (the queue is written down every few seconds)

  // The host stops: both are asked.
  await H.evaluate(async (src) => void (await import(/* @vite-ignore */ src + 'together/session.ts')).endSession(), SRC);
  await expect(ask(G)).toBeVisible({ timeout: 20_000 });
  await expect(ask(H)).toContainText('All 4 songs in the queue can go on here');
  await expect(ask(G)).toContainText(/[123] of the 4 songs in the queue can go on here/);
  const came = Number(/(\d) of the 4/.exec(await ask(G).innerText())![1]);
  await shot(G, 'ask');

  // The guest goes on: the same song, playing, from this device's own library now.
  await ask(G).getByRole('button', { name: 'Continue here' }).click();
  await expect.poll(async () => (await mine(G)).length, { timeout: 30_000 }).toBe(1 + came);
  await expect(G.locator('.pb .pb-title').first()).toContainText('Dry Lantern', { timeout: 20_000 });
  await expect.poll(() => playing(G), { timeout: 20_000 }).toBe(true);
  expect(await G.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'player/player.ts')).player.ownQueue().items.length, SRC)).toBe(came);
  expect((await together(G))?.role).toBe('none');
  // (nothing of the session stays behind besides the songs that were kept)
  await expect.poll(() => G.evaluate(async () => { const out: string[] = []; for await (const k of ((await navigator.storage.getDirectory()) as unknown as { keys(): AsyncIterable<string> }).keys()) out.push(k); return out.sort(); })).toEqual(['Test songs', 'jb-kept-songs']);

  // The host keeps it as a playlist.
  await ask(H).getByRole('button', { name: 'Save as a playlist' }).click();
  await tab(H, /^Playlists/);
  await expect(H.locator('section[aria-label="Saved playlists"]')).toContainText('Remote mix with Pocket');

  // The guest's queue history: every song of the session, the missing ones named.
  await tab(G, /^Playlists/);
  const old = G.locator('section[aria-label="Queue history"]');
  await expect(old).toContainText('Remote mix with Desk');
  await expect(old).toContainText(`4 songs · ${4 - came} unavailable`);
  await shot(G, 'history');
  await old.getByRole('button', { name: /^Open Remote mix with Desk/ }).click();
  const gone = G.locator('.px-row.is-gone').filter({ visible: true });
  await expect(gone).toHaveCount(4 - came);
  await expect(row(G, 'Tin Harbour')).toContainText('Unavailable');
  await shot(G, 'list');
  await G.setViewportSize({ width: 360, height: 740 });
  await G.waitForTimeout(500);
  await shot(G, 'list-phone');
  await G.setViewportSize({ width: 1280, height: 720 });
  // Hide and show, remove and bring back.
  await key(G, /^Hide unavailable/).click();
  await expect(gone).toHaveCount(0);
  await key(G, /^Show \d unavailable/).click();
  await expect(gone).toHaveCount(4 - came);
  await key(G, /^Remove \d unavailable/).click();
  await expect(gone).toHaveCount(0);
  await key(G, /^Undo/).click();
  await expect(gone).toHaveCount(4 - came);
  // Kept as a playlist, with them.
  await key(G, /^Save$/).click();
  await expect.poll(() => G.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'collections/collections.ts')).collections().get().playlists.map((p: { name: string; items: string[] }) => `${p.name}: ${p.items.length}`), SRC)).toEqual(['Remote mix with Desk: 4']);

  // Together again: what is missing comes with one press.
  await join(G, await start(H, 'Desk'), 'Pocket', H);
  await share(H);
  await tab(G, /^Playlists/);
  await G.locator('section[aria-label="Saved playlists"]').getByRole('button', { name: /^Open Remote mix with Desk/ }).click();
  const get = key(G, /^Download \d/);
  await expect(get).toBeVisible({ timeout: 20_000 });
  await expect(gone.getByRole('button', { name: /^Download/ })).toHaveCount(4 - came);
  await shot(G, 'get');
  await get.click();
  await expect.poll(async () => (await mine(G)).length, { timeout: 90_000 }).toBe(5);
  await expect(gone).toHaveCount(0);
  await expect(key(G, /^Hide unavailable/)).toHaveCount(0);
  await row(G, 'Tin Harbour').click();
});

test('a queue that another list replaces is in the history, and goes on where it was', async ({ browser }) => {
  host = await device(browser);
  guest = { page: host.page, errors: [] };
  const p = host.page;
  await songs(p, TITLES.map((t, i) => tone(DIR, t, 300 + i * 60, 90)));
  await row(p, 'Moth Lantern').click();
  await expect.poll(() => playing(p)).toBe(true);
  await p.evaluate(async (src) => {
    const { player } = await import(/* @vite-ignore */ src + 'player/player.ts');
    const { libraryStore } = await import(/* @vite-ignore */ src + 'library/store.ts');
    const { trackId } = await import(/* @vite-ignore */ src + 'library/search.ts');
    const two = libraryStore.get().tracks.slice(0, 2).map(trackId);
    await player.playAll(two, false, 'songs', { label: 'Another list' });
  }, SRC);
  await tab(p, /^Playlists/);
  const old = p.locator('section[aria-label="Queue history"]');
  await expect(old).toContainText('All songs');
  await old.getByRole('button', { name: /^Open All songs/ }).click();
  await p.getByRole('button', { name: 'Go on where it was' }).filter({ visible: true }).click();
  await expect(p.locator('.pb .pb-title').first()).toContainText('Moth Lantern');
  await p.reload({ waitUntil: 'domcontentloaded' });
  await expect.poll(() => p.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'collections/queueHistory.ts')).queueHistory().get().list.length, SRC), { timeout: 60_000 }).toBeGreaterThan(0);
});
