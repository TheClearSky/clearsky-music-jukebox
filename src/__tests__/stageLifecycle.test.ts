import { describe, expect, it, vi } from 'vitest';
import { runGate, settleWithin } from '@/stage/lifecycle';

/**
 * R3u2 regression (Deepak 2026-12-12: "sometimes while playing switching to constellation from vinyl just doesnt load
 * it"): a stage disposed while its shaders compiled used to start its frame loop when the compile finished (a zombie
 * loop, measured on the production build), and a compile that never reported left the new stage invisible.
 */
describe('stage run gate', () => {
  it('never starts the loop when the compile finishes after dispose (scene switched mid-compile)', () => {
    const g = runGate();
    expect(g.resume()).toBe(false); // the host shows it before the shaders are ready
    g.dispose(); // the user switches scene
    expect(g.compiled()).toBe(false); // compileAsync resolves later: no loop
    expect(g.running).toBe(false);
    expect(g.resume()).toBe(false);
  });
  it('starts once: on compile if the host wanted frames, else on resume', () => {
    const a = runGate();
    expect(a.resume()).toBe(false);
    expect(a.compiled()).toBe(true);
    expect(a.resume()).toBe(false); // already running: no second loop
    const b = runGate();
    expect(b.compiled()).toBe(false); // hidden while compiling
    expect(b.resume()).toBe(true);
    b.pause();
    expect(b.running).toBe(false);
    expect(b.resume()).toBe(true);
  });
  it('stops waiting for a compile that never reports', async () => {
    vi.useFakeTimers();
    const never = new Promise<void>(() => {});
    const r = settleWithin(never, 6000);
    await vi.advanceTimersByTimeAsync(6001);
    await expect(r).resolves.toBe('timeout');
    await expect(settleWithin(Promise.resolve(), 6000)).resolves.toBe('done');
    await expect(settleWithin(Promise.reject(new Error('x')), 6000)).resolves.toBe('done');
    vi.useRealTimers();
  });
});
