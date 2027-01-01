import { describe, expect, it } from 'vitest';
import { createAudioLog, errorPlace } from '@/player/audioLog';
import { createDebugLog } from '@/together/debugLog';

describe('2027-01-01: the debug log without a session', () => {
  it('has its time and the player lines', () => {
    const player = createAudioLog();
    player.add('element play', { ctx: 'running' });
    const text = createDebugLog({ player }).format({ app: 'x' });
    expect(text).toMatch(/^Debug log: \d{4}-\d\d-\d\dT/);
    expect(text).toContain('[player] element play');
  });
  it('an error is its kind and its place, never its words', () => {
    const e = new TypeError('Cannot read "Paper Lanterns.mp3"');
    e.stack = 'TypeError: Cannot read\n    at go (https://example.test/assets/index-AbC1.js:12:345)';
    expect(errorPlace(e)).toEqual({ error: 'TypeError', at: 'index-AbC1.js:12:345' });
    expect(JSON.stringify(errorPlace('Paper Lanterns.mp3'))).not.toContain('Paper');
  });
});
