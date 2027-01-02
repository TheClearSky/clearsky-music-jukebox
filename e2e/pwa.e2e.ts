import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { extname, join as joinPath } from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { join, start, tone } from './helpers';

/**
 * The installed app and the start without internet (public/session-sw.js, scripts/pwaShell.ts). They exist only in a
 * production build, so this file makes two of them (two releases) and serves them like GitHub Pages does: below the
 * app's own path, files kept 10 minutes by the browser, and the files of the old release gone once the new one is up.
 * PWA_DIST and PWA_DIST2 use builds that are already there (made with VITE_E2E_RELAYS set as in playwright.config.ts).
 */
const PORT = 5302;
const PATH = '/clearsky-music-jukebox/';
const APP = `http://127.0.0.1:${PORT}${PATH}`;
const KEEP = 'clearsky-music-jukebox-app-';
const OUT = joinPath(import.meta.dirname, '.out', 'pwa');
const DIST = [process.env.PWA_DIST ?? joinPath(OUT, 'one'), process.env.PWA_DIST2 ?? joinPath(OUT, 'two')];
const TYPE: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };

let server: Server;
const site = { dir: DIST[0], down: false, asked: [] as string[], missing: null as RegExp | null, /** the line breaks */ cut: null as RegExp | null, /** the server takes the request and never answers */ hang: null as RegExp | null };
const entryOf = (dir: string) => /assets\/index-[\w-]+\.js/.exec(readFileSync(joinPath(dir, 'index.html'), 'utf8'))![0];

test.beforeAll(async () => {
  test.setTimeout(900_000);
  const own = [process.env.PWA_DIST, process.env.PWA_DIST2];
  const env = { ...process.env, VITE_E2E_RELAYS: `ws://127.0.0.1:${process.env.E2E_RELAY_PORT ?? 7777}` };
  let minute = '';
  for (const [i, dir] of DIST.entries()) {
    if (own[i]) continue;
    // (a build is told from another by its minute: vite.config.ts VITE_BUILD)
    while (new Date().toISOString().slice(0, 16) === minute) await new Promise((r) => setTimeout(r, 1000));
    execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', dir, '--emptyOutDir'], { env, stdio: 'ignore' });
    // (read after the build: it may take its stamp in the minute after it was started)
    minute = new Date().toISOString().slice(0, 16);
  }
  expect(entryOf(DIST[0])).not.toBe(entryOf(DIST[1]));
  server = createServer((q, r) => {
    const path = new URL(q.url!, APP).pathname;
    if (site.down) return void q.socket.destroy();
    site.asked.push(path);
    if (site.cut?.test(path)) return void q.socket.destroy();
    if (site.hang?.test(path)) return;
    const file = joinPath(site.dir, path.slice(PATH.length) || 'index.html');
    if (!path.startsWith(PATH) || site.missing?.test(path) || !existsSync(file) || !statSync(file).isFile()) return void r.writeHead(404, { 'content-type': 'text/html' }).end('not found');
    r.writeHead(200, { 'content-type': TYPE[extname(file)] ?? 'application/octet-stream', 'cache-control': 'max-age=600' }).end(readFileSync(file));
  });
  await new Promise<void>((ok) => server.listen(PORT, '127.0.0.1', ok));
});
test.afterAll(() => void server?.close());

let ctxs: BrowserContext[] = [];
let errors: string[] = [];
test.beforeEach(() => void (Object.assign(site, { dir: DIST[0], down: false, asked: [], missing: null, cut: null, hang: null }), (ctxs = []), (errors = [])));
test.afterEach(async () => {
  site.down = false;
  await Promise.all(ctxs.map((c) => c.close()));
  expect(errors).toEqual([]);
});

const watch = (p: Page) => (p.on('pageerror', (e) => errors.push(e.message)), p);
const ready = (p: Page) => p.waitForSelector('.tg-seal', { timeout: 30_000 });
async function visit(ctx: BrowserContext, hash = '#/') {
  const p = watch(await ctx.newPage());
  await p.goto(APP + hash, { waitUntil: 'domcontentloaded' });
  await ready(p);
  return p;
}
const wholeReleases = (p: Page) =>
  p.evaluate(async ([keep, path]) => {
    const out: string[] = [];
    for (const n of (await caches.keys()).filter((x) => x.startsWith(keep))) {
      const page = await caches.match(path, { cacheName: n });
      if (page) out.push(/assets\/index-[\w-]+\.js/.exec(await page.text())![0]);
    }
    return out.sort();
  }, [KEEP, PATH]);
