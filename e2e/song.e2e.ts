import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { SRC, device, row, songs, tone, type Device } from './helpers';

/* One song: what the app found out about it, and panning. And the Songs page in groups. */
const DIR = join(import.meta.dirname, '.out', 'songs');
let one: Device | null = null;
test.afterEach(async () => {
  expect(one?.errors ?? []).toEqual([]);
  await one?.page.context().close();
});
const shot = (p: Page, n: string) => p.screenshot({ path: join(import.meta.dirname, '.out', `song-${n}.png`) });
const list = (p: Page) => () =>
  p.locator('.px-row, .px-group').filter({ visible: true }).evaluateAll((els) => els.map((el) => [el.getBoundingClientRect().top, el.matches('.px-group') ? `# ${el.querySelector('h3')!.textContent}` : el.querySelector('.px-row-t')!.textContent!] as const).sort((a, b) => a[0] - b[0]).map((x) => x[1]));
const pick = async (p: Page, key: RegExp, what: string) => {
  await p.getByRole('button', { name: key }).filter({ visible: true }).click();
  await p.getByRole('menuitemradio', { name: what, exact: true }).click();
};

test('about this song: the measured values, and a tap on one filters by it', async ({ browser }) => {
  one = await device(browser);
  const p = one.page;
  await songs(p, [tone(DIR, 'Amber Quay', 280, 40), tone(DIR, 'Party Signal', 320, 200)]);
  await row(p, 'Party Signal').getByRole('button', { name: /^More for/ }).click();
  await p.getByRole('menuitem', { name: 'About this song' }).click();
  const box = p.getByRole('dialog', { name: 'About this song' });
  await expect(box).toContainText('Party Signal');
  await expect(box.locator('.ab-wait')).toHaveCount(0, { timeout: 60_000 }); // (measured while it is open)
  await expect(box).toContainText('of 100');
  await p.waitForTimeout(400);
  await shot(p, 'about');
  await p.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
  await row(p, 'Party Signal').getByRole('button', { name: /^More for/ }).click();
  await p.getByRole('menuitem', { name: 'About this song' }).click();
  await box.getByRole('button', { name: /^Length: 3 to 5 min/ }).click();
  await expect(box).toHaveCount(0);
  await expect.poll(list(p)).toEqual(['Party Signal']);
});

