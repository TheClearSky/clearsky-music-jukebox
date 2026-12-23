import { expect, test } from '@playwright/test';
import { join as joinPath } from 'node:path';
import { closePanel, device, header, join, playing, row, rulesBroken, songs, start, together, tone, type Device } from './helpers';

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
});

test('the guest hears the host’s song and pauses it for everyone; one press is one change', async ({ browser }) => {
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  await Promise.all([songs(H, HOST_SONGS), songs(G, GUEST_SONGS)]);
  await row(H, 'Salt Wire').click(); // (the host's list goes into the mix when the session starts)
  const link = await start(H, 'Desk');
  await join(G, link, 'Pocket', H);
  await expect.poll(() => H.evaluate(() => (window as unknown as { __jukeboxLibrary?: { list(): { total: number } } }).__jukeboxLibrary?.list().total ?? 0)).toBeGreaterThanOrEqual(2);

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
