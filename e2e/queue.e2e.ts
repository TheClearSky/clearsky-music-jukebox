import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { device, row, songs, tone, type Device } from './helpers';

/* The queue card of one device: drag, choose several, search, now or next; and the order of the Songs page. */
const DIR = join(import.meta.dirname, '.out', 'songs');
let one: Device | null = null;
test.afterEach(async () => {
  expect(one?.errors ?? []).toEqual([]);
  await one?.page.context().close();
});

const partsIn = (p: Page) => () => p.locator('.pb-qcard').locator('.dr-list > li:not(.is-ghost)').evaluateAll((els) => els.map((el) => ((el as HTMLElement).dataset.drag ? el.querySelector('.text-paper, .truncate')!.textContent! : `# ${el.querySelector('.px-qsub')!.textContent!.replace(/ · \d+$/, '')}`)));
const dragIn = (p: Page) => async (title: string, onto: string, where: 'above' | 'below') => {
  const grip = p.locator('.pb-qcard').locator('li[data-drag]', { hasText: title }).locator('.dr-grip');
  await grip.evaluate((el) => el.scrollIntoView({ block: 'center' })); // (picked up at the edge, the list scrolls under the pointer)
  await expect.poll(() => grip.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })).toBe(true);
  const g = (await grip.boundingBox())!;
  const t = (await p.locator('.pb-qcard').locator('li', { hasText: onto }).first().boundingBox())!;
  await p.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await p.mouse.down();
  await p.mouse.move(g.x + 4, g.y + 16, { steps: 4 });
  await p.mouse.move(g.x + 4, where === 'above' ? t.y + (t.height > 40 ? 12 : 2) : // (inside the song, not on the border to the heading over it)
    t.y + t.height - 2, { steps: 12 });
  await expect(p.locator('.is-held')).toBeVisible();
  await p.mouse.up();
  await p.waitForTimeout(500);
};

test('the rest of the list can be dragged; a search finds songs, keeps "Play next" and stops dragging; many songs go to the end, with Undo', async ({ browser }) => {
  one = await device(browser);
  const p = one.page;
  const titles = ['Amber Quay', 'Birch Signal', 'Cinder Lane', 'Dune Radio', 'Elder Coast', 'Fjord Letter'];
  await songs(p, titles.map((t, i) => tone(DIR, t, 280 + i * 40, 60)));
  await row(p, 'Amber Quay').click();
  const card = p.locator('.pb-qcard');
  const parts = partsIn(p);
  await p.locator('.pb-fan-btn').click();
  await expect.poll(parts).toEqual(['# Play next', '# After that', ...titles.slice(1)]);

  // The playing song is a card of its own, and it cannot be dragged.
  const now = card.locator('.ql-now');
  await expect(now).toContainText('Amber Quay');
  await expect(now).toContainText('Now playing');
  await expect(now.locator('.dr-grip')).toHaveCount(0);

  const drag = dragIn(p);
  await drag('Elder Coast', 'Cinder Lane', 'above'); // inside the list
  await expect.poll(parts).toEqual(['# Play next', '# After that', 'Birch Signal', 'Elder Coast', 'Cinder Lane', 'Dune Radio', 'Fjord Letter']);
  await drag('Dune Radio', 'After that', 'above'); // up into Play next
  await expect.poll(parts).toEqual(['# Play next', 'Dune Radio', '# After that', 'Birch Signal', 'Elder Coast', 'Cinder Lane', 'Fjord Letter']);

  // Search: folded away until it is opened.
  await expect(card.getByRole('searchbox')).toHaveCount(0);
  await card.getByRole('button', { name: 'Search the queue' }).click();
  const box = card.getByRole('searchbox');
  await expect(box).toBeFocused();
  await box.fill('coast');
  await expect(card.locator('.px-q-row')).toHaveCount(1);
  await expect(card).toContainText('1 of 6 songs in the queue');
  await expect(card.locator('.dr-grip')).toHaveCount(0);
  await p.waitForTimeout(500);
  await p.screenshot({ path: join(import.meta.dirname, '.out', 'queue-search.png') });
  await card.getByRole('button', { name: 'Play Elder Coast next' }).click();
  await expect(card.locator('.px-qsub')).toHaveText('Play next · 1');
  await box.press('Escape'); // (closes the search, not the card)
  await expect(box).toHaveCount(0);
  await expect.poll(parts).toEqual(['# Play next', 'Dune Radio', 'Elder Coast', '# After that', 'Birch Signal', 'Cinder Lane', 'Fjord Letter']);
  await p.waitForTimeout(400);
  await p.screenshot({ path: join(import.meta.dirname, '.out', 'queue-parts.png') });
  await card.getByRole('button', { name: 'Close queue' }).click();

  // A search result list, all of it to the end of the queue.
  await p.locator('.va-titlecard input[type=search]').first().fill('c'); // (Cinder Lane, Elder Coast)
  await expect(p.locator('.fx-still')).toBeVisible();
  const add = p.locator('.fx-still-btns button', { hasText: /^Add \d+ to queue$/ });
  const n = Number((await add.innerText()).match(/\d+/)![0]);
  await p.screenshot({ path: join(import.meta.dirname, '.out', 'queue-add.png') });
  await add.click();
  await p.locator('.pb-fan-btn').click();
  // (both were waiting already: they go to the end, once each)
  await expect.poll(async () => (await parts()).slice(-2).sort()).toEqual(['Cinder Lane', 'Elder Coast']);
  expect((await parts()).filter((x) => x === 'Elder Coast')).toHaveLength(1);
  expect(n).toBeGreaterThan(1);
  await p.screenshot({ path: join(import.meta.dirname, '.out', 'queue-end.png') });
  await p.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(parts).toEqual(['# Play next', 'Dune Radio', 'Elder Coast', '# After that', 'Birch Signal', 'Cinder Lane', 'Fjord Letter']);
});

