import { expect, test, type Page } from '@playwright/test';
import { join as joinPath } from 'node:path';
import { device, join, rulesBroken, songs, SRC, start, tone } from './helpers';

/** Reactions of a session (together/react): two and three browsers. */
const OUT = joinPath(import.meta.dirname, '.out', 'react');
const key = (p: Page) => p.locator('.tk-strip .rx-key');
const tray = (p: Page) => p.getByRole('dialog', { name: 'React' });
const open = async (p: Page) => {
  if (!(await tray(p).isVisible())) await key(p).click();
  await expect(tray(p)).toBeVisible();
};
const press = async (p: Page, name: string, n = 1) => {
  for (let i = 0; i < n; i++) await tray(p).getByRole('button', { name, exact: true }).click();
};
/** Writes down every stamp that is drawn, and every number it gets: they are gone again in a few seconds. */
const watch = (p: Page) =>
  p.evaluate(() => {
    const w = window as unknown as { __rx: string[]; __rxMax: number };
    w.__rx = [];
    w.__rxMax = 0;
    const seen = new WeakMap<Element, string>();
    const look = () => {
      const all = [...document.querySelectorAll<HTMLElement>('.rx-s')];
      w.__rxMax = Math.max(w.__rxMax, all.filter((x) => !x.matches('.is-off')).length); // (one on its way out is no longer one)
      for (const s of all) {
        const t = `${s.classList.contains('is-big') ? 'BIG ' : ''}${s.dataset.k} ${s.querySelector('.rx-w')!.textContent}${s.querySelector('.rx-n')!.textContent}`;
        if (seen.get(s) !== t) (seen.set(s, t), w.__rx.push(t));
      }
    };
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
const drawn = (p: Page) => p.evaluate(() => (window as unknown as { __rx: string[] }).__rx);
const rules = (p: Page, f: string, ...a: unknown[]) =>
  p.evaluate(async ([src, f, a]) => ((await import(/* @vite-ignore */ src + 'together/hostRules.ts')).hostRules as Record<string, (...x: unknown[]) => void>)[f as string](...(a as unknown[])), [SRC, f, a] as const);
const member = (p: Page) => p.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'together/sessionCore.ts')).live.room.getSnapshot().me.memberId as string, SRC);
const facts = (p: Page) =>
  p.evaluate(async (src) => {
    const w = window as unknown as { __facts: unknown[] };
    w.__facts = [];
    (await import(/* @vite-ignore */ src + 'together/react/facts.ts')).reactFacts.on((f: unknown) => w.__facts.push(f));
  }, SRC);

