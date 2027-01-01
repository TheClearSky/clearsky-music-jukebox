import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The clock of a session (heard.ts, 2027-01-01): the host's clock was set back while music played, and the song went back with it. */
const g = globalThis as unknown as Record<string, unknown>;
const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  g.sessionStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
  vi.resetModules();
});
afterEach(() => {
  vi.restoreAllMocks();
  delete g.sessionStorage;
});
const clocks = () => {
  const c = { wall: 1_800_000_000_000, mono: 5000 };
  vi.spyOn(Date, 'now').mockImplementation(() => c.wall);
  vi.spyOn(performance, 'now').mockImplementation(() => c.mono);
  return { c, pass: (ms: number) => ((c.wall += ms), (c.mono += ms)) };
};

describe('the time of a session', () => {
  it('goes on when the clock is set back, also over a reload of the page', async () => {
    const { c, pass } = clocks();
    let { roomNow } = await import('@/together/heard');
    const t0 = roomNow();
    pass(1000);
    expect(roomNow() - t0).toBe(1000);
    c.wall -= 60_000;
    pass(1000);
    expect(roomNow() - t0).toBeGreaterThanOrEqual(1900);
    expect(roomNow() - t0).toBeLessThanOrEqual(2100);
    vi.resetModules();
    c.mono = 20; // (a new page counts from 0)
    ({ roomNow } = await import('@/together/heard'));
    pass(500);
    expect(roomNow() - t0).toBeGreaterThanOrEqual(2400);
  });
  it('a clock set forward counts (a device that slept looks the same)', async () => {
    const { c } = clocks();
    const { roomNow } = await import('@/together/heard');
    const t0 = roomNow();
    c.wall += 60_000;
    expect(roomNow() - t0).toBe(60_000);
  });
});