const shot = (p: Page, name: string) => p.screenshot({ path: join(import.meta.dirname, '.out', `${name}.png`) });
/** The songs of the page, top to bottom. */
const page = (p: Page) => () => p.locator('.px-row').filter({ visible: true }).evaluateAll((els) => els.map((el) => [el.getBoundingClientRect().top, el.querySelector('.px-row-t')!.textContent!] as const).sort((a, b) => a[0] - b[0]).map((x) => x[1]));

test('one queue: previous songs, now or next, several songs at once; an added song plays in every round', async ({ browser }) => {
  one = await device(browser);
  const p = one.page;
  const [A, B, C, D, E, F] = ['Amber Quay', 'Birch Signal', 'Cinder Lane', 'Dune Radio', 'Elder Coast', 'Fjord Letter'];
  await songs(p, [A, B, C, D, E, F].map((t, i) => tone(DIR, t, 280 + i * 40, 60)));
  await row(p, A).click();
  const card = p.locator('.pb-qcard');
  const parts = partsIn(p);
  const now = () => p.locator('.pb .pb-title').first().innerText();
  await p.locator('.pb-fan-btn').click();
  await expect(card).toContainText('All songs');

  // A song further down asks; Cancel changes nothing, Play next puts it into Play next, Play now plays it.
  const ask = p.getByRole('dialog', { name: /now or next/ });
  const li = (t: string) => card.locator('li.px-q-row', { hasText: t });
  await p.waitForTimeout(500);
  await li(D).getByText(D).click();
  await expect(ask).toContainText('is already in the queue');
  // The song it is about stays marked, and the arrow points at its cover.
  const asked = p.locator('.px-q-row.is-asked');
  await expect(asked).toHaveCount(1);
  await expect.poll(() => ask.evaluate((el) => { // (it grows as it opens)
    const c = document.querySelector('.px-q-row.is-asked button[aria-label^="Play"] > :first-child')!.getBoundingClientRect();
    const tip = el.getBoundingClientRect().left + parseFloat(getComputedStyle(el, '::before').left) + 7;
    return Math.round(Math.abs(tip - (c.left + c.width / 2)));
  })).toBeLessThan(3);
  await p.waitForTimeout(300);
  await shot(p, 'ask');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);
  await expect.poll(parts).toEqual(['# Play next', '# After that', B, C, D, E, F]);
  await li(D).getByText(D).click();
  await ask.getByRole('button', { name: 'Play next' }).click();
  await expect.poll(parts).toEqual(['# Play next', D, '# After that', B, C, E, F]);
  await li(E).getByText(E).click();
  await ask.getByRole('button', { name: 'Play now' }).click();
  await expect.poll(now).toBe(E);
  await expect.poll(parts).toEqual(['# Play next', D, '# After that', B, C, F]);
  // The very next one plays with one tap.
  await li(D).getByText(D).click();
  await expect(ask).toHaveCount(0);
  await expect.poll(now).toBe(D);

  // Previous songs are part of the queue.
  await card.getByRole('button', { name: /Previous songs · 2/ }).click();
  await expect(card.getByRole('list', { name: 'Previous songs' }).locator('li')).toHaveCount(2);

  // Several at once: Select, choose, drag one of them.
  await card.getByRole('button', { name: 'Select' }).click();
  await li(C).getByRole('checkbox').click();
  await li(F).getByRole('checkbox').click();
  await expect(card.getByRole('toolbar')).toContainText('2 selected, drag together');
  await dragIn(p)(F, B, 'above');
  await expect.poll(parts).toEqual(['# Play next', '# After that', C, F, B]);
  await dragIn(p)(C, 'After that', 'above');
  await expect.poll(parts).toEqual(['# Play next', C, F, '# After that', B]);
  await shot(p, 'select');
  await p.keyboard.press('Escape'); // (leaves the choosing, not the queue)
  await expect(card.getByRole('toolbar')).toHaveCount(0);
  await expect(card).toBeVisible();

  // Taken out: the queue is no longer "All songs".
  await card.getByRole('button', { name: `Remove ${B} from the queue` }).click();
  await expect(card).toContainText('Custom mix');
  await card.getByRole('button', { name: 'Close queue' }).click();

  // The keys on a song of the page: not in the queue any more, it goes to the end; and it is there in the next round.
  const r = row(p, B);
  await r.hover();
  await p.waitForTimeout(300);
  await r.locator('.qk-b').first().hover();
  await p.waitForTimeout(400);
  await shot(p, 'keys');
  await r.getByRole('button', { name: `Add to end: ${B}` }).click();
  await expect(p.locator('.pb .pb-title').first()).toHaveText(D);
  type Pl = { player: { next(): Promise<void> | void; repeat(r: string): void }; playerStore: { get(): { queue: { current: string | null } } } };
  const heard = await p.evaluate(async () => {
    const m = (await import(/* @vite-ignore */ '/clearsky-music-jukebox/src/player/player.ts' as string)) as Pl;
    m.player.repeat('all');
    const out: string[] = [];
    for (let i = 0; i < 12; i++) {
      await m.player.next();
      await new Promise((r) => setTimeout(r, 150));
      out.push(m.playerStore.get().queue.current!);
    }
    return out;
  });
  // (three more songs of this round, then whole rounds of all six)
  const names = heard.map((x) => x.split('\u0000').at(-1)!.replace('.wav', ''));
  expect(new Set(names.slice(3, 9)), String(names)).toEqual(new Set([A, B, C, D, E, F]));
  expect(names.slice(9)).toEqual(names.slice(3, 6));
});

