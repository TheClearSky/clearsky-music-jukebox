import { expect, test, type Page } from '@playwright/test';
import { join as joinPath } from 'node:path';
import { songs, tone } from './helpers';

/** Back (a phone's key or swipe) closes what is open and goes back a page; it leaves the site only when pressed twice with nothing open. */
const DIR = joinPath(import.meta.dirname, '.out', 'tones');
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const START = 'data:text/html,<title>before</title>before';
const back = async (p: Page) => {
  await p.evaluate(() => history.back());
  await p.waitForTimeout(450);
};
const onSite = (p: Page) => p.url().includes('/clearsky-music-jukebox/');
const tab = (p: Page) => p.locator('.va-tab[aria-current=true]').first().innerText();

test('Back closes popovers and pages one at a time, and never leaves while something is open', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(START);
  await page.goto('#/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.tg-seal', { timeout: 90_000 });
  await songs(page, [tone(DIR, 'Tin Harbour', 330), tone(DIR, 'Salt Wire', 440)]);

  await page.locator('.px-row').first().tap(); // (the bar's ⋯ key comes with a song)
  await page.waitForSelector('.ph-dots');

  // Popovers, each opened from the page and closed by Back.
  const pops: [string, () => Promise<unknown>, string][] = [
    ['Listen together', () => page.locator('.tg-seal').tap(), '.tg-pop:not(.is-leaving)'],
    ['the song menu', () => page.locator('.px-row').first().getByRole('button', { name: /^More for/ }).tap(), '.px-menu'],
    ['the bar’s ⋯ menu', () => page.locator('.ph-dots').tap(), '.ph-menu'],
    ['Queue', async () => (await page.locator('.ph-dots').tap(), await page.locator('.ph-menu').getByText('Queue', { exact: false }).first().tap()), '.pb-qcard'],
    ['the filters', async () => (await page.locator('.ph-fkey').first().tap(), await page.locator('.ph-menu').getByText('All filters', { exact: false }).first().tap()), '.fx-sheet'],
  ];
  for (const [name, open, sel] of pops) {
    await open();
    await expect(page.locator(sel).first(), `${name} opens`).toBeVisible();
    await page.waitForTimeout(300);
    await back(page);
    expect(onSite(page), `${name}: still here`).toBe(true);
    await expect(page.locator(sel).filter({ visible: true }), `${name} closed`).toHaveCount(0);
  }

  // Closed by its own key: the entry it made is gone too, so one Back still goes one page back.
  await page.locator('.va-tab', { hasText: 'Artists' }).tap();
  await expect.poll(() => tab(page)).toMatch(/Artists/i);
  await page.locator('.tg-seal').tap();
  await page.locator('.tg-pop .tg-pop-h .px-ibtn').tap();
  await page.waitForTimeout(500);
  await back(page);
  expect(await tab(page)).toMatch(/Songs/i);

  // Two deep: the song menu's dialog over an open artist.
  await page.locator('.va-tab', { hasText: 'Artists' }).tap();
  await page.locator('.va-card').first().tap();
  await page.waitForTimeout(400);
  const deep = await page.locator('h1').filter({ visible: true }).first().innerText();
  await back(page);
  expect(await tab(page)).toMatch(/Artists/i);
  expect(await page.locator('h1').filter({ visible: true }).first().innerText()).not.toBe(deep);
  await back(page);
  expect(await tab(page)).toMatch(/Songs/i);

  // Nothing open: the first one says so, and touching the page arms it again; two in a row leave.
  await back(page);
  expect(onSite(page)).toBe(true);
  await expect(page.locator('body')).toContainText('Press Back again to leave');
  await page.locator('h1').filter({ visible: true }).first().tap();
  await page.waitForTimeout(200);
  await back(page);
  expect(onSite(page)).toBe(true);
  await back(page);
  await expect.poll(() => onSite(page)).toBe(false);
  expect(errors).toEqual([]);
});

test('a reload with something open keeps Back working', async ({ page }) => {
  await page.goto(START);
  await page.goto('#/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.tg-seal', { timeout: 90_000 });
  await page.locator('.va-tab', { hasText: 'Settings' }).tap();
  await page.waitForTimeout(400);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.tg-seal', { timeout: 90_000 });
  await expect.poll(() => tab(page)).toMatch(/Settings/i);
  await page.locator('h1').filter({ visible: true }).first().tap();
  await page.waitForTimeout(500);
  await back(page);
  expect(onSite(page)).toBe(true);
  expect(await tab(page)).toMatch(/Songs/i);
  await back(page);
  expect(onSite(page)).toBe(true);
});
