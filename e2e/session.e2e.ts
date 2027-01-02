import { expect, test, type Page } from '@playwright/test';
import { join as joinPath } from 'node:path';
import { SRC, closePanel, device, header, join, openPanel, playing, row, rulesBroken, songs, start, together, tone, type Device } from './helpers';

/**
 * Listen together on two devices (two browser profiles on one machine, our own relay): the things that broke for real
 * users and must not break again. Each bug the user reports becomes a check here first (2026-12-21).
 */
const DIR = joinPath(import.meta.dirname, '.out', 'tones');
const HOST_SONGS = [tone(DIR, 'Tin Harbour', 330), tone(DIR, 'Salt Wire', 440)];
const GUEST_SONGS = [tone(DIR, 'Low Orbit', 550)];

let host: Device, guest: Device;
test.afterEach(async () => {
  // (no page may crash along the way)
  expect(host?.errors ?? []).toEqual([]);
  expect(guest?.errors ?? []).toEqual([]);
  // (and the screens never showed one side for long while the device was on the other: src/together/invariants.ts)
  for (const d of [host, guest]) if (d) expect(await rulesBroken(d.page)).toEqual([]);
  await host?.page.context().close();
  await guest?.page.context().close();
});

test('a guest gets in quickly, both run the same version, and the header follows the page', async ({ browser }) => {
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  await Promise.all([songs(H, HOST_SONGS), songs(G, GUEST_SONGS)]);
  const link = await start(H, 'Desk');
  const t0 = Date.now();
  await join(G, link, 'Pocket', H);
  // 2026-12-21: a version message that bounced between the two devices slowed every join from 9 s to 34 s.
  expect(Date.now() - t0).toBeLessThan(30_000);
  // The same build on both: no "older version" notice once the 8 s wait for the other's version is over.
  await H.waitForTimeout(9000);
  for (const p of [H, G]) await expect(p.locator('body')).not.toContainText('older version');

  // 2026-12-21 "when i open other playlists, toggle in header stays on remote, should become local"
  await H.locator('.mx-sw button', { hasText: 'Remote' }).filter({ visible: true }).first().click();
  await expect.poll(() => header(H)).toMatchObject({ pressed: 'Remote', title: 'Remote Mix', search: 'Search the remote mix…' });
  await H.locator('nav button, [role=tab]', { hasText: /^Playlists/ }).filter({ visible: true }).first().click();
  if (/Remote Mix/.test((await header(H)).title ?? '')) await H.keyboard.press('Escape');
  await H.locator('[aria-label^="Open"], .pl-card, .px-card').filter({ visible: true }).filter({ hasNotText: /Remote mix/ }).first().click();
  await expect.poll(async () => (await header(H)).pressed).toBe('Local');

  // 2026-12-21 "when i click guest's library, search says search in remote whatever, should say search in guest's library"
  await H.locator('.mx-sw button', { hasText: 'Remote' }).filter({ visible: true }).first().click();
  await H.locator('button', { hasText: /Pocket.s library/ }).filter({ visible: true }).first().click();
  await expect.poll(() => header(H)).toMatchObject({ pressed: 'Remote', title: 'Pocket’s library', search: 'Search Pocket’s library…' });
  await H.locator('button', { hasText: /Pocket.s library/ }).filter({ visible: true }).first().click();
  await expect.poll(() => header(H)).toMatchObject({ title: 'Remote Mix', search: 'Search the remote mix…' });
  // The switch is in the header's corner, in one place on both pages, open or folded, on a PC and on a phone.
  const sw = () => H.evaluate(() => { const r = [...document.querySelectorAll('.hd-corner .mx-sw')].find((e) => e.getClientRects().length)!.getBoundingClientRect(); return [Math.round(r.right), Math.round(r.top)]; });
  for (const [width, height, name] of [[1440, 900, 'pc'], [360, 740, 'phone']] as const) {
    await H.setViewportSize({ width, height });
    for (const folded of [false, true]) {
      await H.waitForTimeout(400);
      const far = await sw();
      await H.screenshot({ path: joinPath(import.meta.dirname, '.out', `hd-remote-${name}${folded ? '-mini' : ''}.png`) });
      await H.locator('.hd .mx-sw button', { hasText: 'Local' }).click();
      await H.waitForTimeout(500);
      expect(await sw(), `${name}, folded: ${folded}`).toEqual(far);
      await H.locator('.hd .mx-sw button', { hasText: 'Remote' }).click();
      await H.waitForTimeout(500);
      await H.locator('.hd-chev').click();
    }
  }
});

