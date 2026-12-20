import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKeepAwake, KEEP_AWAKE_LEVEL, KEEP_AWAKE_QUIET_MS, keepAwakeNow, othersHere } from '@/together/keepAwake';

describe('keep awake: a hidden, silent page of a session', () => {
  const base = { hidden: true, mobile: false, wanted: true, quietForMs: 0 };
  it('runs only hidden, on a computer, in a session, and not for ever', () => {
    expect(keepAwakeNow(base)).toBe(true);
    expect(keepAwakeNow({ ...base, hidden: false })).toBe(false);
    expect(keepAwakeNow({ ...base, mobile: true })).toBe(false);
    expect(keepAwakeNow({ ...base, wanted: false })).toBe(false);
    expect(keepAwakeNow({ ...base, quietForMs: KEEP_AWAKE_QUIET_MS })).toBe(false);
  });
  it('only while another device is there: a host waiting alone shows no speaker on its tab (2026-12-21)', () => {
    expect(othersHere({ role: 'host', guestsOnline: 0, view: 'live' })).toBe(false);
    expect(othersHere({ role: 'host', guestsOnline: 1, view: 'live' })).toBe(true);
    expect(othersHere({ role: 'guest', guestsOnline: 0, view: 'live' })).toBe(true);
    expect(othersHere({ role: 'guest', guestsOnline: 0, view: 'reconnecting' })).toBe(false);
    expect(othersHere({ role: 'guest', guestsOnline: 0, view: 'host-left' })).toBe(false);
  });
  it('is far below hearing and above what Chrome counts as sound (-72 dB)', () => {
    const db = 20 * Math.log10(KEEP_AWAKE_LEVEL);
    expect(db).toBeGreaterThan(-70);
    expect(db).toBeLessThan(-60);
  });
  afterEach(() => vi.unstubAllGlobals());
  it('starts when the page is hidden, stops when it is shown, and closes at the end', () => {
    const calls: string[] = [];
    let vis = 'visible';
    let onVis = () => {};
    const node = { connect: (x: unknown) => x, start() {}, gain: { value: 0 } };
    class Ctx {
      destination = {};
      createConstantSource = () => node;
      createGain = () => node;
      resume = async () => void calls.push('resume');
      suspend = async () => void calls.push('suspend');
      close = async () => void calls.push('close');
    }
    vi.stubGlobal('window', {});
    vi.stubGlobal('navigator', { userAgent: 'Windows' });
    vi.stubGlobal('AudioContext', Ctx);
    vi.stubGlobal('document', { get visibilityState() { return vis; }, addEventListener: (_: string, f: () => void) => (onVis = f), removeEventListener() {} });
    const k = createKeepAwake({ wanted: () => true, playing: () => false, log: () => {} });
    k.check();
    expect(calls).toEqual([]);
    vis = 'hidden';
    onVis();
    k.check();
    expect(calls).toEqual(['resume']);
    vis = 'visible';
    onVis();
    expect(calls).toEqual(['resume', 'suspend']);
    k.end();
    expect(calls.at(-1)).toBe('close');
  });
});
