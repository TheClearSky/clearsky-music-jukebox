import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { device, row, songs, SRC, tone, type Device } from './helpers';

/* The ⋯ menus of songs: every one opens where it can be seen, and the playing song has one in the player. */
const DIR = join(import.meta.dirname, '.out', 'songs');
const OUT = join(import.meta.dirname, '.out');
let one: Device | null = null;
test.afterEach(async () => {
  expect(one?.errors ?? []).toEqual([]);
  await one?.page.context().close();
});
const names = Array.from({ length: 16 }, (_, i) => `Quill ${String.fromCharCode(65 + i)} Song`);
const menu = (p: Page) => p.locator('.px-menu:not(.is-ghost)');
/** The menu stands inside the screen, and is tall enough to use. */
async function seen(p: Page, what: string) {
  await expect(menu(p), what).toHaveCount(1);
  await p.waitForTimeout(260);
  const b = (await menu(p).boundingBox())!;
  const v = p.viewportSize()!;
  expect(b.y, what).toBeGreaterThanOrEqual(0);
  expect(b.x, what).toBeGreaterThanOrEqual(0);
  expect(b.y + b.height, what).toBeLessThanOrEqual(v.height);
  expect(b.x + b.width, what).toBeLessThanOrEqual(v.width);
  expect(b.height, what).toBeGreaterThan(200);
}

test('every song menu in a playlist opens in view, also low on the screen and while the list still moves; the playing song has one', async ({ browser }) => {
  one = await device(browser);
  const p = one.page;
  await songs(p, names.map((t, i) => tone(DIR, t, 220 + i * 25, i === 2 ? 240 : 20)));
  await p.evaluate(async (src) => {
    const { libraryStore } = await import(/* @vite-ignore */ src + 'library/store.ts');
    const { collections } = await import(/* @vite-ignore */ src + 'collections/collections.ts');
    await collections().createPlaylist('Quill list', libraryStore.get().tracks.map((t: { trackKey: string }) => t.trackKey));
  }, SRC);
  await p.getByRole('tab', { name: /playlists/i }).or(p.getByRole('button', { name: /^playlists$/i })).first().click();
  await p.getByText('Quill list').first().click();
  await p.waitForTimeout(800);
  const dots = (t: string) => row(p, t).getByRole('button', { name: `More for ${t}` });
  for (const t of names.slice(0, 10)) {
    await dots(t).click(); // (each press also closes the one before)
    await seen(p, t);
  }
  await p.keyboard.press('Escape');
  await expect(menu(p)).toHaveCount(0);

  // The last of a wheel's swing comes after the press: the menu goes along with its row.
  const at = (await dots(names[4]).boundingBox())!;
  await p.mouse.click(at.x + 18, at.y + 18);
  await p.mouse.wheel(0, 40);
  await p.waitForTimeout(300);
  await seen(p, 'after a small scroll');
  await p.keyboard.press('Escape');

  await row(p, names[2]).click();
  const bar = p.locator('.pb').getByRole('button', { name: `More for ${names[2]}` });
  await bar.click();
  await seen(p, 'the player bar');
  await expect(menu(p).getByRole('menuitem', { name: 'Play now' })).toHaveCount(0);
  await p.screenshot({ path: join(OUT, 'menu-bar.png') });
  await menu(p).getByRole('menuitem', { name: 'Like', exact: true }).click();
  await expect(menu(p)).toHaveCount(0);
  await bar.click();
  await expect(menu(p).getByRole('menuitem', { name: 'Unlike' })).toBeVisible();
  await p.keyboard.press('Escape');
});

test('Now Playing: the song’s menu and what it opens lie over the stage; Escape closes only the top one', async ({ browser }) => {
  one = await device(browser, { reducedMotion: 'reduce', viewport: { width: 900, height: 640 } }); // (the stage draws slowly in a test browser)
  const p = one.page;
  await songs(p, [tone(DIR, names[2], 270, 240)]);
  await row(p, names[2]).click();
  await p.getByRole('button', { name: 'Open now playing' }).click();
  await p.locator('.px-np').getByRole('button', { name: `More for ${names[2]}` }).click();
  await seen(p, 'now playing');
  const top = await menu(p).evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); });
  expect(top, 'the menu lies over the stage').toBe(true);
  await p.screenshot({ path: join(OUT, 'menu-np.png') });
  // What it opens lies over the stage too.
  const over = (sel: string) => p.locator(sel).first().evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + 20)); });
  for (const [name, sel] of [['Add to playlist…', '.cv-add'], ['About this song', '.ab-box'], ['Download with effects…', '.dl-box:not(.ab-box)']] as const) {
    if (await menu(p).count() === 0) await p.locator('.px-np').getByRole('button', { name: `More for ${names[2]}` }).click();
    await menu(p).getByRole('menuitem', { name }).click();
    await expect(p.locator(sel).first(), name).toBeVisible();
    await p.waitForTimeout(400);
    expect(await over(sel), name).toBe(true);
    await p.keyboard.press('Escape');
    await p.waitForTimeout(400);
    await expect(p.locator(sel), `${name}: Escape closes it`).toHaveCount(0);
    await expect(p.locator('.px-np'), `${name}: and only it`).toHaveCount(1);
  }
  await p.locator('.px-np').getByRole('button', { name: `More for ${names[2]}` }).click();
  await p.keyboard.press('Escape');
  await expect(menu(p)).toHaveCount(0);
  await p.waitForTimeout(500);
  await expect(p.locator('.px-np')).toHaveCount(1);
});

test('phone: the playing song’s menu opens from the player’s ⋯', async ({ browser }) => {
  one = await device(browser, { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  const p = one.page;
  await songs(p, names.slice(0, 4).map((t, i) => tone(DIR, t, 220 + i * 25, i === 2 ? 240 : 20)));
  await row(p, names[1]).tap();
  await p.locator('.pb .ph-dots').tap();
  await p.waitForTimeout(300);
  await p.screenshot({ path: join(OUT, 'menu-phone1.png') });
  await p.getByRole('menuitem', { name: /This song/ }).tap();
  await seen(p, 'phone');
  await p.screenshot({ path: join(OUT, 'menu-phone2.png') });
  await menu(p).getByRole('menuitem', { name: 'Add to playlist…' }).tap();
  await expect(p.locator('.cv-add')).toBeVisible();
});
