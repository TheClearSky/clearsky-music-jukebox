import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { device, row, songs, tone, type Device } from './helpers';

/* The header folds to one row, and what opens also closes smoothly. */
const DIR = join(import.meta.dirname, '.out', 'songs');
const shot = (p: Page, n: string) => p.screenshot({ path: join(import.meta.dirname, '.out', `${n}.png`) });
let one: Device | null = null;
test.afterEach(async () => {
  expect(one?.errors ?? []).toEqual([]);
  await one?.page.context().close();
});

/** The heights `sel` has on its way after a press (0 = not there), one per frame. */
async function heights(p: Page, sel: string, press: string): Promise<number[]> {
  return p.evaluate(
    ([sel, press]) =>
      new Promise<number[]>((done) => {
        const out: number[] = [];
        const h = () => Math.round([...document.querySelectorAll(sel)].reduce((a, e) => a + e.getBoundingClientRect().height, 0));
        out.push(h());
        document.querySelector<HTMLElement>(press)!.click();
        const t0 = performance.now();
        const tick = () => (out.push(h()), performance.now() - t0 < 600 ? requestAnimationFrame(tick) : done(out));
        requestAnimationFrame(tick);
      }),
    [sel, press] as const,
  );
}
/** From `a` to `b` with steps in between. */
const smooth = (hs: number[], what: string) => {
  const [a, b] = [hs[0], hs[hs.length - 1]];
  const lo = Math.min(a, b), hi = Math.max(a, b);
  expect(hi - lo, `${what}: opens or closes (${hs.join(' ')})`).toBeGreaterThan(8);
  expect(new Set(hs.filter((h) => h > lo + 1 && h < hi - 1)).size, `${what}: has steps (${hs.join(' ')})`).toBeGreaterThanOrEqual(2);
};
/** How much an element fades after it was told to go (its own element, on its way out). */
const leaves = (p: Page, sel: string, press: () => Promise<unknown>) =>
  // (seen first: what closes before it has faded in has nothing to fade)
  expect.poll(() => p.locator(sel).first().evaluate((e) => getComputedStyle(e).opacity)).toBe('1').then(() => p.evaluate((sel) => {
    const w = window as unknown as { __gone: string[] };
    w.__gone = [];
    new MutationObserver((rs) => rs.forEach((r) => r.addedNodes.forEach((n) => n instanceof HTMLElement && n.matches('.is-ghost') && (n.matches(sel) || n.querySelector(sel)) && w.__gone.push(sel)))).observe(document.body, { childList: true, subtree: true });
  }, sel)).then(press).then(() => expect.poll(() => p.evaluate(() => (window as unknown as { __gone: string[] }).__gone.length), `${sel} leaves smoothly`).toBeGreaterThan(0));

const CHEV = '.hd-chev';
const lay = (p: Page) =>
  p.evaluate(() => {
    const vis = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const card = document.querySelector('.hd')!.getBoundingClientRect();
    const parts = [...document.querySelectorAll('.hd-corner > *, .hd-lead .va-kicker, .hd-mini > span, .hd .ax-title, .hd .ax-rank, .hd input[type=search]')].filter(vis).map((e) => ({ n: e.className || e.tagName, r: e.getBoundingClientRect() }));
    const hits: string[] = [];
    parts.forEach((a, i) => {
      if (a.r.right > card.right + 1 || a.r.left < card.left - 1) hits.push(`${a.n} is outside`);
      for (const b of parts.slice(i + 1)) if (Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 1 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 3) hits.push(`${a.n} x ${b.n}`);
    });
    return { h: Math.round(card.height), hits, wide: document.documentElement.scrollWidth > innerWidth };
  });