test('pan and auto pan: measured in the real sound chain, and set on the Sound card', async ({ browser }) => {
  one = await device(browser);
  const p = one.page;
  await songs(p, [tone(DIR, 'Amber Quay', 280, 60)]);
  await row(p, 'Amber Quay').click();
  /** Level of each ear in quarter seconds, for a tone in both. */
  const ears = (set: object, seconds: number) => p.evaluate(async ([src, set, seconds]) => {
    const { createFx } = await import(/* @vite-ignore */ `${src}player/fx.ts`);
    const { FLAT } = await import(/* @vite-ignore */ `${src}player/sound.ts`);
    const off = new OfflineAudioContext(2, 48000 * (seconds as number), 48000);
    const osc = off.createOscillator(), amp = off.createGain();
    amp.gain.value = 0.25;
    const fx = createFx(off, { pitch: false });
    fx.apply({ ...FLAT, ...(set as object) }, true);
    osc.connect(amp).connect(fx.input);
    fx.output.connect(off.destination);
    osc.start();
    const buf = await off.startRendering();
    const lv = (c: number) => Array.from({ length: (seconds as number) * 4 }, (_, k) => Math.max(...buf.getChannelData(c).subarray(k * 12000 + 2000, k * 12000 + 6000)));
    return [lv(0), lv(1)];
  }, [SRC, set, seconds] as const);
  const [l0, r0] = await ears({}, 1);
  expect([l0[3], r0[3]]).toEqual([expect.closeTo(0.25, 2), expect.closeTo(0.25, 2)]);
  const [l1, r1] = await ears({ pan: 1 }, 1);
  expect(l1[3]).toBeLessThan(0.002);
  expect(r1[3]).toBeGreaterThan(0.24);
  expect(r1[3]).toBeLessThan(0.3); // (no jump in level)
  const [l2, r2] = await ears({ autoPan: true }, 8); // one trip: right at 2 s, left at 6 s
  expect([l2[8] < 0.02, r2[8] > 0.24, l2[24] > 0.24, r2[24] < 0.02]).toEqual([true, true, true, true]);
  expect(Math.abs(l2[16] - r2[16])).toBeLessThan(0.06); // (the middle at 4 s)

  await p.getByRole('button', { name: /^Sound: equalizer/ }).filter({ visible: true }).click();
  const pan = p.getByRole('slider', { name: 'Pan', exact: true });
  await pan.scrollIntoViewIfNeeded();
  await pan.focus();
  for (let i = 0; i < 4; i++) await p.keyboard.press('ArrowLeft');
  await expect(pan).toHaveAttribute('aria-valuetext', '20% left');
  for (let i = 0; i < 4; i++) await p.keyboard.press('ArrowRight');
  await expect(pan).toHaveAttribute('aria-valuetext', 'Center'); // (keys get through the middle)
  const auto = p.getByRole('checkbox', { name: /Auto pan/ });
  await p.locator('.xb-auto').click();
  await expect(auto).toBeChecked();
  await p.waitForTimeout(300);
  await shot(p, 'pan');
  await p.reload();
  await expect.poll(() => p.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}player/sound.ts`)).sound.get().autoPan, SRC)).toBe(true);
});

test('groups with a header each, sort inside them; replacing an own order asks first', async ({ browser }) => {
  one = await device(browser);
  const p = one.page;
  await songs(p, [tone(DIR, 'Amber Quay', 280, 40), tone(DIR, 'Love Signal', 320, 10), tone(DIR, 'Party Lane', 360, 30), tone(DIR, 'Party Radio', 400, 20)]);
  const seen = list(p);
  await pick(p, /^Sorted by/, 'Length');
  await pick(p, /^Grouped by/, 'Vibe');
  await expect.poll(async () => (await seen()).filter((x) => /Party|Love/.test(x) && x !== '# Love')).toEqual(['# Party', 'Party Radio', 'Party Lane', 'Love Signal']);
  await p.waitForTimeout(400);
  await shot(p, 'groups');
  // The music plays in the order on the screen.
  await row(p, 'Party Lane').click();
  const order = (await seen()).filter((x) => !x.startsWith('#'));
  expect(await p.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}player/player.ts`)).playerStore.get().queue.items.map((x: { id: string }) => x.id.match(/(Amber Quay|Love Signal|Party Lane|Party Radio)/)![1]) as string[], SRC)).toEqual(order);
  await p.reload();
  await expect(p.getByRole('button', { name: 'Grouped by: Vibe' }).filter({ visible: true })).toBeVisible({ timeout: 30_000 });
  await pick(p, /^Grouped by/, 'None');
  await expect.poll(seen).toEqual(['Love Signal', 'Party Radio', 'Party Lane', 'Amber Quay']);

  const down = async (t: string) => (await row(p, t).locator('.dr-grip').focus(), await p.keyboard.press('ArrowDown'));
  const ask = p.getByRole('alertdialog', { name: 'Replace your own order?' });
  await down('Love Signal'); // the first own order: nothing to lose, nothing asked
  await expect.poll(seen).toEqual(['Party Radio', 'Love Signal', 'Party Lane', 'Amber Quay']);
  await expect(ask).toHaveCount(0);
  await pick(p, /^Sorted by/, 'Title');
  await expect.poll(seen).toEqual(['Amber Quay', 'Love Signal', 'Party Lane', 'Party Radio']);
  await down('Amber Quay');
  await expect(ask).toBeVisible();
  await p.waitForTimeout(300);
  await shot(p, 'ask');
  await ask.getByRole('button', { name: 'Keep my order' }).click();
  await expect.poll(seen).toEqual(['Amber Quay', 'Love Signal', 'Party Lane', 'Party Radio']);
  await pick(p, /^Sorted by/, 'User picked');
  await expect.poll(seen).toEqual(['Party Radio', 'Love Signal', 'Party Lane', 'Amber Quay']);
  await pick(p, /^Sorted by/, 'Title');
  await expect.poll(seen).toEqual(['Amber Quay', 'Love Signal', 'Party Lane', 'Party Radio']);
  await down('Amber Quay');
  await ask.getByRole('button', { name: 'Replace it with this one' }).click();
  await expect.poll(seen).toEqual(['Love Signal', 'Amber Quay', 'Party Lane', 'Party Radio']);
  await expect(p.getByRole('button', { name: 'Sorted by: User picked' }).filter({ visible: true })).toBeVisible();
});

test('a drag on the sections lands under the pointer; a text box shows no highlight; the filter sheet is above everything', async ({ browser }) => {
  one = await device(browser);
  const p = one.page;
  await songs(p, [tone(DIR, 'Amber Quay', 280, 40), tone(DIR, 'Party Signal', 320, 200)]);
  await row(p, 'Party Signal').click();
  const bar = p.locator('.sx-a').filter({ visible: true }).first();
  await expect(bar).toBeVisible({ timeout: 60_000 }); // (once the song is measured)
  const at = () => p.evaluate(async (src) => { const s = (await import(/* @vite-ignore */ src + 'player/player.ts')).playerStore.get(); return s.position / s.duration; }, SRC);
  for (const share of [0.25, 0.75]) {
    const b = (await bar.boundingBox())!;
    const x = b.x + b.width * share;
    await p.mouse.move(x - 60, b.y + b.height / 2);
    await p.mouse.down();
    await p.mouse.move(x, b.y + b.height / 2, { steps: 5 });
    await p.mouse.up();
    await expect.poll(async () => Math.abs((await at()) - share)).toBeLessThan(0.02); // (it plays on meanwhile)
  }
  const box = p.getByRole('searchbox').or(p.locator('input[type=text], input:not([type])')).filter({ visible: true }).first();
  const look = () => box.evaluate((el) => { const c = getComputedStyle(el); return [c.outlineStyle, c.boxShadow, c.borderColor]; });
  const [, shadow, border] = await look();
  await box.focus();
  await p.waitForTimeout(300);
  expect(await look()).toEqual(['none', shadow, border]);

  await p.getByRole('button', { name: 'All filters' }).filter({ visible: true }).first().click();
  const sheet = p.locator('.fx-sheet').first();
  await expect(sheet).toBeVisible();
  await p.waitForTimeout(500);
  const covered = await sheet.evaluate((el) => { const r = el.getBoundingClientRect(); return [[0.5, 0.05], [0.5, 0.5], [0.5, 0.95]].filter(([x, y]) => !el.contains(document.elementFromPoint(r.left + r.width * x, Math.min(innerHeight - 2, r.top + r.height * y)))); });
  expect(covered).toEqual([]);
});