const runs = (p: Page) => p.evaluate((path) => new URL(document.querySelector<HTMLScriptElement>('script[type=module][src]')!.src).pathname.slice(path.length), PATH);
/** Songs for this visit, through the page's own key (the modules of a build cannot be reached from here). */
async function openSongs(p: Page, dir: string, title: string) {
  await p.locator('input[webkitdirectory]').first().setInputFiles(dir);
  await expect(p.locator('.px-row', { hasText: title }).first()).toBeVisible({ timeout: 60_000 });
}
async function openNowPlaying(p: Page) {
  await p.getByRole('button', { name: 'Open now playing' }).first().click();
  await expect(p.locator('.px-np canvas')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => p.evaluate(() => Number(getComputedStyle(document.querySelector('.px-np canvas')!).opacity)), { timeout: 30_000 }).toBeGreaterThan(0.9); // (shown after its first picture)
}

test('the app can be installed: a good manifest, a key in Settings only when the browser offers it, no pop-up', async ({ browser }) => {
  const ctx = await browser.newContext();
  ctxs.push(ctx);
  const p = await visit(ctx);
  const cdp = await ctx.newCDPSession(p);
  const m = (await cdp.send('Page.getAppManifest')) as { url: string; errors: unknown[]; data?: string };
  expect(m.url).toBe(`${APP}app.webmanifest`);
  expect(m.errors).toEqual([]);
  // (headless Chromium may add that a private window cannot install: that is the window, not the app)
  const not = ((await cdp.send('Page.getInstallabilityErrors')) as { installabilityErrors: { errorId: string }[] }).installabilityErrors.map((e) => e.errorId).filter((e) => e !== 'in-incognito');
  expect(not).toEqual([]);

  await p.getByRole('button', { name: /^Settings/ }).or(p.getByRole('tab', { name: /^Settings/ })).filter({ visible: true }).first().click();
  await expect(p.getByText('Music folders').first()).toBeVisible();
  const key = p.getByRole('button', { name: 'Install app' });
  const offer = () =>
    p.evaluate(() => {
      const e = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt: async () => void ((window as unknown as { asked: number }).asked = ((window as unknown as { asked?: number }).asked ?? 0) + 1) });
      window.dispatchEvent(e);
      return e.defaultPrevented; // (the browser's own banner is held back)
    });
  expect(await offer()).toBe(true);
  await key.scrollIntoViewIfNeeded();
  await p.screenshot({ path: joinPath(OUT, 'install.png') });
  expect(await p.evaluate(() => (window as unknown as { asked?: number }).asked)).toBeUndefined();
  await key.click();
  await expect(key).toHaveCount(0);
  expect(await p.evaluate(() => (window as unknown as { asked?: number }).asked)).toBe(1);
});

