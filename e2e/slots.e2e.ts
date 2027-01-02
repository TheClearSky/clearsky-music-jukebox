import { expect, test, type Page } from '@playwright/test';
import { SRC, device, songs, tone } from './helpers';

/** The places for later features (src/proto/slots/), with a made-up one put in for the list of the app. */
const DIR = 'e2e/.out/slots';
const MADE_UP = (react: string) => `
import * as R from ${JSON.stringify(react)};
import { npMode, useNpMode } from '${SRC}proto/slots/mode.ts';
import { useCoverStage } from '${SRC}proto/slots/cover.ts';
const React = R.default ?? R, h = React.createElement;
const Icon = () => h('svg', { width: 16, height: 16, 'aria-hidden': true });
const Key = () => { const on = useNpMode() === 'singing'; return h('button', { type: 'button', className: 'px-pill bg-black/50', 'aria-pressed': on, onClick: () => npMode.toggle('singing') }, h(Icon), ' Hum'); };
const Words = () => { useCoverStage(); return h('div', { style: { position: 'absolute', inset: 0, background: '#04031a' } }, h('p', null, 'la la la')); };
export const SLOTS = [
  { name: 'broken', QueueRow: () => { throw new Error('made up'); }, SingKey: () => null },
  { name: 'hum', SingKey: Key, Singing: Words, Reactions: () => h('i', { id: 'clap' }, 'clap'), QueueRow: () => h('p', { id: 'moon' }, 'moon row'), settings: [{ at: 'sound', View: () => h('p', null, 'hum model') }, { at: 'own', View: () => h('section', null, h('h3', { className: 'px-cap' }, 'Humming')) }] },
];`;
async function withSlots(p: Page) {
  // (the same React as the app's own: two of them cannot draw one page)
  const main = await (await p.request.get(`${SRC}main.tsx`)).text();
  const react = /"([^"]*\/deps\/react\.js\?v=\w+)"/.exec(main) ?? /"([^"]*\/deps\/react\.js\?v=\w+)"/.exec(await (await p.request.get(`${SRC}proto/kit.tsx`)).text());
  await p.route(/\/src\/proto\/slots\/list\.ts/, (r) => r.fulfill({ contentType: 'text/javascript', body: MADE_UP(react![1]) }));
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.tg-seal');
}
const bar = (p: Page) => p.locator('.px-np-keys > *');
async function playing(p: Page) {
  await p.locator('.px-row', { hasText: 'Tin Harbour' }).first().click();
  await p.getByRole('button', { name: 'Open now playing' }).first().click();
  await expect(p.locator('.px-np')).toBeVisible();
}
const settings = (p: Page) => p.getByRole('button', { name: /^Settings/ }).or(p.getByRole('tab', { name: /^Settings/ })).filter({ visible: true }).first().click();
const queueCard = (p: Page) => p.getByRole('dialog', { name: 'Queue' });

test('without features nothing of it shows; with one, each piece is in its place', async ({ browser }) => {
  const { page: p } = await device(browser);
  await songs(p, [tone(DIR, 'Tin Harbour', 330)]);
  await playing(p);
  await expect(bar(p)).toHaveText([/Lyrics/, /Queue/]);
  await expect(p.locator('.px-np-layer > *')).toHaveCount(0); // (reactions have a place there, empty without a session)
  await p.locator('.px-np-keys').getByRole('button', { name: 'Queue' }).click();
  const heads = () => p.locator('.px-prefs h3').allTextContents();
  const row = () => queueCard(p).locator('.px-qhead > *').evaluateAll((l) => l.map((x) => x.className || x.id));
  await expect(queueCard(p).locator('.dm')).toBeVisible();
  const before = (await row()).filter((c) => !/^sl-row/.test(c)); // (the sleep timer's row is a slot too: the made-up list has none)
  await queueCard(p).getByRole('button', { name: 'Close queue' }).click();
  await settings(p);
  const plain = await heads();
  await p.goto(p.url().replace(/#.*/, '#/'));

  await withSlots(p);
  await settings(p);
  const now = await heads();
  expect(now.filter((x) => x !== 'Humming')).toEqual(plain);
  expect(now[now.indexOf('Your year') + 1]).toBe('Humming');
  await expect(p.locator('.px-prefs section', { hasText: 'Recommendations' })).toContainText('hum model');
  await p.getByRole('tab', { name: /^Songs/ }).or(p.getByRole('button', { name: /^Songs/ })).filter({ visible: true }).first().click();
  await playing(p);
  await p.locator('.px-np-keys').getByRole('button', { name: 'Queue' }).click();
  // (the broken one is left out, the card stays)
  await expect(queueCard(p).locator('#moon')).toBeVisible();
  expect(await row()).toEqual([...before.slice(0, before.findIndex((c) => /^dm/.test(c)) + 1), 'moon', ...before.slice(before.findIndex((c) => /^dm/.test(c)) + 1)]);
});

test('singing opens over the stage, which rests; lyrics and singing close each other; Escape and Back close it first', async ({ browser }) => {
  const { page: p, errors } = await device(browser);
  await songs(p, [tone(DIR, 'Tin Harbour', 330)]);
  await withSlots(p);
  await playing(p);
  const hum = p.locator('.px-np-keys').getByRole('button', { name: 'Hum' });
  const words = p.locator('.px-np').getByText('la la la');
  const covered = () => p.evaluate((s) => import(/* @vite-ignore */ `${s}proto/slots/cover.ts`).then((m) => m.stageCovered()), SRC);
  await hum.click();
  await expect(words).toBeVisible();
  expect(await covered()).toBe(true);
  // the keys and the transport stay above it
  await p.locator('.px-np-deck').getByRole('button', { name: /^(Play|Pause)$/ }).click({ trial: true });
  const mode = (m?: string) => p.evaluate(([s, x]) => import(/* @vite-ignore */ `${s}proto/slots/mode.ts`).then((k) => (x && k.npMode.set(x), k.npMode.get())), [SRC, m] as const);
  await mode('lyrics');
  await expect(words).toHaveCount(0);
  expect(await covered()).toBe(false);
  await mode('singing');
  await expect(words).toBeVisible();
  expect(await p.evaluate((s) => import(/* @vite-ignore */ `${s}lyrics/ui.ts`).then((m) => m.lyricsUi.get()), SRC)).toBe(false);
  await p.keyboard.press('Escape');
  await expect(words).toHaveCount(0);
  await expect(p.locator('.px-np')).toBeVisible();
  await hum.click();
  await expect(words).toBeVisible();
  await p.goBack();
  await expect(words).toHaveCount(0);
  await expect(p.locator('.px-np')).toBeVisible();
  // with Now Playing closed it is over
  await hum.click();
  await p.getByRole('button', { name: 'Close now playing' }).click();
  await expect(p.locator('.px-np')).toHaveCount(0);
  expect(await mode()).toBe('none');
  expect(errors).toEqual([]);
});

test('on a 320 px phone the three keys are icons that keep their names', async ({ browser }) => {
  const { page: p } = await device(browser, { viewport: { width: 320, height: 640 } });
  await songs(p, [tone(DIR, 'Tin Harbour', 330)]);
  await playing(p);
  const wide = (await bar(p).first().boundingBox())!.width;
  expect(wide).toBeGreaterThan(60); // (two keys: with their words, as before)
  await p.getByRole('button', { name: 'Close now playing' }).click();
  await expect(p.locator('.px-np')).toHaveCount(0); // (a reload opens it again otherwise)
  await withSlots(p);
  await playing(p);
  for (const name of ['Lyrics', 'Hum', 'Queue']) {
    const k = p.locator('.px-np-keys').getByRole('button', { name, exact: true });
    const b = (await k.boundingBox())!;
    expect([b.width, b.height]).toEqual([44, 44]);
    expect(b.x + b.width).toBeLessThanOrEqual(320);
  }
  const close = (await p.getByRole('button', { name: 'Close now playing' }).boundingBox())!;
  expect(close.x + close.width).toBeLessThan((await bar(p).first().boundingBox())!.x);
  await p.screenshot({ path: `${DIR}/np-320.png` });
});