test('the guest hears the host’s song and pauses it for everyone; one press is one change', async ({ browser }) => {
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  await Promise.all([songs(H, HOST_SONGS), songs(G, GUEST_SONGS)]);
  const link = await start(H, 'Desk');
  await join(G, link, 'Pocket', H);
  expect(await share(H)).toHaveLength(2);

  // Everything flows through the remote mix: the host plays it from there.
  await H.locator('.mx-sw button', { hasText: 'Remote' }).filter({ visible: true }).first().click();
  await row(H, 'Salt Wire').click();
  await expect(G.locator('.pb .pb-title').first()).toContainText('Salt Wire', { timeout: 30_000 });
  await expect.poll(() => playing(H)).toBe(true);

  await closePanel(G);
  await G.locator('.pb-transport .px-play').first().click();
  await expect.poll(() => playing(H), { timeout: 10_000 }).toBe(false);
  await G.locator('.pb-transport .px-play').first().click();
  await expect.poll(() => playing(H), { timeout: 10_000 }).toBe(true);

  // 2026-12-23 (a long pause after every skip): the song that comes next is on the guest before its turn.
  const nextIsHere = () =>
    G.evaluate(() => {
      const w = window as unknown as { __jukeboxSync?: { mode(): string; coming(): { next: string[] }; nowNext(): { now: string | null; next: string | null } }; __jukeboxBytes?: { fetchStats(sid: string): { complete: boolean; running: unknown; failed: unknown; held: number } | null; me(): string }; __jukeboxLibrary?: { list(): { rows: { title: string; src: { sid: string; owner: string }[] }[] } } };
      const nn = w.__jukeboxSync?.nowNext();
      const src = (sid?: string | null) => w.__jukeboxLibrary?.list().rows.find((r) => r.src[0].sid === sid);
      const next = nn?.next ?? null;
      const own = src(next)?.src[0].owner === w.__jukeboxBytes?.me();
      const st = next ? w.__jukeboxBytes?.fetchStats(next) ?? null : null;
      return { here: !!next && (own || !!st?.complete), now: src(nn?.now)?.title, next: src(next)?.title, own, mode: w.__jukeboxSync?.mode(), st: JSON.stringify(st) };
    });
  await G.evaluate(() => {
    const w = window as unknown as { __jukeboxSync: { nowNext(): { now: string | null }; enqueue(sids: string[], where: 'next'): boolean }; __jukeboxLibrary: { list(): { rows: { src: { sid: string; owner: string }[] }[] }; me(): string } };
    const other = w.__jukeboxLibrary.list().rows.map((r) => r.src[0]).find((x) => x.sid !== w.__jukeboxSync.nowNext().now && x.owner !== w.__jukeboxLibrary.me());
    w.__jukeboxSync.enqueue([other!.sid], 'next'); // the guest's "Play next"
  });
  await expect.poll(async () => { const s = await nextIsHere(); return s.here && !s.own ? 'here' : s; }, { timeout: 15_000 }).toBe('here'); // (else: what the guest has)

  // A guest "next" moves the mix by one song (ANALYSIS.md X1: a copy handed over twice must not skip two).
  // 2026-12-22: under load (two tests at once) this saw two moves. The songs are 20 s long, so one can end by itself
  // while the press is on its way: that is a second, real move. The host's log tells them apart: the press must be
  // applied exactly once, and every move beyond one must be a song that ended by itself.
  const now = () => H.evaluate(() => (window as unknown as { __jukeboxSync?: { nowNext(): { now: string | null } } }).__jukeboxSync?.nowNext().now ?? null);
  const hostLog = () => H.evaluate(() => (window as unknown as { __jukeboxTogether: { debugLog(): string } }).__jukeboxTogether.debugLog());
  const count = (text: string, re: RegExp) => text.split('\n').filter((x) => re.test(x)).length;
  const log0 = await hostLog();
  const before = await now();
  const queue = await H.evaluate(() => (window as unknown as { __jukeboxLibrary?: { list(): { rows: { src: { sid: string }[] }[] } } }).__jukeboxLibrary?.list().rows.map((r) => r.src[0].sid) ?? []);
  await G.evaluate(() => (window as unknown as { __jukeboxSync?: { request(op: string): void } }).__jukeboxSync?.request('next'));
  await expect.poll(now, { timeout: 10_000 }).not.toBe(before);
  await H.waitForTimeout(1500);
  const log1 = await hostLog();
  const NEXT = /sync: guest request.*"op":"next"/;
  expect(count(log1, NEXT) - count(log0, NEXT)).toBe(1); // the press, applied once
  const ends = count(log1, /sync: song end/) - count(log0, /sync: song end/);
  expect(Math.abs(queue.indexOf((await now())!) - queue.indexOf(before!))).toBeLessThanOrEqual(1 + ends);

  // The guest's own side stays its own: on Local its bar is empty, the mix goes on for the host.
  await G.locator('.mx-sw button', { hasText: 'Local' }).filter({ visible: true }).first().click();
  await expect(G.locator('.pb')).toContainText('Nothing plays on Local');
  await expect.poll(() => playing(H)).toBe(true);
  expect((await together(G))?.view).toBe('live');
});

type Win = { __jukeboxLibrary: { list(): { total: number; rows: { title: string; src: { sid: string }[] }[] }; enqueue(s: string[], w: 'next' | 'end'): boolean; modes(): { repeat: string } | null; queue(): { next: { sid: string; ti: string; h?: boolean }[] } | null } };
const waiting = (p: Page) => p.evaluate(() => ((window as unknown as Win).__jukeboxLibrary.queue()?.next ?? []).map((x) => `${x.h ? '*' : ''}${x.ti}`));