test('the header folds to one row with a summary, on every tab and size, and a reload keeps it', async ({ browser }) => {
  one = await device(browser);
  const p = one.page;
  await songs(p, ['Amber Quay', 'Birch Signal', 'Cinder Lane'].map((t, i) => tone(DIR, t, 280 + i * 40, 60)));
  await expect(row(p, 'Amber Quay')).toBeVisible();
  await p.waitForTimeout(2600); // (while the page starts nothing moves)
  await shot(p, 'hd-open');
  smooth(await heights(p, '.hd', CHEV), 'the header folds');
  await expect(p.locator(CHEV)).toHaveAttribute('aria-expanded', 'false');
  await expect(p.getByRole('heading', { level: 1, name: 'All Songs' })).toBeVisible();
  await expect(p.locator('.hd .va-kicker')).toContainText('3 songs');
  await shot(p, 'hd-mini');
  for (const [width, height] of [[1440, 900], [1024, 768], [800, 700], [390, 844], [360, 640], [320, 568]]) {
    await p.setViewportSize({ width, height });
    for (const tab of ['Artists', 'Playlists', 'Settings', 'Songs']) {
      await p.locator('nav button', { hasText: new RegExp(`^${tab}`, 'i') }).filter({ visible: true }).first().click();
      await p.waitForTimeout(350);
      const l = await lay(p);
      expect([l.hits, l.wide], `${tab}, folded, ${width}px`).toEqual([[], false]);
      expect(l.h, `${tab}, folded, ${width}px`).toBeLessThan(80);
    }
    if (width === 360) await shot(p, 'hd-mini-phone');
    await p.locator(CHEV).click();
    await p.waitForTimeout(350);
    if (width === 360) await shot(p, 'hd-open-phone');
    const l = await lay(p);
    expect([l.hits, l.wide], `open, ${width}px`).toEqual([[], false]);
    await p.locator(CHEV).click();
    await p.waitForTimeout(350);
  }
  await p.setViewportSize({ width: 1440, height: 900 });
  // What is on shows in the folded row; Search opens the header with the cursor in the field.
  await p.reload();
  await expect(p.locator(CHEV)).toHaveAttribute('aria-expanded', 'false');
  await p.locator('.hd-find').click();
  const field = p.locator('.hd-main input[type=search]');
  await expect(field).toBeFocused();
  await p.keyboard.type('amber');
  await p.waitForTimeout(300);
  await p.locator(CHEV).click();
  await expect(p.getByRole('heading', { level: 1, name: '“amber”' })).toBeVisible();
  await expect(p.locator('.hd .va-kicker')).toContainText('1 of 3 songs');
  await p.waitForTimeout(300);
  await shot(p, 'hd-mini-search');
});

test('what opens also closes smoothly: previous songs, the queue search, menus, questions', async ({ browser }) => {
  one = await device(browser);
  const p = one.page;
  const titles = ['Amber Quay', 'Birch Signal', 'Cinder Lane', 'Dune Radio', 'Elder Coast', 'Fjord Letter'];
  await songs(p, titles.map((t, i) => tone(DIR, t, 280 + i * 40, 60)));
  await row(p, 'Cinder Lane').click();
  await p.locator('.pb-fan-btn').click();
  const card = p.locator('.pb-qcard');
  await expect(card.locator('.ql-fold')).toBeVisible();
  await p.waitForTimeout(2600);
  smooth(await heights(p, '.pb-qcard .fold', '.ql-fold'), 'Previous songs opens');
  smooth(await heights(p, '.pb-qcard .fold', '.ql-fold'), 'Previous songs closes');
  await expect(card.getByRole('list', { name: 'Previous songs' })).toHaveCount(0);
  // Save sits with the icons at the right edge, not alone in the middle.
  const gap = await p.evaluate(() => {
    const at = (q: string) => document.querySelector(`.pb-qcard ${q}`)!.getBoundingClientRect();
    return Math.round(at('[aria-label="Search the queue"]').left - at('.qs-keys').right);
  });
  expect(gap, 'px between the Save keys and the icons').toBeGreaterThanOrEqual(0);
  expect(gap, 'px between the Save keys and the icons').toBeLessThanOrEqual(14);
  await shot(p, 'queue-header');
  smooth(await heights(p, '.pb-qfind', '[aria-label="Search the queue"][aria-expanded]'), 'the search opens');
  smooth(await heights(p, '.pb-qfind', '[aria-label="Close the search"]'), 'the search closes');
  // Select stands with all the songs to come, not with "Play next".
  await expect(card.locator('.ql-bar')).toContainText('Up next · 3');
  await card.getByRole('button', { name: 'Select' }).click();
  await expect(card.getByRole('toolbar')).toContainText('Tap songs to select');
  await card.locator('li[data-drag]').nth(0).getByRole('checkbox').click();
  await expect(card.getByRole('toolbar')).toContainText('1 selected');
  await card.locator('li[data-drag]').nth(1).getByRole('checkbox').click();
  await expect(card.getByRole('toolbar')).toContainText('2 selected, drag together');
  await p.waitForTimeout(250);
  await shot(p, 'queue-select');
  await card.getByRole('button', { name: 'Done' }).click();
  await card.getByRole('button', { name: /^Play Elder Coast now or next/ }).click();
  await leaves(p, '.px-qask', () => p.keyboard.press('Escape'));
  await expect(p.locator('.px-qask')).toHaveCount(0);
  await p.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await p.waitForTimeout(400);
  await p.getByRole('button', { name: /^Sort/ }).click();
  await leaves(p, '.px-menu', () => p.keyboard.press('Escape'));
  await p.locator('.px-row').filter({ visible: true }).getByRole('button', { name: 'More for Amber Quay' }).click();
  await p.getByRole('menuitem', { name: 'Add to playlist…' }).click();
  await expect(p.getByRole('dialog', { name: 'Add to playlist' })).toBeVisible();
  await leaves(p, '.cv-add', () => p.keyboard.press('Escape'));
  // Nothing is left behind.
  await p.waitForTimeout(500);
  await expect(p.locator('.is-ghost')).toHaveCount(0);
});
