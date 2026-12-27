import { expect, test, type Page } from '@playwright/test';
import { join as joinPath } from 'node:path';
import { SRC, device, join, playing, songs, start, tone, type Device, row } from './helpers';

/* The remote queue has what the local one has: the next round, Clear, Undo, Save, and a search over all of it. */
const DIR = joinPath(import.meta.dirname, '.out', 'tones');
const shot = (p: Page, n: string) => p.screenshot({ path: joinPath(import.meta.dirname, '.out', `rq-${n}.png`) });
const TITLES = ['Dry Lantern', 'Moth Lantern', 'Salt Wire', 'Tin Harbour'];
let host: Device, guest: Device;
test.afterEach(async () => {
  expect(host?.errors ?? []).toEqual([]);
  expect(guest?.errors ?? []).toEqual([]);
  await host?.page.context().close();
  await guest?.page.context().close();
});
type W = { __jukeboxLibrary: { shareTracks(t: unknown[]): Promise<{ took: string[] }>; play: { play(s: string[]): Promise<boolean> }; editQueue(op: string, s: string[]): boolean; queue(): { next: { ti: string; h?: true }[] } | null } };
const waiting = (p: Page) => p.evaluate(() => ((window as unknown as W).__jukeboxLibrary.queue()?.next ?? []).map((x) => `${x.h ? '*' : ''}${x.ti}`));

test('the remote queue: the next round, Clear and Undo, Save as a playlist; keys a guest may not use are dim', async ({ browser }) => {
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  await songs(H, TITLES.map((t, i) => tone(DIR, t, 300 + i * 60, 90)));
  await join(G, await start(H, 'Desk'), 'Pocket', H);
  const sids = await H.evaluate(async (src) => {
    const st = (await import(/* @vite-ignore */ src + 'library/store.ts')).libraryStore.get();
    return (await (window as unknown as W).__jukeboxLibrary.shareTracks(st.tracks)).took;
  }, SRC);
  await H.evaluate((x) => (window as unknown as W).__jukeboxLibrary.play.play(x), sids);
  await expect.poll(async () => (await waiting(G)).length, { timeout: 15_000 }).toBe(3);
  await expect.poll(() => playing(G), { timeout: 20_000 }).toBe(true);

  // The next round, on both devices.
  for (const P of [H, G]) {
    await P.locator('.pb-fan-btn').click();
    await expect(P.getByRole('list', { name: 'The next round' }).locator('li')).toHaveCount(4);
  }
  await H.waitForTimeout(400);
  await shot(H, 'host');

  // Clear on Play next, and Undo.
  const at = (await waiting(H)).map((x) => x.replace('*', ''));
  await H.evaluate((s) => (window as unknown as W).__jukeboxLibrary.editQueue('next', [s]), sids[TITLES.indexOf(at[2])]);
  await expect.poll(() => waiting(H)).toEqual([`*${at[2]}`, at[0], at[1]]);
  const card = H.locator('.pb-qcard');
  await card.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect.poll(() => waiting(G)).toEqual([at[0], at[1]]);
  await H.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => waiting(G), { timeout: 15_000 }).toEqual([`*${at[2]}`, at[0], at[1]]);

  // The guest keeps the whole queue as a playlist, with songs it does not have.
  await G.locator('.pb-qcard').getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => G.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'collections/collections.ts')).collections().get().playlists.map((p: { items: string[] }) => p.items.length), SRC)).toEqual([4]);

  // Not allowed: the keys are dim, and one still answers.
  await H.evaluate(async (src) => void (await import(/* @vite-ignore */ src + 'together/hostRules.ts')).hostRules.setPreset('listen'), SRC);
  const next = G.locator('.pb .pb-transport button[aria-label="Next"]');
  await expect(next).toHaveClass(/is-dim/, { timeout: 10_000 });
  await expect(G.locator('.pb .px-play').filter({ visible: true }).first()).toHaveClass(/is-dim/);
  await shot(G, 'guest-dim');
  await G.keyboard.press('Escape'); // (the queue lies over the bar)
  await expect(G.locator('.pb-qcard')).toHaveCount(0);
  await next.click({ timeout: 5000 });
  await expect(G.getByText(/hasn’t allowed/).first()).toBeVisible();

  // Suggest: a guest adds songs of the mix, not its own ones. The keys on its own songs say so.
  await songs(G, [tone(DIR, 'Own Song', 700, 30)]);
  await G.locator('.mx-sw button', { hasText: 'Remote' }).filter({ visible: true }).first().click();
  await G.evaluate(() => void (location.hash = '#/songs')); // (Remote opens the mix)
  const end = row(G, 'Own Song').getByRole('button', { name: /^Add to end/ });
  await H.evaluate(async (src) => void (await import(/* @vite-ignore */ src + 'together/hostRules.ts')).hostRules.setPreset('all'), SRC);
  await row(G, 'Own Song').hover();
  await expect(end).not.toHaveClass(/is-dim/, { timeout: 10_000 });
  await H.evaluate(async (src) => void (await import(/* @vite-ignore */ src + 'together/hostRules.ts')).hostRules.setPreset('suggest'), SRC);
  await expect(end).toHaveClass(/is-dim/, { timeout: 10_000 });
  await shot(G, 'guest-suggest');
  await G.locator('.mx-sw button', { hasText: 'Local' }).filter({ visible: true }).first().click();
  await G.evaluate(() => void (location.hash = '#/songs'));
  await expect(row(G, 'Own Song').getByRole('button', { name: /^Add to remote/ })).toHaveClass(/is-dim/);
  await expect(G.getByRole('button', { name: 'Add all to remote' }).filter({ visible: true }).first()).toHaveClass(/is-dim/);
});