test('reactions: three people. Each sees each, three with one stamp make a large one, the host can say no, a reload goes on', async ({ browser }) => {
  const [h, a, b] = [await device(browser), await device(browser), await device(browser)], all = [h.page, a.page, b.page];
  const asked: string[] = [];
  for (const p of all) p.on('request', (r) => /react\.door|react\/layer|react\.css/.test(r.url()) && asked.push(r.url()));
  await expect(key(h.page)).toHaveCount(0); // (nobody to react with)
  await songs(h.page, [tone(OUT, 'Tin Harbour', 330, 90)]);
  const link = await start(h.page, 'Desk');
  await join(a.page, link, 'Maya', h.page);
  await join(b.page, link, 'Ben', h.page);
  for (const p of all) await expect(key(p)).toBeVisible();
  expect(asked, 'the door is shut until somebody reacts').toEqual([]);
  // A song, so that there is a moment to remember.
  await h.page.evaluate(async (src) => {
    const { sessionLib } = await import(/* @vite-ignore */ src + 'together/sessionLib.ts'), { libraryStore } = await import(/* @vite-ignore */ src + 'library/store.ts');
    sessionLib.ui().add(libraryStore.get().tracks, 'next', null);
  }, SRC);
  await expect.poll(() => a.page.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'together/sessionLib.ts')).sessionLib.get()?.line()?.playing ?? false, SRC), { timeout: 60_000 }).toBe(true);
  for (const p of all) (await watch(p), await facts(p));
  await open(a.page);
  await press(a.page, 'Heart', 3);
  for (const p of [h.page, b.page]) await expect.poll(async () => (await drawn(p)).at(-1)).toBe('heart Maya×3');
  expect((await drawn(a.page)).at(-1)).toBe('heart You×3');
  await expect(h.page.locator('.sr-only[role=status]', { hasText: 'Maya: heart' })).toHaveCount(1);
  // The same press is the same moment of the same song on every device.
  const f = await Promise.all(all.map((p) => p.evaluate(() => (window as unknown as { __facts: { sid: string; sec: number; from: string; what: string; n: number }[] }).__facts)));
  expect(f.map((l) => [l.reduce((n, x) => n + x.n, 0), ...new Set(l.map((x) => `${x.sid === f[0][0].sid} ${x.from === f[0][0].from} ${x.what}`))])).toEqual(Array(3).fill([3, 'true true heart']));
  expect(Math.max(...f.map((l) => l[0].sec)) - Math.min(...f.map((l) => l[0].sec))).toBeLessThan(0.7);

  // Three people, one stamp: one large one on every screen.
  await Promise.all([h.page, b.page].map(open));
  await Promise.all(all.map((p) => press(p, 'Star')));
  for (const p of all) await expect.poll(async () => (await drawn(p)).some((x) => x.startsWith('BIG star 3 people'))).toBe(true);

  // The host says no to one: nobody sees it, the key says why, and the host is asked.
  await rules(h.page, 'setGuestPower', await member(a.page), 'P13', false);
  await expect(tray(a.page)).toContainText('Desk hasn’t allowed sending reactions');
  for (const p of all) await watch(p);
  await tray(a.page).getByRole('button', { name: /^Flame: Desk hasn’t allowed it/ }).click();
  await expect(a.page.locator('.px-toast')).toContainText('Desk hasn’t allowed');
  await tray(a.page).getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(h.page.locator('.tg-pop')).toContainText('Send reactions');
  await expect(tray(a.page)).toContainText('You asked Desk');
  expect((await Promise.all(all.map(drawn))).flat().filter((x) => x.startsWith('flame'))).toEqual([]);
  await h.page.getByRole('button', { name: 'Allow for Maya' }).click();
  await expect(tray(a.page).getByRole('button', { name: 'Flame', exact: true })).toBeVisible();
  await press(a.page, 'Flame');
  await expect.poll(async () => (await drawn(b.page)).at(-1)).toBe('flame Maya');

  // A reload: the same person goes on, and is heard.
  await a.page.reload();
  await key(a.page).click({ timeout: 40_000 });
  await watch(a.page);
  await expect.poll(async () => (await press(a.page, 'Note'), (await drawn(b.page)).includes('note Maya')), { timeout: 40_000, intervals: [1500] }).toBe(true);
  // The session ends: no key, no tray.
  await h.page.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'together/session.ts')).endSession(), SRC);
  await expect(key(h.page)).toHaveCount(0);
  await expect(key(a.page)).toHaveCount(0);
  await expect(tray(a.page)).toHaveCount(0);
  const sizes = await h.page.evaluate(() => (window as unknown as { __jukeboxTogether: { sizes(): Record<string, { n: number; max: number }> } }).__jukeboxTogether.sizes()['jb.react']);
  expect(sizes.max).toBeLessThan(400);
  for (const p of all) expect(await rulesBroken(p)).toEqual([]);
  expect([...h.errors, ...a.errors, ...b.errors]).toEqual([]);
});

