import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { device, row, songs, SRC } from './helpers';

/** M22: a quiet song moves the record stage as a loud one does. The lift (dB) is written on the stage's element. */
const DIR = join(import.meta.dirname, '.out', 'stage-quiet');
/** A beat over a held chord, made here (no real music), turned down by `db`. */
function beat(title: string, db: number, seconds = 60): string {
  const rate = 22_050, n = rate * seconds, b = Buffer.alloc(44 + n * 2), g = 10 ** (db / 20);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / rate, p = t % 0.5;
    const s = 1.6 * Math.sin(2 * Math.PI * 60 * p) * Math.exp(-p * 14) + 0.7 * [330, 415, 494, 1320].reduce((a, f) => a + Math.sin(2 * Math.PI * f * t), 0);
    b.writeInt16LE(Math.round(32_000 * g * Math.tanh(s)), 44 + i * 2);
  }
  mkdirSync(DIR, { recursive: true });
  const f = join(DIR, `${title}.wav`);
  writeFileSync(f, b);
  return f;
}
const lift = async (p: Page) => Number((await p.locator('[data-lift]').first().getAttribute('data-lift')) ?? NaN);
const play = async (p: Page, title: string) => {
  const close = p.getByRole('button', { name: 'Close now playing' });
  if (await close.isVisible()) await close.click();
  await row(p, title).click();
  await p.getByRole('button', { name: 'Open now playing' }).first().click();
  await p.waitForSelector('[data-lift]', { timeout: 60_000 });
};

test('a quiet song lifts the stage and a loud one does not; the volume slider changes nothing; a pause takes the lift to 0', async ({ browser }) => {
  const { page: p, errors } = await device(browser, { viewport: { width: 900, height: 600 } });
  await p.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}prefs/prefs.ts`)).prefs.set({ quality: 'low' }), SRC); // (a computer without a graphics card draws it)
  await songs(p, [beat('Loud Fen', -4), beat('Quiet Fen', -24)]);

  await play(p, 'Quiet Fen');
  await expect.poll(() => lift(p), { timeout: 40_000 }).toBeGreaterThan(12);
  await p.waitForTimeout(4000);
  const quiet = await lift(p);
  expect(quiet).toBeGreaterThan(12);
  expect(quiet).toBeLessThanOrEqual(30);

  const volume = (v: number) => p.evaluate(async ([src, v]) => (await import(/* @vite-ignore */ `${src}player/player.ts`)).player.setVolume(v), [SRC, v] as const);
  await volume(0.1);
  await p.waitForTimeout(5000);
  expect(Math.abs((await lift(p)) - quiet)).toBeLessThan(2);
  await volume(1);

  const toggle = () => p.evaluate(async (src) => void (await import(/* @vite-ignore */ `${src}player/player.ts`)).player.toggle(), SRC);
  await toggle();
  await expect.poll(() => lift(p), { timeout: 20_000 }).toBe(0);
  await toggle();
  await expect.poll(() => lift(p), { timeout: 20_000 }).toBeGreaterThan(12);

  await play(p, 'Loud Fen');
  await expect.poll(() => lift(p), { timeout: 30_000 }).toBeLessThan(3);
  await p.waitForTimeout(3000);
  expect(await lift(p)).toBeLessThan(3);
  expect(errors).toEqual([]);
  await p.context().close();
});