test('the guest hears the owner’s wired effects (M15), read only; when the host allows it, it changes them, sliders and wires', async ({ browser }) => {
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  await songs(H, HOST_SONGS);
  await join(G, await start(H, 'Desk'), 'Pocket', H);
  await share(H);
  await H.locator('.mx-sw button', { hasText: 'Remote' }).filter({ visible: true }).first().click();
  await row(H, 'Salt Wire').click();
  await expect(G.locator('.pb .pb-title').first()).toContainText('Salt Wire', { timeout: 30_000 });
  await H.evaluate(async (src) => {
    const { READY } = await import(/* @vite-ignore */ `${src}player/graph/ready.ts`);
    (await import(/* @vite-ignore */ `${src}player/sound.ts`)).sound.set({ on: true, graph: READY.find((r: { graph: { name: string } }) => r.graph.name === 'Chopper').graph });
  }, SRC);
  const heard = () => G.evaluate(async (src) => ((await import(/* @vite-ignore */ `${src}player/player.ts`)).heardSound() as { graph?: { name?: string; nodes: { t: string }[] } }).graph ?? null, SRC);
  await expect.poll(async () => (await heard())?.name, { timeout: 20_000 }).toBe('Chopper');
  expect((await heard())!.nodes.map((n) => n.t)).toEqual(['tremolo']);
  await closePanel(G);
  await G.getByRole('button', { name: /^Sound: equalizer/ }).filter({ visible: true }).click();
  await expect(G.locator('.er-now')).toContainText('Chopper');
  await expect(G.locator('.er-open')).toHaveCount(0);

  // 2026-12-28 "Should guests be able to change effects when the host allows it? yep"
  const theirs = (p: Page) => p.evaluate(async (src) => { const s = (await import(/* @vite-ignore */ `${src}player/sound.ts`)).sound.get(); return { reverb: s.reverb as number, graph: (s.graph?.name ?? null) as string | null }; }, SRC);
  const own = await theirs(G);
  await G.getByRole('button', { name: 'Ask Desk to let you change it' }).click();
  await openPanel(H);
  await H.getByRole('button', { name: 'Allow for Pocket' }).click();
  await expect(G.locator('.ss-owner')).not.toHaveClass(/is-locked/, { timeout: 10_000 });
  await G.locator('.ss-owner').getByRole('slider', { name: /^Reverb/ }).first().press('PageUp');
  await expect.poll(async () => (await theirs(H)).reverb, { timeout: 10_000 }).toBeGreaterThan(0.05);
  expect((await theirs(H)).graph).toBe('Chopper'); // (the wires stay)
  await expect(H.getByText('Pocket changed your effects')).toBeVisible();
  await G.screenshot({ path: joinPath(import.meta.dirname, '.out', 'their-sound.png') });
  await G.locator('.er-open').click();
  const page = G.getByRole('dialog', { name: /Chopper/ });
  await expect(page.locator('.ae-kicker')).toHaveText('Desk’s effects');
  const other = page.getByRole('group', { name: 'Ready-made effects' }).locator('button:not([aria-pressed="true"])').first();
  const name = (await other.textContent())!;
  await other.click();
  await expect.poll(async () => (await theirs(H)).graph, { timeout: 10_000 }).toBe(name);
  await expect.poll(async () => (await heard())?.name, { timeout: 10_000 }).toBe(name);
  await G.waitForTimeout(500);
  await G.screenshot({ path: joinPath(import.meta.dirname, '.out', 'their-effects.png') });
  await G.getByRole('button', { name: 'Remove all' }).click();
  await expect.poll(async () => (await theirs(H)).graph, { timeout: 10_000 }).toBeNull();
  expect(await theirs(G)).toEqual(own); // (the guest's own sound was never touched)
  // The host takes it back: the editor closes.
  await H.evaluate(() => { const l = (window as unknown as { __jukeboxLibrary: { setGuest(m: string, p: string, v: boolean): void; people(): { id: string; host?: boolean }[] } }).__jukeboxLibrary; l.setGuest(l.people().find((x) => !x.host)!.id, 'P11', false); });
  await expect(G.locator('.ae')).toHaveCount(0, { timeout: 10_000 });
});