test('on an iPhone: one line says how, no key', async ({ browser }) => {
  const ctx = await browser.newContext({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', viewport: { width: 390, height: 844 } });
  ctxs.push(ctx);
  const p = await visit(ctx);
  await p.getByRole('button', { name: /^Settings/ }).or(p.getByRole('tab', { name: /^Settings/ })).filter({ visible: true }).first().click();
  await p.getByText('tap Share, then Add to Home Screen').scrollIntoViewIfNeeded();
  await p.screenshot({ path: joinPath(OUT, 'install-iphone.png') });
  await expect(p.getByRole('button', { name: 'Install app' })).toHaveCount(0);
});

test('after one visit it opens without internet, Now Playing and an invite link too', async ({ browser }) => {
  const dir = joinPath(OUT, 'alone');
  tone(dir, 'Tin Harbour', 330);
  const ctx = await browser.newContext();
  ctxs.push(ctx);
  const first = await visit(ctx);
  await expect.poll(() => wholeReleases(first), { timeout: 60_000 }).toEqual([entryOf(DIST[0])]);
  // not in the first download: the speech and sound engine, the parts model, the node editor, the licences
  expect(site.asked.filter((x) => /\.wasm|\.bin|GraphCanvas|AdvancedEffects|transformers|LICENSES/.test(x))).toEqual([]);
  // a file that the page had loaded already came from the browser's own cache
  expect(site.asked.filter((x) => x.endsWith(entryOf(DIST[0])))).toHaveLength(1);
  await first.close();

  site.down = true;
  const p = await visit(ctx);
  await openSongs(p, dir, 'Tin Harbour');
  await p.locator('.px-row', { hasText: 'Tin Harbour' }).first().click();
  await expect(p.locator('.pb .pb-title').first()).toContainText('Tin Harbour');
  await openNowPlaying(p);
  const invited = await visit(ctx, '#/listen/blue-kite-river-42');
  await expect(invited.locator('.tg-pop')).toBeVisible();
  await invited.close();

  // a part behind a door that was never opened says what it needs, and opens in the same page when the internet is back
  await p.keyboard.press('Escape');
  const editor = p.getByRole('button', { name: 'Open the editor' });
  await p.getByRole('button', { name: /^Sound/ }).filter({ visible: true }).first().click();
  await ctx.setOffline(true); // (so the page knows it too)
  await editor.click();
  await expect(p.getByText('This part needs internet the first time.')).toBeVisible();
  site.down = false;
  await ctx.setOffline(false);
  await p.getByRole('button', { name: 'Try again' }).click();
  await expect(p.locator('.react-flow').first()).toBeVisible({ timeout: 30_000 });
});

/** A session's recap in this browser's storage, as the app keeps it. */
const keepRecap = (p: Page) =>
  p.evaluate(
    () =>
      new Promise<void>((ok, no) => {
        const r = indexedDB.open('clearsky-music-jukebox-library');
        r.onerror = () => no(r.error);
        r.onsuccess = () => {
          const from = Date.now() - 3_600_000, song = (i: number) => ({ sid: `s${i}`, k: `band|song ${i}|200`, t: `Song ${i}`, a: 'Band', ms: 200_000, by: i % 2 ? 'mia' : 'me', at: from + i * 200_000, played: 200_000, last: 199 });
          const person = (id: string, name: string) => ({ id, name, here: 1_800_000, at: from, to: from + 1_800_000 });
          const note = { v: 1, id: 'A:1', code: 'A', role: 'host', me: 'me', from, until: from + 1_800_000, together: 1_800_000, gaps: 0, people: [person('me', 'Deep'), person('mia', 'Mia')], songs: [0, 1, 2, 3].map(song), more: 0, talk: 0, voice: 0, moments: [], games: [] };
          const tx = r.result.transaction('meta', 'readwrite');
          tx.objectStore('meta').put({ v: 1, open: {}, done: [note] }, 'sessionRecap');
          tx.oncomplete = () => (r.result.close(), ok());
        };
      }),
  );
test('a door that was shut without internet opens later in the same page: nothing is reloaded, the music plays on', async ({ browser }) => {
  const dir = joinPath(OUT, 'door');
  tone(dir, 'Tin Harbour', 330, 240);
  const ctx = await browser.newContext();
  ctxs.push(ctx);
  const first = await visit(ctx);
  await expect.poll(() => wholeReleases(first), { timeout: 60_000 }).toHaveLength(1);
  await keepRecap(first);
  expect(site.asked.filter((x) => /recap\.door/.test(x))).toEqual([]); // (nobody gets it who did not open it)
  await first.close();
  const p = await visit(ctx);
  await openSongs(p, dir, 'Tin Harbour');
  await p.locator('.px-row', { hasText: 'Tin Harbour' }).first().click();
  await p.evaluate(() => void ((window as unknown as { same: boolean }).same = true));
  await p.locator('nav button, [role=tab]', { hasText: /^Playlists/ }).filter({ visible: true }).first().click();
  const row = p.getByRole('button', { name: /^Your last session/ }), card = p.locator('.rc-body');

  // no internet, and the browser knows it
  site.down = true;
  await ctx.setOffline(true);
  await row.click();
  await expect(p.getByText('This part needs internet the first time.')).toBeVisible();
  await expect(p.getByRole('button', { name: 'Reload' })).toHaveCount(0);
  await p.screenshot({ path: joinPath(OUT, 'door-shut.png') });
  // a line that is there, and a site that does not answer
  await ctx.setOffline(false);
  await row.click();
  await expect(p.getByText('This part did not arrive. Check your internet.')).toBeVisible();
  site.down = false;
  await p.getByRole('button', { name: 'Try again' }).click();
  await expect(card).toHaveAttribute('data-card', 'start');
  await expect(card).toContainText('with Mia');
  expect(await p.evaluate(() => (window as unknown as { same?: boolean }).same)).toBe(true);
  await expect.poll(() => p.locator('.rc').evaluate((x) => getComputedStyle(x).position)).toBe('fixed');
  await p.keyboard.press('Escape');
  await expect(p.getByRole('button', { name: 'Pause' }).filter({ visible: true }).first()).toBeVisible(); // (it still plays)
  await p.close();
  // and from then on it is here without internet
  site.down = true;
  const q = await visit(ctx);
  await q.locator('nav button, [role=tab]', { hasText: /^Playlists/ }).filter({ visible: true }).first().click();
  await q.getByRole('button', { name: /^Your last session/ }).click();
  await expect(q.locator('.rc-body')).toHaveAttribute('data-card', 'start');
});

test('a door that the server never answers for says so, and the next press asks again', async ({ browser }) => {
  const ctx = await browser.newContext();
  ctxs.push(ctx);
  const first = await visit(ctx);
  await keepRecap(first);
  await first.close();
  const p = await visit(ctx), row = p.getByRole('button', { name: /^Your last session/ }), dir = joinPath(OUT, 'alone');
  tone(dir, 'Tin Harbour', 330);
  await openSongs(p, dir, 'Tin Harbour');
  await p.locator('nav button, [role=tab]', { hasText: /^Playlists/ }).filter({ visible: true }).first().click();
  site.hang = /recap\.door/;
  await row.click();
  await expect(p.getByText('This part did not arrive. Check your internet.')).toBeVisible({ timeout: 25_000 });
  site.hang = null;
  await row.click();
  await expect(p.locator('.rc-body')).toHaveAttribute('data-card', 'start');
});

test('reactions that could not load open later in the same session, for a press and for one that arrives', async ({ browser }) => {
  const ctx = await Promise.all([browser.newContext(), browser.newContext()]);
  ctxs.push(...ctx);
  const [H, G] = await Promise.all(ctx.map((c) => visit(c)));
  await join(G, await start(H, 'Desk'), 'Pocket', H);
  const key = (p: Page) => p.locator('.tk-strip .rx-key'), tray = (p: Page) => p.getByRole('dialog', { name: 'React' });
  for (const p of [H, G]) await p.evaluate(() => void ((window as unknown as { same: boolean }).same = true));
  site.cut = /react\.door/;
  await key(H).click();
  await expect(H.getByText('This part did not arrive. Check your internet.')).toBeVisible();
  await expect(key(H)).toHaveAttribute('aria-expanded', 'false');
  site.cut = null;
  await H.getByRole('button', { name: 'Try again' }).click();
  await expect(tray(H)).toBeVisible();
  // the guest has never opened it: the first reaction does not come through, the next one after the line is back does
  site.cut = /react\.door/;
  const asked = () => site.asked.filter((x) => /react\.door-[\w-]+\.js$/.test(x)).length, n = asked();
  await tray(H).getByRole('button', { name: 'Heart', exact: true }).click();
  await expect.poll(asked).toBeGreaterThan(n);
  await expect(G.getByText('This part did not arrive')).toHaveCount(0); // (nobody asked there)
  site.cut = null;
  await G.evaluate(() => void window.dispatchEvent(new Event('online')));
  await expect.poll(async () => { await tray(H).getByRole('button', { name: 'Star', exact: true }).click(); return G.locator('.rx-s').count(); }, { timeout: 20_000 }).toBeGreaterThan(0);
  for (const p of [H, G]) expect(await p.evaluate(() => (window as unknown as { same?: boolean }).same)).toBe(true);
});

test('voice that could not load after a reload: the microphone opens only for who asks to join', async ({ browser }) => {
  // (without the worker: it would keep the door that was used once, and this is about a door that does not come)
  const ctx = await Promise.all([browser.newContext(), browser.newContext({ serviceWorkers: 'block' })]);
  ctxs.push(...ctx);
  // (the browser's made-up microphone: playwright.config.ts)
  for (const c of ctx)
    await c.addInitScript(() => {
      const w = window as unknown as { __mics: MediaStreamTrack[] }, m = navigator.mediaDevices;
      w.__mics = [];
      if (!m) return; // (an empty page)
      const get = m.getUserMedia.bind(m);
      m.getUserMedia = async (x) => { const s = await get(x); w.__mics.push(...s.getTracks()); return s; };
    });
  const [H, G] = await Promise.all(ctx.map((c) => visit(c)));
  await join(G, await start(H, 'Desk'), 'Pocket', H);
  const mics = () => G.evaluate(() => (window as unknown as { __mics: MediaStreamTrack[] }).__mics.map((t) => t.readyState));
  const card = G.getByRole('dialog', { name: 'Voice' }), key = G.locator('.tk-strip .vx-strip'), lost = G.getByText('This part did not arrive. Check your internet.');
  await key.click();
  await card.getByRole('button', { name: /^Join and talk/ }).click();
  await expect.poll(mics).toEqual(['live']);
  const cdp = await ctx[1].newCDPSession(G);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  for (const again of [false, true]) {
    site.cut = /voice\.door/;
    await G.reload();
    await G.locator('.px-toast', { hasText: 'You were in voice' }).getByRole('button', { name: /^Join again/ }).click({ timeout: 60_000 });
    await expect(lost).toBeVisible();
    site.cut = null;
    if (again) await G.getByRole('button', { name: 'Try again' }).click(); // (that is still the press on "Join again")
    else await key.click();
    await expect(card).toBeVisible();
    if (again) await expect.poll(mics).toEqual(['live']);
    else {
      await G.waitForTimeout(1500);
      expect(await mics()).toEqual([]);
      await expect(card.getByRole('button', { name: /^Join again and talk/ })).toBeVisible();
      await card.getByRole('button', { name: /^Join again and talk/ }).click();
      await expect.poll(mics).toEqual(['live']);
    }
  }
});

/** Songs that have been listened to in the background (kept on this device). */
const heard = (p: Page) =>
  p.evaluate(
    () =>
      new Promise<number>((ok, no) => {
        const r = indexedDB.open('clearsky-music-jukebox-library');
        r.onerror = () => no(r.error);
        r.onsuccess = () => {
          const q = r.result.transaction('analysis').objectStore('analysis').count();
          q.onsuccess = () => (r.result.close(), ok(q.result));
        };
      }),
  );
test('songs are listened to with the quick program, also without internet after the first one; and when it never comes', async ({ browser }) => {
  const dirs = ['Tin Harbour', 'Glass Ferry'].map((t, i) => (tone(joinPath(OUT, `listen${i}`), t, 330 + 110 * i), joinPath(OUT, `listen${i}`)));
  const quick = () => site.asked.filter((x) => /quick-[\w-]+\.wasm$/.test(x)).length;
  const ctx = await browser.newContext();
  ctxs.push(ctx);
  const p = await visit(ctx);
  await expect.poll(() => wholeReleases(p), { timeout: 60_000 }).toHaveLength(1);
  expect(quick()).toBe(0); // (nobody gets it who has no songs)
  await openSongs(p, dirs[0], 'Tin Harbour');
  await expect.poll(() => heard(p), { timeout: 60_000 }).toBe(1);
  expect(quick()).toBe(1);
  const has = () => p.evaluate(async () => (await Promise.all((await caches.keys()).map(async (n) => (await (await caches.open(n)).keys()).map((r) => r.url)))).flat().filter((u) => /quick-[\w-]+\.wasm$/.test(u)).length);
  await expect.poll(has).toBe(1);
  await p.close();
  site.down = true;
  const off = await visit(ctx);
  await openSongs(off, dirs[1], 'Glass Ferry');
  await expect.poll(() => heard(off), { timeout: 60_000 }).toBe(2);
  expect(quick()).toBe(1);

  // the site does not have the program: the song is listened to in JavaScript, and nothing is said about it
  Object.assign(site, { down: false, asked: [], missing: /quick-[\w-]+\.wasm$/ });
  const other = await browser.newContext();
  ctxs.push(other);
  const q = await visit(other);
  await openSongs(q, dirs[0], 'Tin Harbour');
  await expect.poll(() => heard(q), { timeout: 60_000 }).toBe(1);
  expect(quick()).toBeGreaterThan(0);
});

test('a new release: the newest page online, the open old page keeps all its files, then they go', async ({ browser }) => {
  const dir = joinPath(OUT, 'alone');
  tone(dir, 'Tin Harbour', 330);
  const [one, two] = DIST.map(entryOf);
  const ctx = await browser.newContext();
  ctxs.push(ctx);
  const old = await visit(ctx);
  await expect.poll(() => wholeReleases(old), { timeout: 60_000 }).toEqual([one]);
  await old.evaluate(async () => {
    await caches.open('clearsky-music-jukebox-models');
    await caches.open('another-app-v1');
    (window as unknown as { same: boolean }).same = true;
  });
  site.dir = DIST[1]; // (the old files are gone from the server)
  const fresh = await visit(ctx);
  expect(await runs(fresh)).toBe(two);
  await expect.poll(() => wholeReleases(fresh), { timeout: 60_000 }).toEqual([one, two].sort());
  await fresh.reload();
  await ready(fresh);
  await fresh.waitForTimeout(9000); // (long enough for the worker to have looked)
  expect(await wholeReleases(fresh)).toEqual([one, two].sort());
  // the old page was not reloaded, and a part it had never opened still comes
  expect(await old.evaluate(() => (window as unknown as { same?: boolean }).same)).toBe(true);
  await openSongs(old, dir, 'Tin Harbour');
  await old.locator('.px-row', { hasText: 'Tin Harbour' }).first().click();
  await openNowPlaying(old);
  await old.close();
  await fresh.reload();
  await ready(fresh);
  await expect.poll(() => wholeReleases(fresh), { timeout: 30_000 }).toEqual([two]);
  expect(await fresh.evaluate(() => caches.keys())).toEqual(expect.arrayContaining(['clearsky-music-jukebox-models', 'another-app-v1']));
  await fresh.close();
  site.down = true;
  expect(await runs(await visit(ctx))).toBe(two);
});

test('songs of a session play through the worker beside the kept app; a new release waits for the session', async ({ browser }) => {
  const dir = joinPath(OUT, 'session');
  tone(dir, 'Salt Wire', 440, 60);
  const ctx = await Promise.all([browser.newContext(), browser.newContext()]);
  ctxs.push(...ctx);
  for (const c of ctx) await c.addInitScript(() => { try { localStorage.setItem('clearsky-music-jukebox-session-share-ok-v3', '1'); } catch { /* about:blank has none */ } });
  const [H, G] = await Promise.all(ctx.map((c) => visit(c)));
  await expect.poll(() => wholeReleases(G), { timeout: 60_000 }).toHaveLength(1);
  await openSongs(H, dir, 'Salt Wire');
  await join(G, await start(H, 'Desk'), 'Pocket', H);
  await H.locator('.mx-sw button', { hasText: 'Remote' }).filter({ visible: true }).first().click();
  await H.getByRole('button', { name: 'Add songs…' }).filter({ visible: true }).first().click();
  const add = H.getByRole('dialog', { name: 'Add songs to the remote mix' });
  await add.getByRole('checkbox', { name: /Salt Wire/ }).click();
  await add.getByRole('button', { name: /^Add/ }).last().click();
  await H.keyboard.press('Escape');
  await H.locator('.px-row', { hasText: 'Salt Wire' }).filter({ visible: true }).first().click();
  await expect(G.locator('.pb .pb-title').first()).toContainText('Salt Wire', { timeout: 30_000 });
  const log = (re: RegExp) => G.evaluate((s) => (window as unknown as { __jukeboxTogether: { debugLog(): string } }).__jukeboxTogether.debugLog().split('\n').filter((l) => new RegExp(s).test(l)), re.source);
  const at = () => G.evaluate(() => (window as unknown as { __jukeboxTogether: { position(): number } }).__jukeboxTogether.position());
  await expect.poll(() => log(/bytes: sw open.*20[06]/).then((x) => x.length), { timeout: 30_000 }).toBeGreaterThan(0);

  // A new release arrives while the song plays: its worker is ready, and waits.
  site.dir = DIST[1];
  const other = await visit(ctx[1]);
  await expect.poll(() => wholeReleases(other), { timeout: 60_000 }).toHaveLength(2);
  const worker = () => other.evaluate(async () => { const r = (await navigator.serviceWorker.getRegistration())!; return { waiting: !!r.waiting, installing: !!r.installing }; });
  await expect.poll(worker, { timeout: 30_000 }).toEqual({ waiting: true, installing: false });
  await other.close();
  const a = await at();
  await G.waitForTimeout(3000);
  const b = await at();
  expect(b).toBeGreaterThan(a);
  expect(await runs(G)).toBe(entryOf(DIST[0]));
  // No song was ever kept by the worker.
  const keptNames = await G.evaluate(async () => (await Promise.all((await caches.keys()).map(async (n) => (await (await caches.open(n)).keys()).map((r) => r.url)))).flat());
  expect(keptNames.filter((u) => u.includes('/session/'))).toEqual([]);

  // The session ends: the next page lets the new worker in.
  await G.close();
  const next = await visit(ctx[1]);
  await expect.poll(async () => next.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())!.waiting), { timeout: 30_000 }).toBe(false);
  expect(await runs(next)).toBe(entryOf(DIST[1]));
});
