import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import { saveLocal } from '@/lib/keepStorage';
import { onOtherTabWrite } from '@/lib/tab';

/**
 * A feature's own small settings, in this browser only, beside the app's (prefs.ts is not edited for them). Every field
 * has a default. A stored value that is damaged or no longer allowed falls back alone; the others stay.
 *
 *   export const voicePrefs = featurePrefs('voice', { headphones: z.boolean().default(false) });
 *   voicePrefs.get().headphones · voicePrefs.set({ headphones: true }) · voicePrefs.use()
 */
export function featurePrefs<S extends z.ZodRawShape>(name: string, shape: S) {
  type Value = z.output<z.ZodObject<S>>;
  const key = `clearsky-music-jukebox-${name}-v1`;
  const schema = z.object(shape);
  const first = schema.parse({}) as Value; // (throws at once when a field has no default)
  const read = (): Value => {
    let raw: unknown = null;
    try {
      raw = JSON.parse(localStorage.getItem(key) ?? 'null');
    } catch {
      // no storage, or not JSON
    }
    if (!raw || typeof raw !== 'object') return first;
    const out: Record<string, unknown> = { ...first };
    for (const k of Object.keys(shape)) {
      const r = z.safeParse(shape[k], (raw as Record<string, unknown>)[k]);
      if (r.success) out[k] = r.data;
    }
    return out as Value;
  };
  let state: Value | null = null; // (read at the first look: a feature nobody uses costs no reading)
  const listeners = new Set<() => void>();
  const tell = () => [...listeners].forEach((l) => l());
  onOtherTabWrite(key, () => ((state = read()), tell()));
  const store = {
    get: (): Value => (state ??= read()),
    set(patch: Partial<Value>) {
      state = { ...store.get(), ...patch };
      saveLocal(key, JSON.stringify(state));
      tell();
    },
    subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
    use: (): Value => useSyncExternalStore(store.subscribe, store.get),
  };
  return store;
}
