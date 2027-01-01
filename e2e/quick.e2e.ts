import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { device, row, songs, start, tone, SRC, type Device } from './helpers';

/* Save and Clear in one click, the hook's note on the section bar, and the filter panel that folds on the way to Remote. */
const OUT = join(import.meta.dirname, '.out'), DIR = join(OUT, 'songs');
const TITLES = ['Amber Quay', 'Birch Signal', 'Cinder Lane', 'Dune Radio'];
let one: Device | null = null;
test.afterEach(async () => {
  expect(one?.errors ?? []).toEqual([]);
  await one?.page.context().close();
});

test('Save and Clear act in one click, each with Undo; a second Save makes no copy', async ({ browser }) => {
  one = await device(browser);
  const p = one.page;
  await songs(p, TITLES.map((t, i) => tone(DIR, t, 280 + i * 40, 60)));
  await row(p, 'Amber Quay').click();
  await p.locator('.pb-fan-btn').click();
  const card = p.locator('.pb-qcard'), next = card.locator('li[data-drag]');
  const lists = () => p.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'collections/collections.ts')).collections().get().playlists.map((x: { items: string[] }) => x.items.length), SRC);
  const save = card.getByRole('button', { name: 'Save', exact: true }), clear = card.getByRole('button', { name: 'Clear', exact: true });
  await expect(next).toHaveCount(3);
  await save.dblclick();
  await expect.poll(lists).toEqual([4]);
  await expect(card).toBeVisible(); // (the queue stays open)
  await p.waitForTimeout(300);
  await save.click();
  await expect(p.getByText(/^Already saved as/)).toBeVisible();
  expect(await lists()).toEqual([4]);
  await clear.click();
  await expect(next).toHaveCount(0);
  await expect(clear).toBeDisabled();
  await p.getByRole('button', { name: 'Undo' }).click();
  await expect(next).toHaveCount(3);
  // What Save keeps is chosen in the three dots.
  await next.first().getByRole('button', { name: /^Remove/ }).click();
  await expect(next).toHaveCount(2);
  await card.getByRole('button', { name: /^More: what Save keeps/ }).click();
  await expect(p.getByRole('menuitemradio', { name: /Rest of the queue/ })).toHaveAttribute('aria-checked', 'true');
  await p.waitForTimeout(300);
  await p.screenshot({ path: join(OUT, 'queue-more.png') });
  await p.keyboard.press('Escape');
  await save.click();
  await expect.poll(async () => (await lists()).sort()).toEqual([3, 4]);
  await p.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(lists).toEqual([4]);
  for (const width of [390, 360, 320]) {
    await p.setViewportSize({ width, height: 740 });
    await p.waitForTimeout(400);
    const r = await card.evaluate((c) => {
      const box = c.getBoundingClientRect(), keys = [...c.querySelectorAll('header button, header h2')].map((e) => e.getBoundingClientRect());
      return { out: keys.filter((k) => k.right > box.right + 1 || k.left < box.left - 1).length, tops: new Set(keys.map((k) => Math.round((k.top + k.bottom) / 2 / 12))).size };
    });
    await p.screenshot({ path: join(OUT, `queue-keys-${width}.png`) });
    expect(r.out, `${width}px`).toBe(0);
  }
});

test('the hook has a note on the section bar, only when the app is sure; a press jumps there', async ({ browser }) => {
  one = await device(browser);
  const p = one.page;
  await songs(p, TITLES.slice(0, 2).map((t, i) => tone(DIR, t, 280 + i * 40, 60)));
  await p.evaluate(async (src) => {
    const [{ libraryDb, libraryStore }, { ANALYSIS_VERSION, PARTS_BY }] = await Promise.all([import(/* @vite-ignore */ src + 'library/store.ts'), import(/* @vite-ignore */ src + 'analysis/model.ts')]);
    const d = await libraryDb();
    for (const t of libraryStore.get().tracks) {
      const sure = t.title === 'Amber Quay';
      const sections = [['intro', 0, 10], ['verse', 10, 30], ['chorus', 30, 50], ['outro', 50, 60]].map(([label, start, end]) => ({ label, start, end, conf: 0.9, energy: 0.5 }));
      await d.put('analysis', { version: ANALYSIS_VERSION, trackKey: t.trackKey, durationSec: 60, analysedAt: 1, ms: 1, bpm: 120, bpmConf: 0.9, beats: [], downbeats: [], sections, drops: [], hook: { start: 34, end: 42, conf: sure ? 0.8 : 0.3 }, parts: { by: PARTS_BY, words: false } });
    }
  }, SRC);
  await row(p, 'Amber Quay').click();
  const note = p.getByRole('button', { name: 'Jump to the hook, 0:34' });
  await expect(note).toBeVisible();
  await note.hover();
  await expect(p.locator('.sx-a-tip')).toHaveText('Hook · 0:34');
  await p.screenshot({ path: join(OUT, 'hook.png') });
  await note.click();
  const at = () => p.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'player/player.ts')).playerStore.get().position as number, SRC);
  await expect.poll(at).toBeGreaterThan(33.5);
  expect(await at()).toBeLessThan(38);
  await row(p, 'Birch Signal').click();
  await expect(p.locator('.sx-a-seg').first()).toBeVisible();
  await expect(p.locator('.sx-a-hook')).toHaveCount(0);
});

test('the open filter panel folds on the way to Remote and unfolds on the way back', async ({ browser }) => {
  one = await device(browser);
  const p = one.page;
  await songs(p, TITLES.map((t, i) => tone(DIR, t, 280 + i * 40, 60)));
  await start(p, 'Desk');
  const key = (side: string) => p.locator('.hd .mx-sw button', { hasText: side });
  await p.keyboard.press('Escape');
  await key('Local').click();
  await p.getByRole('button', { name: /Filter or Save/ }).click();
  await expect(p.locator('.fx-spanel')).toBeVisible();
  await p.waitForTimeout(900);
  const way = (side: string) => p.evaluate((side) => new Promise<{ hs: number[]; ran: number[] }>((done) => {
    const ran: number[] = [];
    const end = (e: TransitionEvent) => e.propertyName === 'grid-template-rows' && (e.target as Element).querySelector('.fx-spanel') && ran.push(Math.round(e.elapsedTime * 1000));
    document.addEventListener('transitionend', end, true);
    const h = () => Math.round(document.querySelector('.hd')!.getBoundingClientRect().height), out = [h()];
    [...document.querySelectorAll<HTMLElement>('.hd .mx-sw button')].find((b) => b.textContent!.trim() === side)!.click();
    const t0 = performance.now();
    const tick = () => (out.push(h()), performance.now() - t0 < 1500 ? requestAnimationFrame(tick) : (document.removeEventListener('transitionend', end, true), done({ hs: out, ran })));
    requestAnimationFrame(tick);
  }), side);
  for (const side of ['Remote', 'Local']) {
    await expect(p.locator('.fx-spanel')).toHaveCount(side === 'Remote' ? 1 : 0);
    const { hs, ran } = await way(side), lo = Math.min(hs[0], hs.at(-1)!), hi = Math.max(hs[0], hs.at(-1)!);
    expect(hi - lo, `${side}: ${hs.join(' ')}`).toBeGreaterThan(60);
    // (how many frames are drawn on the way depends on the computer; that the whole fold ran does not)
    expect(ran, `${side}: the fold ran`).toEqual([260]);
  }
});
