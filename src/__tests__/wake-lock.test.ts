import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wakeLock } from '@/lib/wakeLock';

/** One screen lock for the whole app (lib/wakeLock.ts), on a made-up browser. */
let vis = 'visible';
let onVis: (() => void) | null = null;
let asked = 0;
let refuse = false;
let locks: { released: boolean; gone?: () => void; release(): Promise<void>; addEventListener(t: string, f: () => void): void }[] = [];
const request = async () => {
  asked++;
  await Promise.resolve();
  if (refuse || vis !== 'visible') throw new Error('NotAllowedError');
  const l = { released: false, gone: undefined as (() => void) | undefined, async release() { if (!l.released) ((l.released = true), l.gone?.()); }, addEventListener: (_: string, f: () => void) => void (l.gone = f) };
  locks.push(l);
  return l;
};
const held = () => locks.filter((l) => !l.released).length;
const settle = () => new Promise((r) => setTimeout(r, 0));
const look = async (v: 'visible' | 'hidden') => {
  vis = v;
  if (v === 'hidden') for (const l of locks) void l.release(); // (the browser lets go by itself)
  onVis?.();
  await settle();
};
let open: (() => void)[] = [];
const hold = () => { const off = wakeLock.hold(); open.push(off); return off; };
beforeEach(() => {
  ((vis = 'visible'), (onVis = null), (asked = 0), (refuse = false), (locks = []), (open = []));
  vi.stubGlobal('document', { get visibilityState() { return vis; }, addEventListener: (_: string, f: () => void) => (onVis = f), removeEventListener: () => (onVis = null) });
  vi.stubGlobal('navigator', { wakeLock: { request } });
});
afterEach(async () => {
  open.forEach((f) => f());
  await settle();
  vi.unstubAllGlobals();
});

describe('the screen stays on', () => {
  it('one lock for everybody who needs it, and it goes with the last of them', async () => {
    const a = hold(), b = hold();
    await settle();
    expect([asked, held(), wakeLock.get()]).toEqual([1, 1, 'on']);
    a();
    a(); // (twice is once)
    await settle();
    expect([held(), wakeLock.get()]).toEqual([1, 'on']);
    b();
    await settle();
    expect([held(), wakeLock.get(), onVis]).toEqual([0, 'off', null]);
  });
  it('the browser takes it with the page; it is asked for again when the page is looked at', async () => {
    hold();
    await settle();
    await look('hidden');
    expect([held(), wakeLock.get()]).toEqual([0, 'waiting']);
    await look('visible');
    expect([held(), wakeLock.get()]).toEqual([1, 'on']);
  });
  it('let go while it was still asked for: nothing stays on', async () => {
    hold()();
    await settle();
    expect([held(), wakeLock.get()]).toEqual([0, 'off']);
  });
  it('hidden and back while it was asked for: asked once more', async () => {
    hold();
    vis = 'hidden';
    onVis!();
    await Promise.resolve();
    vis = 'visible';
    onVis!();
    await settle();
    expect([held(), wakeLock.get()]).toEqual([1, 'on']);
  });
  it('refused, or taken while the page is looked at (battery): said, not asked in a loop, and `again` tries', async () => {
    refuse = true;
    hold();
    await settle();
    expect([asked, wakeLock.get()]).toEqual([1, 'refused']);
    refuse = false;
    wakeLock.again();
    await settle();
    expect(wakeLock.get()).toBe('on');
    void locks[0].release();
    expect([asked, wakeLock.get()]).toEqual([2, 'refused']);
  });
  it('a browser without it says so', async () => {
    vi.stubGlobal('navigator', {});
    const off = hold();
    expect(wakeLock.get()).toBe('none');
    off();
    expect(wakeLock.get()).toBe('off');
  });
});
