import { expect, test, type Page } from '@playwright/test';
import { join as joinPath } from 'node:path';
import { SRC, device, join, openPanel, playing, songs, start, tone } from './helpers';

/** The recap after a session (src/together/recap, src/recap/session): every card on three screens, and a real session's end. */
const OUT = joinPath(import.meta.dirname, '.out', 'session-recap');
const show = (p: Page) => p.locator('.rc:not(.is-leaving)');
const card = (p: Page) => p.locator('.rc:not(.is-leaving) .rc-body');
const ask = (p: Page) => p.getByRole('alertdialog', { name: 'Keep listening here?' });
const tab = (p: Page, name: RegExp) => p.locator('nav button, [role=tab]', { hasText: name }).filter({ visible: true }).first().click();
const stored = (p: Page) => p.evaluate(async (src) => JSON.stringify((await (await (await import(/* @vite-ignore */ `${src}library/store.ts`)).libraryDb()).get('meta', 'sessionRecap')) ?? null), SRC);

/** The songs of the sample are in the library, with covers, and these sessions are kept. */
const seed = (p: Page, notes: Record<string, unknown>[], covers = true) =>
  p.evaluate(async ([src, notes, covers]) => {
    const s = await import(/* @vite-ignore */ `${src}__tests__/recap-sample.ts`), n = await import(/* @vite-ignore */ `${src}__tests__/session-sample.ts`), d = await (await import(/* @vite-ignore */ `${src}library/store.ts`)).libraryDb();
    const tx = d.transaction(['tracks', 'covers', 'folders', 'meta'], 'readwrite');
    tx.objectStore('folders').put({ id: 'sample', name: 'Sample', linkedAt: 1, lastScanAt: 1, trackCount: 40, handle: null });
    s.sampleTracks.forEach((t: { coverId: string }, i: number) => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="hsl(${200 + ((i * 53) % 160)} 45% 35%)"/><circle cx="150" cy="150" r="${40 + (i % 5) * 20}" fill="hsl(${200 + ((i * 53 + 40) % 160)} 70% 70%)"/></svg>`;
      tx.objectStore('covers').put({ id: `c${i}`, mime: 'image/svg+xml', bytes: new Blob([svg], { type: 'image/svg+xml' }), width: 300, height: 300 });
      tx.objectStore('tracks').put({ ...t, coverId: covers ? `c${i}` : null });
    });
    tx.objectStore('meta').put({ v: 1, open: {}, done: (notes as object[]).map((o) => ({ ...n.sampleNote(o), ...(o as { more?: object }).more })) }, 'sessionRecap');
    await tx.done;
  }, [SRC, notes, covers] as const);

test('the recap: every card fits on three screens, keys move it, its songs become a playlist, a deleted one can come back', async ({ browser }) => {
  test.setTimeout(300_000);
  const evening = new Date(new Date().getFullYear(), 0, 1, 18, 30).getTime();
  const game = [{ game: 'guess', name: 'Guess the song', at: 1, line: 'Nine songs, three rounds', table: [{ who: 'p0', name: 'Mia', points: '1,240' }, { who: 'me', name: 'Deep', points: '990' }, { who: 'p1', name: 'Jo', points: '410' }] }];
  for (const [name, viewport, big] of [['320', { width: 320, height: 568 }, true], ['390', { width: 390, height: 844 }, false], ['1440', { width: 1440, height: 900 }, true]] as const) {
    const { page: p, errors } = await device(browser, { viewport, ...(name !== '1440' ? { hasTouch: true, isMobile: true } : {}) });
    await seed(p, [{ from: evening, ...(big ? { songs: 41, people: 9 } : {}), more: { games: game, voice: 1500 } }, { from: evening - 9 * 86_400_000, id: 'B:1', code: 'B', songs: 6 }]);
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('.tg-seal', { timeout: 60_000 });
    await tab(p, /^Playlists/);
    const row = p.getByRole('button', { name: /^Your last session/ });
    await row.scrollIntoViewIfNeeded();
    await p.screenshot({ path: joinPath(OUT, `${name}-00-row.png`) });
    await row.click();
    await expect(card(p)).toHaveAttribute('data-card', 'start');
    await p.getByRole('button', { name: 'Hold this card' }).click();
    const seen: string[] = [];
    for (;;) {
      const id = (await card(p).getAttribute('data-card'))!;
      seen.push(id);
      await p.waitForTimeout(900);
      await p.screenshot({ path: joinPath(OUT, `${name}-${String(seen.length).padStart(2, '0')}-${id}.png`) });
      const over = await card(p).evaluate((el) => ({ wide: el.scrollWidth - el.clientWidth, tall: el.scrollHeight - el.clientHeight, list: [...el.querySelectorAll('.rc-scroll')].map((x) => ({ wide: x.scrollWidth - x.clientWidth, high: x.clientHeight })) }));
      // (no yellow words: paper white on the dark cards, ink on the light ones)
      const inks = await card(p).evaluate((el) => [...new Set([...el.querySelectorAll('h3, b, strong, small, p, em, button')].map((x) => getComputedStyle(x).color))]);
      expect.soft(inks, `${name} ${id}`).not.toContain('rgb(244, 226, 166)');
      expect.soft(over.wide, `${name} ${id}: wider than the card`).toBeLessThanOrEqual(1);
      expect.soft(over.tall, `${name} ${id}: taller than the card`).toBeLessThanOrEqual(1);
      for (const l of over.list) (expect.soft(l.wide, `${name} ${id}: its list is too wide`).toBeLessThanOrEqual(1), expect.soft(l.high, `${name} ${id}: no room for its list`).toBeGreaterThan(70));
      if (id === 'end') break;
      await p.keyboard.press('ArrowRight');
      await expect(card(p)).not.toHaveAttribute('data-card', id);
    }
    expect(seen).toEqual(['start', 'songs', 'brought', 'sound', 'cut', 'talk', 'loved', 'game-0', 'awards', 'end']);
    if (big) {
      // a list longer than the card moves with the keys
      for (let i = 0; i < seen.length - 2; i++) await p.keyboard.press('ArrowLeft');
      await expect(card(p)).toHaveAttribute('data-card', 'songs');
      await p.keyboard.press('ArrowDown');
      await expect.poll(() => p.locator('.rc-scroll').evaluate((x) => x.scrollTop)).toBeGreaterThan(50);
      for (let i = 0; i < seen.length - 2; i++) await p.keyboard.press('ArrowRight');
    }
    for (const names of [false, true]) {
      if (names) await p.getByRole('switch', { name: 'Their names in the picture' }).click();
      const down = p.waitForEvent('download');
      await p.getByRole('button', { name: 'Save a picture' }).click();
      await (await down).saveAs(joinPath(OUT, `${name}-picture${names ? '-names' : ''}.png`));
    }
    await p.getByRole('button', { name: /^Save the \d+ songs/ }).click();
    await expect(p.locator('.rc-say')).toContainText('in your playlists');
    await p.getByRole('button', { name: 'Delete recap' }).click();
    await expect(show(p)).toHaveCount(0);
    await expect(row).toContainText('23 Dec');
    await p.getByRole('button', { name: 'Undo' }).filter({ visible: true }).click();
    await expect(row).toContainText('1 Jan');
    await expect(p.getByText('Before that:')).toBeVisible();
    // Settings: all of them go
    await tab(p, /^Settings/);
    const clear = p.getByRole('button', { name: 'Delete session recaps (2)' });
    await clear.scrollIntoViewIfNeeded();
    await p.screenshot({ path: joinPath(OUT, `${name}-99-settings.png`) });
    await clear.click();
    await expect.poll(() => stored(p)).toBe('{"v":1,"open":{},"done":[]}');
    expect(errors).toEqual([]);
    await p.context().close();
  }
});

test('nothing of the picture names the others before it is asked for', async ({ browser }) => {
  const { page: p } = await device(browser);
  const said = await p.evaluate(async (src) => {
    const [n, b, c] = await Promise.all(['__tests__/session-sample.ts', 'recap/session/build.ts', 'recap/session/picture.ts'].map((x) => import(/* @vite-ignore */ src + x)));
    const out: string[] = [], real = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (t: string, ...a: [number, number]) { out.push(t); real.call(this, t, ...a); };
    const r = b.buildSession(n.sampleNote({})), texts: string[] = [];
    for (const names of [false, true]) (out.length = 0, await c.sessionPicture(r, names, () => null), texts.push(out.join('\n')));
    return texts;
  }, SRC);
  expect(said[0]).not.toMatch(/Mia|Jo\b|Alexandra/);
  expect(said[0]).toMatch(/together/);
  expect(said[1]).toMatch(/Mia/);
  // (the one who gets the picture is not "You")
  expect(said.join('\n')).not.toMatch(/\bYou\b/);
  expect(said[1]).toMatch(/Opening act: Deep/);
  await p.context().close();
});

const TITLES = ['Dry Lantern', 'Moth Lantern', 'Salt Wire'];
/** The notebook of a session that has run for nearly ten minutes: the real one goes on with it. */
const before = (p: Page) =>
  p.evaluate(async (src) => {
    const { recapStore } = await import(/* @vite-ignore */ `${src}together/recap/store.ts`), { newNote } = await import(/* @vite-ignore */ `${src}together/recap/writer.ts`);
    recapStore.goOn = async (code: string) => {
      const now = Date.now(), from = now - 600_000, play = (i: number) => ({ sid: `old${i}`, k: `band|early song ${i}|200`, t: `Early Song ${i}`, a: 'Band', ms: 200_000, by: 'old', at: from + i * 200_000, played: 200_000, last: 199 });
      return { ...newNote(code, 'host', 'x', from), until: now, together: 590_000, people: [{ id: 'old', name: 'Early Bird', here: 300_000, at: from, to: now }], songs: [play(0), play(1)] };
    };
  }, SRC);
type W = { __jukeboxLibrary: { shareTracks(t: unknown[]): Promise<{ took: string[] }>; play: { play(s: string[]): Promise<boolean> } } };
const position = (p: Page) => p.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}player/player.ts`)).playerStore.get().position as number, SRC);