test('Play next is a part of its own in the queue; songs are dragged inside it, into it and out of it', async ({ browser }) => {
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  const four = ['Tin Harbour', 'Salt Wire', 'Moth Lantern', 'Dry Lantern'].map((t, i) => tone(DIR, t, 300 + i * 60, 90));
  await songs(H, four);
  await row(H, 'Dry Lantern').click();
  const link = await start(H, 'Desk');
  await join(G, link, 'Pocket', H);
  await H.locator('.mx-sw button', { hasText: 'Remote' }).filter({ visible: true }).first().click();
  // A session starts with an empty mix, also while the host's own list plays; that list is one press away.
  const total = () => H.evaluate(() => (window as unknown as Win).__jukeboxLibrary.list().total);
  await H.waitForTimeout(4000);
  expect(await total()).toBe(0);
  await H.getByRole('button', { name: 'Import local queue · 4 songs' }).filter({ visible: true }).click();
  const ask = H.getByRole('alertdialog', { name: 'Import local queue' });
  await expect(ask.getByRole('radio')).toHaveCount(3); // (an empty remote queue: nothing to replace or add to)
  await expect(ask.getByRole('switch')).toBeChecked();
  await H.waitForTimeout(400);
  await H.screenshot({ path: joinPath(import.meta.dirname, '.out', 'import-empty.png') });
  await ask.getByRole('button', { name: 'Import', exact: true }).click();
  await expect.poll(total).toBe(4);
  await expect(H.locator('.pb .pb-title').first()).toContainText('Dry Lantern'); // (the current local song plays for everyone)
  await expect.poll(async () => (await waiting(H)).length, { timeout: 15_000 }).toBe(3);
  expect(await H.evaluate(() => (window as unknown as Win).__jukeboxLibrary.modes()?.repeat)).toBe('all'); // (the mix loops by itself)

  await H.locator('.pb-fan-btn').click();
  const card = H.locator('.pb-qcard');
  await expect(card).toContainText('Play next');
  await expect(card).toContainText('Drag songs up here');
  const drag = async (title: string, onto: string, where: 'above' | 'below') => {
    const grip = card.locator('li[data-drag]', { hasText: title }).locator('.dr-grip');
    // (the third song lies below the card's edge; and while the card still rises it cannot be pressed: the browser's page transition)
    await grip.evaluate((el) => el.closest('li')!.scrollIntoView({ block: 'nearest' }));
    await expect.poll(() => grip.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })).toBe(true);
    const g = (await grip.boundingBox())!;
    const t = (await card.locator('li', { hasText: onto }).first().boundingBox())!;
    await H.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await H.mouse.down();
    await H.mouse.move(g.x + 4, g.y + 20, { steps: 4 });
    await H.mouse.move(g.x + 4, where === 'above' ? t.y + 2 : t.y + t.height - 2, { steps: 12 });
    await expect(H.locator('.dr-ghost, .is-held').first()).toBeVisible();
    await H.screenshot({ path: joinPath(import.meta.dirname, '.out', `drag-${title.replace(/ /g, '-')}.png`) });
    await H.mouse.up();
    await H.waitForTimeout(500);
  };
  const [a, b, c] = await waiting(H);
  await drag(b, 'After that', 'above'); // from the list up into Play next
  await expect.poll(() => waiting(H)).toEqual([`*${b}`, a, c]);
  await drag(c, b, 'above'); // before the one that is there
  await expect.poll(() => waiting(H)).toEqual([`*${c}`, `*${b}`, a]);
  await expect.poll(() => waiting(G)).toEqual([`*${c}`, `*${b}`, a]); // every device sees it
  await drag(c, a, 'below'); // and back into the list
  await expect.poll(() => waiting(H)).toEqual([`*${b}`, a, c]);
  // Keys: Down on the grip; the playing song never changed (a drop is not a press on the row)
  await card.locator('li[data-drag]', { hasText: a }).locator('.dr-grip').focus();
  await H.keyboard.press('ArrowDown');
  await expect.poll(() => waiting(H)).toEqual([`*${b}`, c, a]);
  await expect.poll(() => playing(H)).toBe(true);
});

test('the remote queue: import this device’s own queue, replace it or add to its end; a guest is asked now or next', async ({ browser }) => {
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  const names = ['Tin Harbour', 'Salt Wire', 'Moth Lantern', 'Dry Lantern', 'Low Orbit'];
  await songs(H, names.map((t, i) => tone(DIR, t, 300 + i * 60, 90)));
  const sorted = [...names].sort();
  await row(H, sorted[2]).click();
  const link = await start(H, 'Desk');
  await join(G, link, 'Pocket', H);
  // The song count never lies over the Local | Remote switch, however many songs and however wide the window.
  for (const width of [1920, 1440, 1280, 1024, 800]) {
    await H.setViewportSize({ width, height: 900 });
    for (const n of ['5', '888', '1110', '8888', '88888']) {
      const gap = await H.evaluate(async (n) => {
        const r = document.querySelector<HTMLElement>('.ax-card .ax-rank')!;
        const was = [r.textContent, r.className] as const;
        r.textContent = n;
        r.className = r.className.replace(/ax-rank-d\d/, `ax-rank-d${n.length}`);
        await new Promise((f) => setTimeout(f, 120)); // (its size is measured, then used)
        const a = [...document.querySelectorAll('.ax-card .mx-sw')].find((e) => e.getClientRects().length)!.getBoundingClientRect(), b = r.getBoundingClientRect();
        [r.textContent, r.className] = was;
        return a.bottom <= b.top || a.top >= b.bottom ? 99 : Math.round(b.left - a.right);
      }, n);
      expect(gap, `${n} songs at ${width}px`).toBeGreaterThanOrEqual(8);
    }
  }
  await H.setViewportSize({ width: 1440, height: 900 });
  await H.evaluate(() => { const r = document.querySelector<HTMLElement>('.ax-card .ax-rank')!; r.textContent = '1110'; r.className = r.className.replace(/ax-rank-d\d/, 'ax-rank-d4'); });
  await H.waitForTimeout(200);
  await H.screenshot({ path: joinPath(import.meta.dirname, '.out', 'count.png'), clip: { x: 0, y: 0, width: 1440, height: 300 } });
  await H.locator('.mx-sw button', { hasText: 'Remote' }).filter({ visible: true }).first().click();
  const ask = H.getByRole('alertdialog', { name: 'Import local queue' });
  const line = (p: Page) => p.evaluate(() => {
    const l = (window as unknown as { __jukeboxLibrary: { queue(): { ord: string[]; i: number } | null; list(): { rows: { title: string; src: { sid: string }[] }[] } } }).__jukeboxLibrary;
    const q = l.queue();
    return (q?.ord ?? []).map((s, i) => (i === q!.i ? '>' : '') + (l.list().rows.find((r) => r.src.some((x) => x.sid === s))?.title ?? '?'));
  });
  const open = () => H.locator('button', { hasText: /^Import local queue/ }).filter({ visible: true }).first().click();

  await open();
  await ask.getByRole('radio', { name: /Current song only/ }).click();
  await expect(ask.getByRole('switch')).toHaveCount(0); // (only the entire queue has a place to start at)
  await ask.getByRole('button', { name: 'Import', exact: true }).click();
  await expect.poll(() => line(H), { timeout: 20_000 }).toEqual([`>${sorted[2]}`]);

  // There is one now: replace, or to the end.
  await H.waitForTimeout(1200);
  await open();
  await expect(ask.getByRole('radio', { name: 'Replace queue' })).toBeChecked();
  await ask.getByRole('radio', { name: 'Add to end' }).click();
  await expect(ask.getByRole('switch')).toHaveCount(0);
  await ask.getByRole('radio', { name: /Current and future/ }).click();
  await H.waitForTimeout(400);
  await H.screenshot({ path: joinPath(import.meta.dirname, '.out', 'import-end.png') });
  await ask.getByRole('button', { name: 'Add to the end' }).click();
  await expect.poll(() => line(H), { timeout: 20_000 }).toEqual([`>${sorted[2]}`, sorted[3], sorted[4]]);
  await H.waitForTimeout(1200);
  await open();
  await expect(ask.getByRole('switch')).toBeChecked();
  await ask.getByRole('button', { name: 'Replace the remote queue' }).click();
  const all = sorted.map((t, i) => (i === 2 ? `>${t}` : t));
  await expect.poll(() => line(H), { timeout: 20_000 }).toEqual(all);
  await expect.poll(() => line(G)).toEqual(all);
  await H.waitForTimeout(500);
  await H.screenshot({ path: joinPath(import.meta.dirname, '.out', 'remote-page.png') });

  // The guest taps a song further down: now, or next.
  await G.locator('.mx-sw button', { hasText: 'Remote' }).filter({ visible: true }).first().click();
  await G.locator('.pb-fan-btn').click();
  const card = G.locator('.pb-qcard');
  await G.waitForTimeout(700);
  await card.locator('li.px-q-row', { hasText: sorted[4] }).getByText(sorted[4]).first().click(); // (the next round names it too)
  const pop = G.getByRole('dialog', { name: /now or next/ });
  await G.waitForTimeout(300);
  await G.screenshot({ path: joinPath(import.meta.dirname, '.out', 'remote-ask.png') });
  await pop.getByRole('button', { name: 'Play next' }).click();
  await expect.poll(() => waiting(H)).toEqual([`*${sorted[4]}`, sorted[3]]);
  await card.getByRole('button', { name: 'Search the queue' }).click();
  await card.getByRole('searchbox').fill(sorted[3].split(' ')[0]);
  await expect(card.locator('.px-q-row')).toHaveCount(1);
  await expect.poll(() => playing(H)).toBe(true);
});

