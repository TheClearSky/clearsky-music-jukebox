import { describe, expect, it } from 'vitest';
import { PLAYING_GAP_MS, playingTurn, watchPlaying } from '@/analysis/heavy';
import { createJobQueue } from '@/analysis/queue';

describe('2027-01-01 "I also notice noise, on my pc": background listening and music', () => {
  it('while music plays: one song every few minutes; in silence: one after the other', () => {
    let on = true;
    watchPlaying(() => on);
    expect(playingTurn(0)).toBe(true);
    expect(playingTurn(1000)).toBe(false);
    expect(playingTurn(PLAYING_GAP_MS + 1)).toBe(true);
    expect(playingTurn(PLAYING_GAP_MS + 2)).toBe(false);
    on = false;
    expect(playingTurn(PLAYING_GAP_MS + 3)).toBe(true);
    expect(playingTurn(PLAYING_GAP_MS + 4)).toBe(true);
    watchPlaying(() => false);
  });
  it('a song somebody waits for passes those that are held', async () => {
    const done: string[] = [];
    let hold = true;
    const q = createJobQueue<string>({
      isDone: async () => false,
      analyse: async (k) => k,
      save: async (k) => void done.push(k),
      idle: () => new Promise((r) => setTimeout(r, 1)),
      hold: (k) => hold && k !== 'next song',
    });
    q.enqueue(['a', 'b']);
    await new Promise((r) => setTimeout(r, 30));
    expect(done).toEqual([]);
    q.enqueue(['next song'], { front: true });
    await expect.poll(() => done).toEqual(['next song']);
    hold = false;
    await expect.poll(() => done).toEqual(['next song', 'a', 'b']);
  });
});
