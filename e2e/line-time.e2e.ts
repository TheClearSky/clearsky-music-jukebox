import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { device, row, songs, tone, SRC, type Device } from './helpers';

/* The song's time under the progress line: where it is, how long it is, and the time under the pointer. */
const OUT = join(import.meta.dirname, '.out'), DIR = join(OUT, 'songs');
let one: Device | null = null;
test.afterEach(async () => {
  expect(one?.errors ?? []).toEqual([]);
  await one?.page.context().close();
});

test('the bar says where the song is and how long it is; over the line it says that time; a click still goes to the start of the section', async ({ browser }) => {
  one = await device(browser);
  const p = one.page;
  await songs(p, [tone(DIR, 'Amber Quay', 280, 60), tone(DIR, 'Birch Signal', 320, 60)]);
  await p.evaluate(async (src) => {
    const [{ libraryDb, libraryStore }, { ANALYSIS_VERSION, PARTS_BY }] = await Promise.all([import(/* @vite-ignore */ src + 'library/store.ts'), import(/* @vite-ignore */ src + 'analysis/model.ts')]);
    const d = await libraryDb(), t = libraryStore.get().tracks.find((x: { title: string }) => x.title === 'Amber Quay')!;
    const sections = [['intro', 0, 10], ['verse', 10, 30], ['chorus', 30, 50], ['outro', 50, 60]].map(([label, start, end]) => ({ label, start, end, conf: 0.9, energy: 0.5 }));
    await d.put('analysis', { version: ANALYSIS_VERSION, trackKey: t.trackKey, durationSec: 60, analysedAt: 1, ms: 1, bpm: 120, bpmConf: 0.9, beats: [], downbeats: [], sections, drops: [], hook: null, parts: { by: PARTS_BY, words: false } });
  }, SRC);
  await row(p, 'Amber Quay').click();
  const now = p.locator('.lt-now'), line = p.locator('.sx-a');
  await expect(line).toBeVisible();
  await expect(p.locator('.lt-end')).toHaveText('1:00');
  await expect(now).toHaveText(/^0:0[1-9]$/);
  await p.waitForTimeout(400);
  await p.screenshot({ path: join(OUT, 'time-pc.png') });
  // the cards that stand on the bar need its old height
  expect((await p.locator('.pb').boundingBox())!.height).toBeLessThanOrEqual(86);
  const b = (await line.boundingBox())!;
  await p.mouse.move(b.x + b.width * (40.5 / 60), b.y + 12);
  await expect(now).toHaveText('0:40');
  await p.screenshot({ path: join(OUT, 'time-pc-aim.png') });
  await p.mouse.click(b.x + b.width * (40.5 / 60), b.y + 12);
  const at = () => p.evaluate(async (src) => (await import(/* @vite-ignore */ src + 'player/player.ts')).playerStore.get().position as number, SRC);
  await expect.poll(at).toBeGreaterThan(29.9);
  expect(await at()).toBeLessThan(34);
  await p.mouse.move(b.x + 300, b.y - 200);
  await expect(now).toHaveText(/^0:3\d$/);
  for (const width of [390, 320]) {
    await p.setViewportSize({ width, height: 740 });
    await p.waitForTimeout(500);
    const hit = await p.evaluate(() => {
      const r = (q: string) => [...document.querySelectorAll(q)].map((e) => e.getBoundingClientRect()).filter((x) => x.width);
      return r('.lt-now, .lt-end').flatMap((a) => r('.pb button:not(.sx-a *), .pb-title').filter((c) => a.left < c.right && c.left < a.right && a.top < c.bottom - 1 && c.top < a.bottom - 1)).length;
    });
    await p.screenshot({ path: join(OUT, `time-${width}.png`) });
    expect(hit, `${width}px: the time lies on nothing`).toBe(0);
  }
});