test('reactions: a changed app that floods is cut, the own hand is slowed down', async ({ browser }) => {
  const h = await device(browser), g = await device(browser);
  // (the flooding app: this app without its own limit)
  await g.page.route(/\/together\/react\/limits\.ts/, async (r) => {
    const res = await r.fetch(), text = await res.text();
    const cut = text.replace(/(GATHER_MS|SEND_EVERY_MS) = \d+/g, '$1 = 1').replace(/if \(left < 1[^\n]*/, '');
    expect(cut).not.toBe(text);
    await r.fulfill({ response: res, body: cut });
  });
  const link = await start(h.page, 'Desk');
  await join(g.page, link, 'Pocket', h.page);
  await expect(key(g.page)).toBeVisible();
  await watch(h.page);
  await expect(key(h.page)).toBeVisible();
  await g.page.evaluate(async (src) => {
    const { reactions } = await import(/* @vite-ignore */ src + 'together/react/store.ts'), { KINDS } = await import(/* @vite-ignore */ src + 'together/react/protocol.ts');
    for (let i = 0; i < 200; i++) (reactions.tap(KINDS[i % 8]), await new Promise((r) => setTimeout(r, 10)));
  }, SRC);
  const log = () => h.page.evaluate(() => /reactions: (.*)/.exec((window as unknown as { __jukeboxTogether: { debugLog(): string } }).__jukeboxTogether.debugLog())![1]);
  await expect.poll(async () => Number(/(\d+) left out/.exec(await log())![1])).toBeGreaterThan(80);
  const n = (await drawn(h.page)).length;
  expect(n).toBeGreaterThan(0);
  expect(n).toBeLessThanOrEqual(24); // (at most 12 in each 2 s, and it lasts a little longer than 2)
  expect(await h.page.evaluate(() => (window as unknown as { __rxMax: number }).__rxMax)).toBeLessThanOrEqual(6);
  // The host's own app lets 6 through at once.
  await open(h.page);
  await h.page.evaluate(() => {
    const k = document.querySelector<HTMLElement>('.rx-k')!;
    for (let i = 0; i < 30; i++) k.click();
  });
  await expect.poll(async () => (await drawn(h.page)).at(-1)).toBe('heart You×6');
  expect([...h.errors, ...g.errors]).toEqual([]);
});

test('reactions: 320 px, keys only, reduced motion, switched off on this device', async ({ browser }) => {
  const h = await device(browser, { viewport: { width: 320, height: 640 }, reducedMotion: 'reduce' }), g = await device(browser, { viewport: { width: 390, height: 800 } });
  await songs(h.page, [tone(OUT, 'Tin Harbour', 330, 90)]);
  const link = await start(h.page, 'Desk');
  await join(g.page, link, 'Pocket', h.page);
  const p = h.page;
  await key(p).focus();
  await p.keyboard.press('Enter');
  await expect(tray(p).getByRole('button', { name: 'Heart' })).toBeFocused();
  const box = await tray(p).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { in: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, wide: el.scrollWidth - el.clientWidth, small: [...el.querySelectorAll<HTMLElement>('button, label')].map((b) => Math.min(b.offsetWidth, b.offsetHeight)).filter((n) => n < 36) };
  });
  expect(box).toEqual({ in: true, wide: 0, small: [] });
  expect(await p.locator('.tk-strip').evaluate((el) => [el.scrollWidth - el.clientWidth, document.documentElement.scrollWidth])).toEqual([0, 320]);
  await expect(key(p)).toHaveAccessibleName('React');
  await p.keyboard.press('Tab');
  await p.keyboard.press('Enter');
  await watch(g.page);
  await expect(p.locator('.rx-row')).toHaveText('You: flame');
  await open(g.page);
  await press(g.page, 'Clap', 2);
  await expect(p.locator('.rx-row', { hasText: 'Pocket: clap ×2' })).toBeVisible();
  // Nothing moves: no stamp flies, and what fades fades only.
  await expect(p.locator('.rx-s')).toHaveCount(0);
  expect(await p.evaluate(() => document.querySelector('.rx')!.getAnimations({ subtree: true }).flatMap((a) => (a.effect as KeyframeEffect).getKeyframes()).filter((k) => 'transform' in k).length)).toBe(0);
  await expect(p.locator('.rx-row')).toHaveCount(0, { timeout: 8000 });
  await p.keyboard.press('Escape');
  await expect(tray(p)).toHaveCount(0);
  await expect(key(p)).toBeFocused();
  // In Now Playing: the key is there, the tray opens over the stage, Escape closes only the tray.
  await p.locator('.mx-sw button', { hasText: 'Local' }).filter({ visible: true }).first().click();
  await p.locator('.px-row', { hasText: 'Tin Harbour' }).filter({ visible: true }).first().click();
  await p.getByRole('button', { name: 'Open now playing' }).first().click();
  const np = p.locator('.px-np');
  await np.getByRole('button', { name: 'React' }).click();
  await expect(np.getByRole('dialog', { name: 'React' })).toBeVisible();
  await press(g.page, 'Star');
  await expect(np.locator('.rx-row', { hasText: 'Pocket: star' })).toBeVisible();
  await p.keyboard.press('Escape');
  await expect(tray(p)).toHaveCount(0);
  await expect(np).toBeVisible();
  // Off on this device: nothing is drawn here, and the others still see what this one sends.
  await np.getByRole('button', { name: 'React' }).click();
  await tray(p).getByLabel('Show reactions here').uncheck();
  await press(g.page, 'Star');
  await press(p, 'Tear');
  await expect.poll(async () => (await drawn(g.page)).includes('tear Desk')).toBe(true);
  await expect(p.locator('.rx')).toHaveCount(0);
  expect([...h.errors, ...g.errors]).toEqual([]);
});