test('one person in two browsers is one guest after one press', async ({ browser }) => {
  test.setTimeout(240_000); // (three browsers one after another)
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  const names = () => H.locator('.tg-people li').allInnerTexts();
  const link = await start(H, 'Desk');
  // The link opened inside another app, left with Back, then opened in the real browser: nothing connects the two but the name.
  const inApp = await device(browser);
  await join(inApp.page, link, 'Pocket', H);
  await inApp.page.goto('about:blank'); // (left, as with Back)
  await inApp.page.context().close();
  await openPanel(H);
  await expect(H.locator('.tg-people li')).toContainText('Offline', { timeout: 60_000 });
  await closePanel(H);
  await join(G, link, 'Pocket', H); // (its helper presses the main key: "Same person, let in")
  await openPanel(H);
  await expect.poll(names, { timeout: 15_000 }).toHaveLength(1);
  await expect(H.locator('.tg-people li')).toContainText('Connected directly');
  expect((await together(G))?.view).toBe('live');
});

test('any guest can be removed, also an offline one', async ({ browser }) => {
  test.setTimeout(240_000); // (three browsers one after another)
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  const link = await start(H, 'Desk');
  await join(G, link, 'Pocket', H);
  await openPanel(H);
  // Remove is on the row, asks once, and works for a guest who is here.
  await H.getByRole('button', { name: 'Remove Pocket…' }).click();
  await expect(H.locator('.tg-people')).toContainText('can’t come back into this session');
  await H.getByRole('button', { name: 'Remove Pocket', exact: true }).click();
  await expect(H.locator('.tg-people')).toHaveCount(0);
  await expect.poll(async () => (await together(G))?.view, { timeout: 15_000 }).toBe('ended');

  // And for one who is not: it may ask again later.
  const other = await device(browser);
  await join(other.page, link, 'Cove', H);
  await other.page.goto('about:blank'); // (left, as with Back)
  await other.page.context().close();
  await openPanel(H);
  await expect(H.locator('.tg-people li')).toContainText('Offline', { timeout: 60_000 });
  await H.screenshot({ path: test.info().outputPath('guests.png') });
  await H.getByRole('button', { name: 'Remove Cove, offline…' }).click();
  await H.getByRole('button', { name: 'Remove Cove', exact: true }).click();
  await expect(H.locator('.tg-people')).toHaveCount(0);
});

