import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { featurePrefs } from '@/prefs/feature';

/** A feature's own small settings (prefs/feature.ts), in a made-up storage. */
const store = new Map<string, string>();
const KEY = 'clearsky-music-jukebox-made-up-v1';
let other: ((e: { key: string }) => void)[] = [];
let blocked = false;
const shape = { on: z.boolean().default(false), level: z.number().min(0).max(1).default(0.5), look: z.enum(['a', 'b']).default('a') };
beforeEach(() => {
  (store.clear(), (other = []), (blocked = false));
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { if (blocked) throw new Error('full'); store.set(k, v); } });
  vi.stubGlobal('window', { addEventListener: (_: string, f: never) => other.push(f) });
});
afterEach(() => vi.unstubAllGlobals());

describe('a feature’s own settings', () => {
  it('start with their defaults and write nothing; a change is kept and told', () => {
    const p = featurePrefs('made-up', shape);
    expect(p.get()).toEqual({ on: false, level: 0.5, look: 'a' });
    expect(store.size).toBe(0);
    let told = 0;
    const off = p.subscribe(() => told++);
    p.set({ on: true });
    off();
    p.set({ level: 1 });
    expect(told).toBe(1);
    expect([...store.keys()]).toEqual([KEY]); // (the app's own settings are not touched)
    expect(featurePrefs('made-up', shape).get()).toEqual({ on: true, level: 1, look: 'a' });
  });
  it('a damaged value falls back alone; what is not a record at all is the defaults', () => {
    store.set(KEY, '{"on":true,"level":7,"look":"gone","more":1}');
    expect(featurePrefs('made-up', shape).get()).toEqual({ on: true, level: 0.5, look: 'a' });
    for (const bad of ['{', 'null', '3', '"x"']) {
      store.set(KEY, bad);
      expect(featurePrefs('made-up', shape).get()).toEqual({ on: false, level: 0.5, look: 'a' });
    }
  });
  it('another tab’s change holds here too; the same value is the same object (a screen does not draw for nothing)', () => {
    const p = featurePrefs('made-up', shape);
    expect(p.get()).toBe(p.get());
    let told = 0;
    p.subscribe(() => told++);
    store.set(KEY, '{"look":"b"}');
    other.forEach((f) => f({ key: 'something else' }));
    expect(told).toBe(0);
    other.forEach((f) => f({ key: KEY }));
    expect([told, p.get().look]).toEqual([1, 'b']);
  });
  it('a full storage: the setting holds for this page', () => {
    const p = featurePrefs('made-up', shape);
    blocked = true;
    p.set({ on: true });
    expect(p.get().on).toBe(true);
  });
  it('a field without a default is refused at once, by whoever writes the feature', () => {
    expect(() => featurePrefs('made-up', { name: z.string() })).toThrow();
  });
});
