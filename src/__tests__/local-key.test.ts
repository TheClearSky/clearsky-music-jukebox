import { describe, expect, it } from 'vitest';
import { trackKeyOf } from '@/library/identity';
import { localKeys } from '@/library/localKey';
import type { Track } from '@/library/model';

const song = (artist: string, title: string, trackKey = trackKeyOf(artist, title, 200_000)) => ({ artist, title, durationMs: 200_000, trackKey }) as Track;

describe('localKey: a session names a song by its words, this library by the key it always had', () => {
  const old = song('Mira Vale', 'Copper Kite', 'copper kite film|mira vale|50');
  const plain = song('Tin Harbour', 'Low Orbit');
  const own = localKeys([old, plain]);
  it('finds a song that was read again under a better name', () => expect(own(trackKeyOf('Mira Vale', 'Copper Kite', 200_000))).toBe(old.trackKey));
  it('leaves its own keys and unknown keys as they are, also asked twice', () => {
    for (const k of [old.trackKey, plain.trackKey, 'somebody|else|9']) expect(own(k)).toBe(k);
    expect(own(own(trackKeyOf('Mira Vale', 'Copper Kite', 200_000)))).toBe(old.trackKey);
  });
  it('a song that has that very key wins over one that only has the words', () => {
    const exact = song('Mira Vale', 'Copper Kite');
    expect(localKeys([old, exact])(exact.trackKey)).toBe(exact.trackKey);
  });
  it('follows the library when it changes', () => {
    expect(localKeys([plain])(trackKeyOf('Mira Vale', 'Copper Kite', 200_000))).toBe(trackKeyOf('Mira Vale', 'Copper Kite', 200_000));
  });
});