test('a guest comes back without its files: the host serves the song it shared, and the guest hears it again', async ({ browser }) => {
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  const long = tone(DIR, 'Low Orbit Long', 550, 120);
  await Promise.all([songs(H, HOST_SONGS), songs(G, [long])]);
  const link = await start(H, 'Desk');
  await join(G, link, 'Pocket', H);
  const sid = await G.evaluate(async (src) => {
    const st = (await import(/* @vite-ignore */ src + 'library/store.ts')).libraryStore.get();
    const l = (window as unknown as { __jukeboxLibrary: { shareTracks(t: unknown[]): Promise<{ took: string[] }>; play: { play(s: string[]): Promise<boolean> } } }).__jukeboxLibrary;
    return (await l.shareTracks(st.tracks)).took[0];
  }, '/clearsky-music-jukebox/src/');
  await expect.poll(() => H.evaluate((x) => (window as unknown as Win).__jukeboxLibrary.list().rows.some((r) => r.src[0].sid === x), sid)).toBe(true);
  await H.evaluate((x) => (window as unknown as { __jukeboxLibrary: { play: { play(s: string[]): Promise<boolean> } } }).__jukeboxLibrary.play.play([x]), sid);
  await expect.poll(() => playing(H), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => H.evaluate((s) => !!(window as unknown as { __jukeboxBytes: { fetchStats(x: string): { complete: boolean } | null } }).__jukeboxBytes.fetchStats(s)?.complete, sid), { timeout: 60_000 }).toBe(true);
  // The page closes (Back, or the phone takes it down) and the file is not to be had any more.
  await G.evaluate(async () => {
    for (const k of Object.keys(sessionStorage)) if (k.includes('session-library-mine')) sessionStorage.removeItem(k);
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('Test songs');
    await d.removeEntry('Low Orbit Long.wav');
  });
  await G.evaluate(() => addEventListener('pagehide', () => { for (const k of Object.keys(sessionStorage)) if (k.includes('session-library-mine')) sessionStorage.removeItem(k); }));
  await G.goto('about:blank');
  await H.waitForTimeout(3000);
  await G.goBack({ waitUntil: 'domcontentloaded' });
  await expect.poll(async () => (await together(G))?.view, { timeout: 60_000 }).toBe('live');
  await expect.poll(() => H.evaluate(() => (window as unknown as { __jukeboxTogether: { debugLog(): string } }).__jukeboxTogether.debugLog().includes('serves it')), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => playing(G), { timeout: 40_000 }).toBe(true);
  await expect(G.locator('.pb .pb-title').first()).toContainText('Low Orbit Long');
  await expect.poll(() => playing(H)).toBe(true);
});

type Bytes = { __jukeboxBytes: { fetchStats(x: string): { complete: boolean; held: number; blocks: number } | null; setLimits(l: { totalBps: number | null }): void } };
const share = (p: Page): Promise<string[]> =>
  p.evaluate(async (src) => {
    const st = (await import(/* @vite-ignore */ src + 'library/store.ts')).libraryStore.get();
    return (await (window as unknown as { __jukeboxLibrary: { shareTracks(t: unknown[]): Promise<{ took: string[] }> } }).__jukeboxLibrary.shareTracks(st.tracks)).took;
  }, '/clearsky-music-jukebox/src/');
const playSids = (p: Page, sids: string[]) => p.evaluate((x) => (window as unknown as { __jukeboxLibrary: { play: { play(s: string[]): Promise<boolean> } } }).__jukeboxLibrary.play.play(x), sids);
const stats = (p: Page, sids: string[]) => p.evaluate((x) => x.map((s) => { const st = (window as unknown as Bytes).__jukeboxBytes.fetchStats(s); return st ? { whole: st.complete, held: st.held, blocks: st.blocks } : null; }), sids);

