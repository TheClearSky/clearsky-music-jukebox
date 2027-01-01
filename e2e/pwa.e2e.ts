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
const site = { dir: DIST[0], down: false, asked: [] as string[] };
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
    minute = new Date().toISOString().slice(0, 16);
    execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', dir, '--emptyOutDir'], { env, stdio: 'ignore' });
  }
  expect(entryOf(DIST[0])).not.toBe(entryOf(DIST[1]));
  server = createServer((q, r) => {
    const path = new URL(q.url!, APP).pathname;
    if (site.down) return void q.socket.destroy();
    site.asked.push(path);
    const file = joinPath(site.dir, path.slice(PATH.length) || 'index.html');
    if (!path.startsWith(PATH) || !existsSync(file) || !statSync(file).isFile()) return void r.writeHead(404, { 'content-type': 'text/html' }).end('not found');
    r.writeHead(200, { 'content-type': TYPE[extname(file)] ?? 'application/octet-stream', 'cache-control': 'max-age=600' }).end(readFileSync(file));
  });
  await new Promise<void>((ok) => server.listen(PORT, '127.0.0.1', ok));
});
test.afterAll(() => void server?.close());

let ctxs: BrowserContext[] = [];
let errors: string[] = [];
test.beforeEach(() => void (Object.assign(site, { dir: DIST[0], down: false, asked: [] }), (ctxs = []), (errors = [])));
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
