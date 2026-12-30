import { mkdirSync, writeFileSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import { expect, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';

/** The app's own modules, as the dev server serves them (the tests read stores through them, never change state). */
export const SRC = '/clearsky-music-jukebox/src/';

/** A plain tone as a WAV file: no real music in the tests (made-up titles, generated sound). */
export function tone(dir: string, title: string, hz: number, seconds = 20): string {
  const rate = 22_050;
  const n = rate * seconds;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(1, 22); // mono
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  // (a tone that swells every 4 s, so the song has some shape)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(9000 * (0.6 + 0.4 * Math.sin(i / rate / 4 * 2 * Math.PI)) * Math.sin((2 * Math.PI * hz * i) / rate)), 44 + i * 2);
  mkdirSync(dir, { recursive: true });
  const f = joinPath(dir, `${title}.wav`);
  writeFileSync(f, b);
  return f;
}

export type Device = { page: Page; errors: string[] };

/** A device: its own browser profile (storage), the app open, ready for Listen together. */
export async function device(browser: Browser, opts?: BrowserContextOptions): Promise<Device> {
  const ctx = await browser.newContext(opts);
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('clearsky-music-jukebox-session-share-ok-v3', '1');
    } catch {
      /* no storage */
    }
  });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('#/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.tg-seal', { timeout: 90_000 });
  return { page, errors };
}

/** These files become this device's library (a folder in the page's private storage, linked like a picked folder). */
export async function songs(p: Page, files: string[], count = files.length): Promise<void> {
  await p.evaluate(() => {
    const i = document.createElement('input');
    i.type = 'file';
    i.multiple = true;
    i.id = 'e2e-files';
    i.style.display = 'none';
    document.body.append(i);
  });
  await p.locator('#e2e-files').setInputFiles(files);
  await p.evaluate(async (src) => {
    const i = document.getElementById('e2e-files') as HTMLInputElement;
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('Test songs', { create: true });
    for (const f of i.files ?? []) {
      const w = await (await d.getFileHandle(f.name, { create: true })).createWritable();
      await w.write(f);
      await w.close();
    }
    i.remove();
    await (await import(/* @vite-ignore */ src + 'library/store.ts')).library.linkFolder(d);
  }, SRC);
  await expect.poll(() => p.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'library/store.ts')).libraryStore.get().tracks.length, SRC), { timeout: 60_000 }).toBe(count);
}

type Together = { role: string | null; view: string; direct: boolean; requests: number; link: string | null };
/** The session as this device sees it. */
export const together = (p: Page): Promise<Together | null> =>
  p.evaluate(() => {
    const s = (window as unknown as { __jukeboxTogether?: { state(): { role: string | null; view: { kind: string; direct?: boolean; requests: unknown[] }; link: string | null } } }).__jukeboxTogether?.state();
    return s ? { role: s.role, view: s.view.kind, direct: !!s.view.direct, requests: s.view.requests.length, link: s.link } : null;
  });

const popOpen = async (p: Page) => (await p.locator('.tg-pop:not(.is-leaving)').count()) === 1;
export async function openPanel(p: Page) {
  if (!(await popOpen(p))) await p.locator('.tg-seal').click();
  await p.waitForSelector('.tg-pop:not(.is-leaving)');
  await p.waitForTimeout(450);
}
export async function closePanel(p: Page) {
  if (await popOpen(p)) await p.locator('.tg-pop .tg-pop-h .px-ibtn').click().catch(() => {});
  await p.waitForTimeout(400);
}

/** The host starts a session; returns the invite link. */
export async function start(h: Page, name: string): Promise<string> {
  await openPanel(h);
  await h.locator('.tg-pop .tg-field input').first().fill(name);
  await h.locator('.tg-pop button.tg-btn.is-main', { hasText: /Start/ }).click();
  await expect.poll(async () => (await together(h))?.view, { timeout: 30_000 }).toBe('waiting');
  const link = (await together(h))?.link;
  expect(link).toBeTruthy();
  await closePanel(h);
  return link!;
}

/** The guest opens the link and asks to join; the host lets it in (pressing again if a knock came and went). */
export async function join(g: Page, link: string, name: string, h: Page): Promise<void> {
  await g.goto('about:blank');
  await g.goto(link, { waitUntil: 'domcontentloaded' }); // (the link points at this same server)
  await g.waitForSelector('.tg-pop:not(.is-leaving)', { timeout: 60_000 });
  await g.waitForTimeout(700);
  await g.locator('.tg-pop .tg-field input').first().fill(name);
  await g.locator('.tg-pop button.tg-btn.is-main', { hasText: 'Join' }).click();
  const end = Date.now() + 90_000;
  for (;;) {
    const [hs, gs] = [await together(h), await together(g)];
    if (gs?.view === 'live' && gs.direct) break;
    if (Date.now() > end) throw new Error(`${name} never got in: host ${JSON.stringify(hs)}, guest ${JSON.stringify(gs)}`);
    if ((hs?.requests ?? 0) > 0) {
      await openPanel(h);
      await h.locator('.tg-pop button.tg-btn.is-main', { hasText: 'Let in' }).first().click({ timeout: 1500 }).catch(() => {});
      await h.waitForTimeout(1000);
    } else await h.waitForTimeout(100);
  }
  await closePanel(h);
  await closePanel(g);
}

/** Is this device's player playing (its own or the session's song)? */
export const playing = (p: Page) => p.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'player/player.ts')).playerStore.get().playing as boolean, SRC);

/** What the header (title card) of the open page says. */
export const header = (p: Page) =>
  p.evaluate(() => {
    const v = (e: Element | null | undefined) => !!e && (e as HTMLElement).offsetParent !== null;
    const sw = [...document.querySelectorAll('.ax-card .mx-sw')].find(v);
    return {
      pressed: sw?.querySelector('[aria-pressed=true]')?.textContent ?? null,
      title: ([...document.querySelectorAll('h1')].find(v) as HTMLElement | undefined)?.innerText ?? null,
      search: ([...document.querySelectorAll('.ax-card input[type=search]')].find(v) as HTMLInputElement | undefined)?.placeholder ?? null,
    };
  });

export const row = (p: Page, title: string) => p.locator('.px-row', { hasText: title }).filter({ visible: true }).first();

/** The rules of src/together/invariants.ts that stayed broken on this device (the screens showed one side while the
 *  device was on the other, or the like). Every test ends by expecting none. */
export const rulesBroken = (p: Page) =>
  p.evaluate(() => (window as unknown as { __jukeboxRules?: { kept(): { rule: string; forMs: number }[] } }).__jukeboxRules?.kept() ?? [{ rule: 'the rules watcher is not running', forMs: 0 }]);
