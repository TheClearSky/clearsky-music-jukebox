import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import config from '../playwright.config';

/** What the made-up microphone hears: syllables of a third of a second. The browser's own beep lasts about 20 ms twice a
 *  second, and the app looks ten times a second: the two can miss each other for a long time. */
export function speaker(): { args: string[] } {
  const rate = 48_000, n = rate * 6, b = Buffer.alloc(44 + n * 2), dir = join(import.meta.dirname, '.out'), f = join(dir, 'speaker.wav');
  b.write('RIFF', 0), b.writeUInt32LE(36 + n * 2, 4), b.write('WAVEfmt ', 8), b.writeUInt32LE(16, 16), b.writeUInt16LE(1, 20), b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24), b.writeUInt32LE(rate * 2, 28), b.writeUInt16LE(2, 32), b.writeUInt16LE(16, 34), b.write('data', 36), b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / rate, syl = t % 0.5, hz = 130 + 25 * Math.sin(t * 2.1), on = syl < 0.35 ? Math.sin((Math.PI * syl) / 0.35) ** 0.5 : 0;
    let x = 0;
    for (let k = 1; k < 9; k++) x += Math.sin(2 * Math.PI * hz * k * t) / k;
    b.writeInt16LE(Math.round(7000 * on * x), 44 + i * 2);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(f, b);
  const own = (config.use?.launchOptions ?? config.projects?.[0]?.use?.launchOptions)?.args ?? [];
  return { args: [...own, `--use-file-for-fake-audio-capture=${f}`] };
}