test('a session ends: the question first, then the recap by itself; the music goes on; a removed guest has nothing', async ({ browser }) => {
  test.setTimeout(300_000);
  const dir = joinPath(OUT, 'tones'), all = await Promise.all([device(browser), device(browser), device(browser)]);
  const [H, G, R] = all.map((d) => d.page);
  await Promise.all([songs(H, TITLES.map((t, i) => tone(dir, t, 300 + i * 60, 150))), songs(G, [tone(dir, 'Low Orbit', 550)]), songs(R, [tone(dir, 'Low Orbit', 550)])]);
  const link = await start(H, 'Desk');
  // (`join` loads the page of the link: what is changed in a page comes after that)
  await join(G, link, 'Pocket', H);
  await join(R, link, 'Kiosk', H);
  const code = await H.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}together/sessionCore.ts`)).state.code as string, SRC);
  // The notebooks began with the session: this puts ten minutes into them.
  for (const p of [H, G, R]) {
    await before(p);
    await p.evaluate(async (src) => {
      const { live } = await import(/* @vite-ignore */ `${src}together/sessionCore.ts`), part = (await import(/* @vite-ignore */ `${src}together/parts/recap.part.ts`)).default;
      part.end({ how: 'silent', left: Promise.resolve() });
      await part.start(live.room, live, {});
    }, SRC);
  }
  await H.evaluate(async (src) => {
    const st = (await import(/* @vite-ignore */ `${src}library/store.ts`)).libraryStore.get(), w = window as unknown as W;
    await w.__jukeboxLibrary.play.play((await w.__jukeboxLibrary.shareTracks(st.tracks)).took);
  }, SRC);
  await expect.poll(() => playing(G), { timeout: 30_000 }).toBe(true);
  await G.locator('.tk-strip .rx-key').click();
  const tray = G.getByRole('dialog', { name: 'React' });
  await expect(tray).toBeVisible();
  await H.locator('.tk-strip .rx-key').click();
  await expect(H.getByRole('dialog', { name: 'React' })).toBeVisible();
  // (a moment is five seconds of the song, counted from its start: both react at the beginning of one)
  await expect.poll(() => G.evaluate(async (src) => ((await import(/* @vite-ignore */ `${src}together/sessionLib.ts`)).sessionLib.get()?.line()?.position ?? 9) % 5, SRC), { intervals: [100] }).toBeLessThan(1);
  for (let i = 0; i < 4; i++) await tray.getByRole('button', { name: 'Heart', exact: true }).click();
  await H.getByRole('dialog', { name: 'React' }).getByRole('button', { name: 'Star', exact: true }).click();
  await H.waitForTimeout(36_000);

  // The host takes one guest out: it is asked about the queue, and has no recap and no notebook.
  await H.evaluate(async (src) => {
    const { state } = await import(/* @vite-ignore */ `${src}together/sessionCore.ts`);
    await (await import(/* @vite-ignore */ `${src}together/session.ts`)).removeGuest(state.guests.find((g: { name: string }) => g.name === 'Kiosk').id);
  }, SRC);
  await expect(ask(R)).toBeVisible({ timeout: 20_000 });
  await ask(R).getByRole('button', { name: /^No/ }).click();
  await R.waitForTimeout(2500);
  await expect(show(R)).toHaveCount(0);
  expect(await stored(R)).not.toContain(code);

  await openPanel(H);
  await H.evaluate(async (src) => void (await import(/* @vite-ignore */ `${src}together/session.ts`)).endSession(), SRC);
  await expect(ask(G)).toBeVisible({ timeout: 20_000 });
  await expect(ask(H)).toBeVisible();
  await G.waitForTimeout(2500);
  await expect(show(G)).toHaveCount(0);
  await expect(show(H)).toHaveCount(0);

  await ask(G).getByRole('button', { name: 'Continue here' }).click();
  await ask(H).getByRole('button', { name: /^No/ }).click();
  for (const p of [G, H]) await expect(card(p)).toHaveAttribute('data-card', 'start', { timeout: 30_000 });
  await G.screenshot({ path: joinPath(OUT, 'real-guest.png') });
  // (the music goes on under it)
  expect(await playing(G)).toBe(true);
  const at = await position(G);
  await G.waitForTimeout(2000);
  expect(await position(G)).toBeGreaterThan(at + 1);
  for (const [p, mine] of [[G, 'Desk'], [H, 'you']] as const) {
    const seen: string[] = [];
    // (one press, one card: a card read too early would be passed by)
    const until = async (id: string) => {
      for (let at = (await card(p).getAttribute('data-card'))!; at !== id && at !== 'end'; at = (await card(p).getAttribute('data-card'))!) {
        seen.push(at);
        await p.keyboard.press('ArrowRight');
        await expect(card(p)).not.toHaveAttribute('data-card', at);
      }
      await expect(card(p), `after ${seen.join(', ')}`).toHaveAttribute('data-card', id);
    };
    await until('songs');
    const rows = card(p).locator('.rc-row');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(2)).toContainText('Dry Lantern');
    await expect(rows.nth(2)).toContainText(`added by ${mine}`);
    await until('loved');
    await expect(card(p)).toContainText('Dry Lantern');
    await expect(card(p).getByRole('img', { name: 'Heart, 4 times' })).toBeVisible();
    await expect(card(p).getByRole('button', { name: /^Hear that moment/ })).toBeVisible();
    await p.screenshot({ path: joinPath(OUT, `real-loved-${mine}.png`) });
  }
  const key = card(G).getByRole('button', { name: /^Hear that moment/ });
  await key.click();
  await expect.poll(() => playing(G)).toBe(true);
  await G.keyboard.press('Escape');
  await expect(show(G)).toHaveCount(0);
  await tab(G, /^Playlists/);
  await expect(G.getByRole('button', { name: /^Your last session/ })).toBeVisible();
  // who sent a reaction is not written down
  expect(JSON.parse(await stored(G)).done[0].moments[0]).toEqual({ sid: expect.any(String), slot: expect.any(Number), n: expect.any(Number), people: 2, others: 1, kinds: { heart: 4, star: 1 } });
  for (const d of all) expect(d.errors).toEqual([]);
  await Promise.all(all.map((d) => d.page.context().close()));
});

test('a door whose style sheet did not come asks for it again (Vite asks only once)', async ({ browser }) => {
  const { page: p, errors } = await device(browser);
  let down = true;
  await p.route('**/lost.css', (r) => (down ? r.abort() : r.fulfill({ contentType: 'text/css', body: '.lost { color: red }' })));
  const open = () =>
    p.evaluate(async (src) => {
      const w = window as unknown as { __door?: { get(): Promise<number> }; __asks?: number };
      // (the loader does what Vite's does: one link, once)
      w.__door ??= (await import(/* @vite-ignore */ `${src}lib/door.ts`)).door(async () => {
        w.__asks = (w.__asks ?? 0) + 1;
        if (w.__asks > 1) return 7;
        const l = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: new URL('lost.css', location.href).href });
        document.head.append(l);
        return new Promise<number>((ok, no) => ((l.onload = () => ok(7)), (l.onerror = () => no(new Error('Unable to preload CSS')))));
      });
      return w.__door!.get().then(String, (e: { why?: string }) => `shut: ${e.why}`);
    }, SRC);
  expect(await open()).toBe('shut: net');
  expect(await open()).toBe('shut: net'); // (still no line)
  down = false;
  expect(await open()).toBe('7');
  expect(await p.evaluate(() => [...document.querySelectorAll<HTMLLinkElement>('link[href$="lost.css"]')].map((l) => !!l.sheet))).toEqual([true]);
  expect(errors).toEqual([]);
  await p.context().close();
});