test('the Songs page: sorts, and an own order by dragging that stays after a reload', async ({ browser }) => {
  one = await device(browser);
  const p = one.page;
  const [A, B, C, D] = ['Amber Quay', 'Birch Signal', 'Cinder Lane', 'Dune Radio'];
  await songs(p, [A, B, C, D].map((t, i) => tone(DIR, `${t}`, 280 + i * 40, [40, 10, 30, 20][i])));
  const list = page(p);
  await expect.poll(list).toEqual([A, B, C, D]);
  const sort = p.getByRole('button', { name: /^Sorted by/ }).filter({ visible: true });
  const choose = async (n: string) => (await sort.click(), await p.waitForTimeout(250), await shot(p, 'sort'), await p.getByRole('menuitemradio', { name: n }).click());
  await choose('Length');
  await expect.poll(list).toEqual([B, D, C, A]);
  const pull = async (t: string, onto: string) => {
    const g = (await row(p, t).locator('.dr-grip').boundingBox())!;
    const to = (await row(p, onto).boundingBox())!;
    await p.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await p.mouse.down();
    await p.mouse.move(g.x + 6, g.y + 20, { steps: 4 });
    await p.mouse.move(g.x + 6, to.y + to.height / 2, { steps: 10 });
    await p.waitForTimeout(200);
    await shot(p, 'page-drag');
    await p.mouse.up();
    await p.waitForTimeout(500);
  };
  await row(p, A).hover();
  await pull(A, D);
  await expect.poll(list).toEqual([B, A, D, C]);
  await expect(sort).toContainText('User picked');
  await expect(p.locator('.pb')).toHaveCount(0); // (a drop is not a press on the row)
  await p.reload();
  await expect.poll(list, { timeout: 30_000 }).toEqual([B, A, D, C]);
  await choose('Title');
  await expect.poll(list).toEqual([A, B, C, D]);
  await p.reload();
  await expect(sort).toContainText('Title', { timeout: 30_000 }); // (the last choice wins)
  await choose('User picked');
  await expect.poll(list).toEqual([B, A, D, C]);
});

