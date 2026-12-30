import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { SRC, device, join, row, rulesBroken, songs, start, tone, type Device } from './helpers';

/* A song this device has keeps its picture on the remote side too, also after the library was read again by a newer version. */
const DIR = joinPath(import.meta.dirname, '.out', 'covered');
/** A small real picture of one colour. */
const png = (r: number): Buffer => {
  const part = (type: string, d: Buffer) => { const b = Buffer.concat([Buffer.from(type), d]); const n = Buffer.alloc(4), c = Buffer.alloc(4); n.writeUInt32BE(d.length); c.writeUInt32BE(crc32(b)); return Buffer.concat([n, b, c]); };
  const h = Buffer.from([0, 0, 0, 8, 0, 0, 0, 8, 8, 2, 0, 0, 0]);
  const rows = Buffer.concat(Array.from({ length: 8 }, () => Buffer.from([0, ...Array.from({ length: 8 }, () => [r, 90, 160]).flat()])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', h), part('IDAT', deflateSync(rows)), part('IEND', Buffer.alloc(0))]);
};
const NAMES = ['Copper Kite', 'Velvet Tram'];
let host: Device, guest: Device;
test.afterEach(async () => {
  expect(host?.errors ?? []).toEqual([]);
  expect(await rulesBroken(host.page)).toEqual([]);
  await host?.page.context().close();
  await guest?.page.context().close();
});
type W = { __jukeboxLibrary: { shareTracks(t: unknown[]): Promise<{ took: string[] }>; play: { play(s: string[]): Promise<boolean> } } };
/** Songs of the library whose picture can be read. */
const pictures = (p: Page): Promise<number> =>
  p.evaluate(async (src) => {
    const s = await import(/* @vite-ignore */ src + 'library/store.ts');
    const urls = await Promise.all(s.libraryStore.get().tracks.map((t: { coverId: string | null }) => (t.coverId ? s.coverUrl(t.coverId) : null)));
    return urls.filter(Boolean).length;
  }, SRC);
const shown = (p: Page) => p.evaluate(() => [...document.querySelectorAll<HTMLElement>('.px-row')].filter((r) => r.offsetParent).map((r) => { const i = r.querySelector('img'); return !!i && i.complete && i.naturalWidth > 0; }));

test('your own songs show their pictures in the remote playlist, before and after an upgrade', async ({ browser }) => {
  test.setTimeout(240_000);
  mkdirSync(DIR, { recursive: true });
  const files = NAMES.map((t, i) => tone(DIR, t, 300 + i * 70, 60));
  const pics = NAMES.map((t, i) => { const f = joinPath(DIR, `${t}.jpg`); writeFileSync(f, png(120 + i * 60)); return f; });
  [host, guest] = await Promise.all([device(browser), device(browser)]);
  const [H, G] = [host.page, guest.page];
  await Promise.all([songs(H, [...files, ...pics], files.length), songs(G, [tone(DIR, 'Low Orbit', 550)])]);
  expect(await pictures(H)).toBe(2);
  // An older version read these songs, under other names: they keep the key they had then.
  await H.evaluate(async (src) => {
    const d = await (await import(/* @vite-ignore */ src + 'library/db.ts')).openLibraryDb();
    for (const t of await d.getAll('tracks')) await d.put('tracks', { ...t, trackKey: `old name|${t.trackKey}`, metadataVersion: 5 });
  }, SRC);
  await H.reload({ waitUntil: 'domcontentloaded' });
  await H.waitForSelector('.tg-seal', { timeout: 60_000 });
  await expect.poll(() => H.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'library/store.ts')).libraryStore.get().tracks.map((t: { metadataVersion: number }) => t.metadataVersion > 5).join(), SRC), { timeout: 30_000 }).toBe('true,true');
  expect(await pictures(H)).toBe(2);

  await join(G, await start(H, 'Desk'), 'Pocket', H);
  await H.evaluate(async (src) => {
    const w = window as unknown as W;
    const { took } = await w.__jukeboxLibrary.shareTracks((await import(/* @vite-ignore */ src + 'library/store.ts')).libraryStore.get().tracks);
    await w.__jukeboxLibrary.play.play(took);
  }, SRC);
  await expect.poll(() => shown(H), { timeout: 20_000 }).toEqual([true, true]);
  await expect.poll(() => shown(G), { timeout: 30_000 }).toEqual([true, true]);
  // The heart and the menus know the song too: a like made here is a like of the library's song.
  await row(H, NAMES[0]).getByRole('button', { name: `Like ${NAMES[0]}` }).click();
  await expect.poll(() => H.evaluate(async (src) => { const d = await (await import(/* @vite-ignore */ src + 'library/db.ts')).openLibraryDb(); return (await d.getAllKeys('likes')).map(String).join(); }, SRC)).toMatch(/^old name\|/);
  await H.screenshot({ path: joinPath(import.meta.dirname, '.out', 'covers-host.png') });
});