test('the first seconds of the next ten songs are here ahead of time; whole is only the very next one', async ({ browser }) => {
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  await songs(H, Array.from({ length: 13 }, (_, i) => tone(DIR, `Long Tone ${String.fromCharCode(65 + i)}`, 220 + i * 25, 90)));
  const link = await start(H, 'Desk');
  await join(G, link, 'Pocket', H);
  const sids = await share(H);
  expect(sids).toHaveLength(13);
  await playSids(H, sids);
  await expect.poll(() => playing(G), { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => (await stats(G, sids.slice(1, 11))).filter((x) => x && x.held > 0).length, { timeout: 45_000 }).toBe(10);
  await G.waitForTimeout(1500);
  const st = await stats(G, sids);
  expect(st.slice(2, 11).every((x) => x && !x.whole && x.held < x.blocks)).toBe(true); // (none of them whole)
  await expect.poll(async () => (await stats(G, sids.slice(1, 2)))[0]?.whole, { timeout: 30_000 }).toBe(true); // (it plays on when the connection goes)
  expect((await stats(G, sids.slice(2, 11))).every((x) => x && !x.whole)).toBe(true);
  expect(st.slice(11).every((x) => !x || x.held === 0)).toBe(true); // (further down: nothing)
  // Any of them starts at once.
  const t0 = Date.now();
  await playSids(H, sids.slice(8));
  await expect.poll(() => G.evaluate(() => (window as unknown as { __jukeboxLibrary: { nowNext(): { now: string } } }).__jukeboxLibrary.nowNext().now)).toBe(sids[8]);
  await expect.poll(() => playing(G), { intervals: [100] }).toBe(true);
  console.log('started after', Date.now() - t0, 'ms');
});

test('a slow device is named while the song comes; a guest’s song is downloaded with effects; its songs stay when it leaves', async ({ browser }) => {
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  await Promise.all([songs(H, HOST_SONGS), songs(G, [tone(DIR, 'Copper Gate', 350, 90), tone(DIR, 'Far Window', 420, 60), tone(DIR, 'Quiet Pier', 480, 60)])]);
  const link = await start(H, 'Desk');
  await join(G, link, 'Pocket', H);
  const sids = await share(G);
  await H.locator('.mx-sw button', { hasText: 'Remote' }).filter({ visible: true }).first().click();
  const mix = (t: string) => H.locator('.px-row', { hasText: t }).filter({ visible: true }).first();
  await expect(mix('Copper Gate')).toBeVisible();
  // The guest sends slowly: everybody waits for the host, and the line says so.
  await G.evaluate(() => (window as unknown as Bytes).__jukeboxBytes.setLimits({ totalBps: 60_000 }));
  await playSids(H, [sids[0]]);
  await expect(H.locator('.ss-wait-w')).toContainText('being downloaded by you', { timeout: 20_000 });
  await H.screenshot({ path: joinPath(import.meta.dirname, '.out', 'waits.png') });
  await G.evaluate(() => (window as unknown as Bytes).__jukeboxBytes.setLimits({ totalBps: null }));
  await expect(H.locator('.ss-wait-w')).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(() => playing(H), { timeout: 20_000 }).toBe(true);
  // Download with effects, of a song this device does not have.
  await mix('Copper Gate').getByRole('button', { name: /^More for/ }).click();
  await H.locator('.px-menu').getByText('Download with effects').click();
  await H.locator('.dl-opt', { hasText: 'Lossless' }).first().click();
  const [file] = await Promise.all([H.waitForEvent('download', { timeout: 60_000 }), H.locator('.dl-btn.is-main').click()]);
  expect(file.suggestedFilename()).toMatch(/Copper Gate.*\.wav$/);
  await H.locator('.dl-btn.is-main', { hasText: 'Close' }).click();
  // The guest leaves: the playing song and the next one are here whole and stay; the last one (only its start is here) can be taken out.
  await G.evaluate(async (src) => void (await import(/* @vite-ignore */ src + 'together/session.ts')).endSession(), '/clearsky-music-jukebox/src/');
  const drop = H.getByRole('button', { name: /^Remove 1 unavailable/ });
  await expect(drop).toBeVisible({ timeout: 20_000 });
  await expect(mix('Copper Gate')).toContainText('By Pocket');
  await H.screenshot({ path: joinPath(import.meta.dirname, '.out', 'left.png') });
  await closePanel(H); // (it was seen open here once, unasked: not understood yet)
  await drop.click();
  await expect(mix('Quiet Pier')).toHaveCount(0);
  await expect(mix('Far Window')).toBeVisible();
  await playSids(H, [sids[1]]);
  await expect.poll(() => H.evaluate(() => document.querySelector('.pb')?.textContent ?? '')).toContain('Far Window');
  await expect.poll(() => playing(H), { timeout: 15_000 }).toBe(true);
  await playSids(H, [sids[0]]);
  await expect.poll(() => H.evaluate(() => document.querySelector('.pb')?.textContent ?? '')).toContain('Copper Gate');
  await expect.poll(() => playing(H), { timeout: 15_000 }).toBe(true);
});

test('a guest on a small phone: dragging asks for permission first, then a held row moves under the finger, also with reduced motion', async ({ browser }) => {
  [host, guest] = await Promise.all([device(browser), device(browser, { viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true })]);
  const [H, G] = [host.page, guest.page];
  await songs(H, ['Tin Harbour', 'Salt Wire', 'Moth Lantern', 'Dry Lantern'].map((t, i) => tone(DIR, t, 300 + i * 60, 90)));
  const link = await start(H, 'Desk');
  await join(G, link, 'Pocket', H);
  const sids = await share(H);
  expect(sids).toHaveLength(4);
  await playSids(H, sids);
  await expect.poll(async () => (await waiting(G)).length, { timeout: 15_000 }).toBe(3);
  await G.locator('.ph-dots').tap();
  await G.locator('.ph-menu').getByText('Queue', { exact: false }).first().tap();
  const card = G.locator('.pb-qcard');
  await expect(card.locator('li[data-drag]')).toHaveCount(3);
  await G.waitForTimeout(500);
  expect(await G.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const cdp = await G.context().newCDPSession(G);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  /** A finger on the song's title (held) or its handle, as far as the row `onto` is away. True: the row was in the hand. */
  const pull = async (title: string, onto: string, by: 'row' | 'grip', shot?: string) => {
    const li = card.locator('li[data-drag]', { hasText: title });
    await li.evaluate((el) => el.scrollIntoView({ block: 'center' })); // (nothing rolls there, away from the edges)
    await G.waitForTimeout(100);
    const f = (await (by === 'grip' ? li.locator('.dr-grip') : li.getByText(title).first()).boundingBox())!;
    const t = (await card.locator('li[data-drag]', { hasText: onto }).boundingBox())!;
    const [x, y] = [f.x + Math.min(f.width / 2, 30), f.y + f.height / 2];
    const end = y + t.y - (await li.boundingBox())!.y; // (one row's way: the row lands where `onto` was)
    await touch('touchStart', x, y);
    await G.waitForTimeout(by === 'row' ? 450 : 50);
    for (let i = 1; i <= 10; i++) await touch('touchMove', x, y + ((end - y) * i) / 10);
    await G.waitForTimeout(300);
    const held = (await card.locator('.is-held').count()) === 1 && (await card.locator('.dr-ghost').count()) === 1;
    if (shot) await G.screenshot({ path: joinPath(import.meta.dirname, '.out', shot) });
    await touch('touchEnd');
    await G.waitForTimeout(600);
    return held;
  };
  const [a, b, c] = await waiting(G);

  // Not allowed (the usual rule has no Reorder): nothing moves, and the handle offers to ask the host.
  expect(await pull(a, b, 'row')).toBe(false);
  expect(await pull(a, b, 'grip', 'touch-denied.png')).toBe(false);
  await expect(G.locator('body')).toContainText('allowed “Reorder”');
  expect(await waiting(H)).toEqual([a, b, c]);

  await H.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'together/hostRules.ts')).hostRules.setPower('P8', true), '/clearsky-music-jukebox/src/');
  await expect(card.locator('.dr-grip.is-dim')).toHaveCount(0);
  const song = () => H.evaluate(() => (window as unknown as { __jukeboxLibrary: { queue(): { now?: unknown } | null } }).__jukeboxLibrary.queue()?.now ?? null);
  const before = await song();
  expect(await pull(a, b, 'row', 'touch-held.png')).toBe(true);
  await expect.poll(() => waiting(H)).toEqual([b, a, c]);
  await G.emulateMedia({ reducedMotion: 'reduce' });
  expect(await pull(b, c, 'grip')).toBe(true);
  await expect.poll(() => waiting(H)).toEqual([a, c, b]);
  await expect.poll(() => waiting(G)).toEqual([a, c, b]);
  expect(await song()).toEqual(before); // (a drop is not a tap on the row)
  await expect(card.locator('.is-held, .dr-ghost')).toHaveCount(0);
});

