import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

/** The microphone has one owner (src/mic): nobody else opens it, or it could stay open behind everybody's back. */
const SRC = join(__dirname, '..');
const files = (readdirSync(SRC, { recursive: true }) as string[]).map((f) => f.replace(/\\/g, '/')).filter((f) => /\.tsx?$/.test(f) && !f.startsWith('__tests__/'));
const code = (f: string) => readFileSync(join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');

it('only src/mic/mic.ts opens a microphone, and only src/mic asks for the devices', () => {
  expect(files.filter((f) => /getUserMedia|getDisplayMedia/.test(code(f)))).toEqual(['mic/mic.ts']);
  expect(files.filter((f) => /enumerateDevices|selectAudioOutput/.test(code(f)))).toEqual(['mic/devices.ts']);
});
it('nothing of the page or of a session loads it: it is behind doors', () => {
  const uses = files.filter((f) => !f.startsWith('mic/') && /from '@\/mic\/|from '(?:\.\.\/)+mic\//.test(code(f)));
  expect(uses.length).toBeGreaterThan(0);
  const lazy = new Set(['together/voice/voice.door.tsx', 'together/voice/VoiceCard.tsx', 'together/voice/voice.ts']);
  expect(uses.filter((f) => !lazy.has(f) && !/\.door\.tsx?$/.test(f) && !/import type/.test(code(f)))).toEqual([]);
  // ...and those three are only reached through the door.
  expect(files.filter((f) => /from '[^']*voice\/?(?:\.\/)?(?:VoiceCard|voice|voice\.door|link|out|take|duck)'/.test(code(f))).filter((f) => !f.startsWith('together/voice/'))).toEqual([]);
});
it('a running send never gets another microphone (link.ts says why)', () => {
  expect(files.filter((f) => /\.replaceTrack\(/.test(code(f)))).toEqual([]);
});