test('on a phone: a song of the page moves under the finger; now or next, and choosing several, fit the screen', async ({ browser }) => {
  one = await device(browser, { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
  const p = one.page;
  const [A, B, C, D] = ['Amber Quay', 'Birch Signal', 'Cinder Lane', 'Dune Radio'];
  await songs(p, [A, B, C, D].map((t, i) => tone(DIR, t, 280 + i * 40, 60)));
  await expect.poll(page(p)).toEqual([A, B, C, D]);
  const cdp = await p.context().newCDPSession(p);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const g = (await row(p, D).locator('.dr-grip').boundingBox())!;
  const to = (await row(p, B).boundingBox())!;
  const [x, y] = [g.x + g.width / 2, g.y + g.height / 2];
  await touch('touchStart', x, y);
  for (let i = 1; i <= 10; i++) await touch('touchMove', x, y + ((to.y + to.height / 2 - y) * i) / 10);
  await p.waitForTimeout(300);
  await shot(p, 'phone-page');
  await touch('touchEnd');
  await expect.poll(page(p)).toEqual([A, D, B, C]);
  await expect(p.getByRole('button', { name: 'Sorted by: User picked' }).filter({ visible: true })).toBeVisible();

  await row(p, A).getByText(A).tap();
  await p.locator('.ph-dots').tap();
  await p.locator('.ph-menu').getByText('Queue', { exact: false }).first().tap();
  const card = p.locator('.pb-qcard');
  await expect.poll(partsIn(p)).toEqual(['# Play next', '# After that', D, B, C]);
  await p.waitForTimeout(600);
  const fits = async (l: string) => {
    const b = (await p.locator(l).boundingBox())!;
    expect([b.x >= 0, b.x + b.width <= 360, b.y >= 0, b.y + b.height <= 740]).toEqual([true, true, true, true]);
  };
  await card.getByText(C).tap();
  await p.waitForTimeout(300);
  await fits('.px-qask');
  await shot(p, 'phone-ask');
  await p.locator('.px-qask').getByRole('button', { name: 'Play next' }).tap();
  await expect.poll(partsIn(p)).toEqual(['# Play next', C, '# After that', D, B]);
  await card.getByRole('button', { name: 'Select' }).tap();
  await card.getByText(D).tap();
  await card.getByText(B).tap();
  await p.waitForTimeout(300);
  await fits('.ql-bar');
  await shot(p, 'phone-select');
  await card.getByRole('toolbar').getByRole('button', { name: 'Play next' }).tap();
  await expect.poll(partsIn(p)).toEqual(['# Play next', C, D, B]);
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('the bars of the playing song move with its sound, and lie still while it is paused', async ({ browser }) => {
  one = await device(browser, { reducedMotion: 'no-preference' });
  const p = one.page;
  // (a low tone that swells every 4 s: the bass bar goes up and down with it, whatever the volume)
  await songs(p, [tone(DIR, 'Garnet Pulse', 100, 60), tone(DIR, 'Hazel Pier', 300, 60)]);
  await row(p, 'Garnet Pulse').click();
  await p.locator('.pb-fan-btn').click();
  const now = p.locator('.pb-qcard .ql-now .px-eq');
  await expect(now).toHaveClass(/is-live/);
  await p.waitForTimeout(1500);
  const seen = await now.evaluate(async (el) => {
    const out: number[] = [];
    for (let i = 0; i < 90; i++) (out.push(el.children[0].getBoundingClientRect().height), await new Promise((r) => setTimeout(r, 50)));
    return out;
  });
  const low = seen.indexOf(Math.min(...seen)), high = seen.indexOf(Math.max(...seen));
  expect(seen[high] - seen[low]).toBeGreaterThan(2.5); // (of 12 pixels; the tone itself swells by a few dB only)
  expect(Math.abs(high - low) * 50).toBeGreaterThan(700); // (as slowly as the tone swells: not the 1.1 s loop)
  await now.screenshot({ path: join(import.meta.dirname, '.out', 'bars.png') });
  await p.keyboard.press('Escape');
  await p.keyboard.press('Space');
  await expect(row(p, 'Garnet Pulse').locator('.px-eq')).toHaveClass(/is-still/);
  await expect(row(p, 'Garnet Pulse').locator('.px-eq')).not.toHaveClass(/is-live/);
  expect(await row(p, 'Garnet Pulse').locator('.px-eq i').first().evaluate((el) => el.getBoundingClientRect().height)).toBeCloseTo(4, 0);
});