test('the Queue card is open while the first song loads: its list comes once and stays where it is', async ({ browser }) => {
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  await songs(H, ['Tin Harbour', 'Salt Wire', 'Moth Lantern', 'Dry Lantern'].map((t, i) => tone(DIR, t, 300 + i * 60, 90)));
  const link = await start(H, 'Desk');
  await join(G, link, 'Pocket', H);
  for (const p of [H, G]) {
    await p.locator('.mx-sw button', { hasText: 'Remote' }).filter({ visible: true }).first().click();
    await p.locator('.pb-fan-btn').click();
    await expect(p.locator('.pb-qcard')).toContainText('Nothing is in the remote mix yet');
    await p.waitForTimeout(500);
    await p.evaluate(() => {
      const seen: string[] = ((window as unknown as { __tops: string[] }).__tops = []);
      new MutationObserver(() => {
        const c = document.querySelector('.pb-qcard');
        const ol = c?.querySelector<HTMLElement>('ol.dr-list');
        const at = ol && `${ol.offsetTop} ${c!.querySelector('.ql-now') ? 'with' : 'without'} now playing`;
        if (at && at !== seen.at(-1)) seen.push(at);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
  }
  await playSids(H, await share(H));
  await expect.poll(() => playing(H)).toBe(true);
  for (const p of [H, G]) {
    await expect(p.locator('.pb-qcard li[data-drag]')).toHaveCount(3);
    await expect(p.locator('.ql-now')).toContainText(/Tin Harbour|Salt Wire|Moth Lantern|Dry Lantern/);
    await p.waitForTimeout(1000);
    const tops = await p.evaluate(() => (window as unknown as { __tops: string[] }).__tops);
    expect(tops).toHaveLength(1);
    expect(tops[0]).toContain('with now playing');
  }
});

const pause = async (p: Page) => (await closePanel(p), await p.locator('.pb-transport .px-play').first().click());
test('the host reloads while the song is paused: a guest’s Play starts it; both reload: the session and the song are back', async ({ browser }) => {
  // ANALYSIS.md section d: two pages that load again at once was the one situation no test had.
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  await Promise.all([songs(H, [tone(DIR, 'Tin Harbour Long', 330, 240)]), songs(G, GUEST_SONGS)]);
  await join(G, await start(H, 'Desk'), 'Pocket', H);
  const sids = await share(H);
  await playSids(H, sids);
  await expect.poll(() => playing(H), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => playing(G), { timeout: 30_000 }).toBe(true);
  await pause(H);
  await expect.poll(() => playing(G), { timeout: 10_000 }).toBe(false);

  await H.reload({ waitUntil: 'domcontentloaded' });
  await expect.poll(async () => (await together(H))?.view, { timeout: 60_000 }).toBe('live');
  await expect(H.locator('.pb .pb-title').first()).toContainText('Tin Harbour Long', { timeout: 30_000 });
  await H.waitForTimeout(3000);
  expect(await playing(H)).toBe(false); // (it was paused, it stays paused)
  expect(await playing(G)).toBe(false);
  await pause(G); // (the same key: Play)
  await expect.poll(() => playing(G), { timeout: 30_000 }).toBe(true);

  await Promise.all([H, G].map((p) => p.reload({ waitUntil: 'domcontentloaded' })));
  for (const p of [H, G]) {
    await expect.poll(async () => (await together(p))?.view, { timeout: 90_000 }).toBe('live');
    await expect(p.locator('.pb .pb-title').first()).toContainText('Tin Harbour Long', { timeout: 40_000 });
  }
  const list = (p: Page) => p.evaluate(() => (window as unknown as Win).__jukeboxLibrary.list().rows.map((r) => r.src[0].sid));
  await expect.poll(() => list(G), { timeout: 30_000 }).toEqual(await list(H));
  // One press stops or starts it for both.
  await H.waitForTimeout(3000);
  const was = await H.evaluate(() => (window as unknown as { __jukeboxSync: { line(): { playing: boolean } | null } }).__jukeboxSync.line()?.playing);
  await pause(G);
  await expect.poll(() => H.evaluate(() => (window as unknown as { __jukeboxSync: { line(): { playing: boolean } | null } }).__jukeboxSync.line()?.playing), { timeout: 20_000 }).toBe(!was);
});
