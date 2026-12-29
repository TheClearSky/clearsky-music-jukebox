import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { device, SRC } from './helpers';

test('your year: every card fits on a PC and a phone, keys and taps move, the top songs become a playlist', async ({ browser }) => {
  const OUT = join(import.meta.dirname, '.out');
  for (const [name, viewport] of [['pc', { width: 1280, height: 800 }], ['phone', { width: 360, height: 640 }]] as const) {
    const { page: p, errors } = await device(browser, { viewport, ...(name === 'phone' ? { hasTouch: true, isMobile: true } : {}) });
    await p.evaluate(async (src) => {
      const s = await import(/* @vite-ignore */ `${src}__tests__/recap-sample.ts`), d = await (await import(/* @vite-ignore */ `${src}library/store.ts`)).libraryDb();
      const tx = d.transaction(['tracks', 'covers', 'folders', 'plays', 'events', 'likes'], 'readwrite');
      tx.objectStore('folders').put({ id: 'sample', name: 'Sample', linkedAt: 1, lastScanAt: 1, trackCount: 40, handle: null });
      s.sampleTracks.forEach((t: { coverId: string }, i: number) => {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="hsl(${(i * 53) % 360} 45% 35%)"/><circle cx="150" cy="150" r="${40 + (i % 5) * 20}" fill="hsl(${(i * 53 + 40) % 360} 70% 70%)"/></svg>`;
        tx.objectStore('covers').put({ id: `c${i}`, mime: 'image/svg+xml', bytes: new Blob([svg], { type: 'image/svg+xml' }), width: 300, height: 300 });
        tx.objectStore('tracks').put({ ...t, coverId: i % 9 ? `c${i}` : null });
      });
      const year = new Date().getFullYear();
      for (const r of s.samplePlays(year)) tx.objectStore('plays').add(r);
      for (const i of [0, 3, 30]) (tx.objectStore('likes').put({ trackKey: s.sampleTracks[i].trackKey, at: 1 }), tx.objectStore('events').add({ t: Date.UTC(year, 5, 1), type: 'like', a: s.sampleTracks[i].trackKey }));
      await tx.done;
    }, SRC);
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('.tg-seal', { timeout: 60_000 });
    await p.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}recap/open.ts`)).openRecap(), SRC);
    const card = p.locator('.rc-body');
    await expect(card).toHaveAttribute('data-card', 'start');
    await p.getByRole('button', { name: 'Hold this card' }).click();
    const seen: string[] = [];
    for (;;) {
      const id = (await card.getAttribute('data-card'))!;
      seen.push(id);
      await p.waitForTimeout(900);
      await p.screenshot({ path: join(OUT, `recap-${name}-${String(seen.length).padStart(2, '0')}-${id}.png`) });
      const over = await card.evaluate((el) => ({ wide: el.scrollWidth - el.clientWidth, tall: el.scrollHeight - el.clientHeight }));
      expect.soft(over.wide, `${name} ${id}: wider than the card`).toBeLessThanOrEqual(1);
      expect.soft(over.tall, `${name} ${id}: taller than the card`).toBeLessThanOrEqual(1);
      if (id === 'end') break;
      if (id === 'quiz') {
        await p.locator('.rc-quiz button').first().click();
        await p.getByRole('button', { name: 'Go on' }).click();
      } else await p.keyboard.press('ArrowRight');
      await expect(card).not.toHaveAttribute('data-card', id);
    }
    expect(seen.length).toBeGreaterThanOrEqual(20);
    await p.keyboard.press('ArrowLeft');
    await expect(card).toHaveAttribute('data-card', seen[seen.length - 2]);
    await p.locator('.rc-card').click({ position: { x: 300, y: 80 } });
    await expect(card).toHaveAttribute('data-card', 'end');
    const down = p.waitForEvent('download');
    await p.getByRole('button', { name: 'Save a picture' }).click();
    await (await down).saveAs(join(OUT, `recap-${name}-picture.png`));
    await p.getByRole('button', { name: 'Save them as a playlist' }).click();
    await expect(p.locator('.rc-say')).toContainText('in your playlists');
    await p.keyboard.press('Escape');
    await expect(p.locator('.rc:not(.is-leaving)')).toHaveCount(0);
    expect(errors).toEqual([]);
    await p.context().close();
  }
});
