import { presetValues, SoundSchema, type Sound } from '@/player/sound';
import type { SoundTarget } from '@/proto/sound/shared';

/**
 * M13 WP-H (Q1/Q3, P11): the Sound panel's settings while a song from another device plays. They are the OWNER's, never
 * this device's: nothing here reads or writes the app's own `sound` store, so the listener's saved settings stay as they
 * are.
 *
 *   locked    P11 is missing (or the owner's settings are not here yet): every write is dropped.
 *   editable  a change shows at once on the panel, goes to the owner's device once the hand rests (`delayMs`), and the
 *             owner's own version comes back to every device, this one too; that version is what the panel settles on.
 *             A refusal puts the owner's settings back.
 * Pure (the clock and the sender are handed in), tested in src/__tests__/m13-screens.test.ts.
 */
export type EditAnswer = { ok: boolean; need?: string; reason?: string };
export type OwnerTarget = SoundTarget & {
  setLocked(v: boolean): void;
  /** The owner's settings arrived (a new version, or the first one). */
  fromOwner(s: Sound): void;
  /** The panel goes away: a change that still waited is sent now. (It can be used again: React mounts effects twice in development.) */
  end(): void;
};
export const EDIT_DELAY_MS = 250;
/** After an accepted change, the owner's new version normally arrives within a second; until then the panel keeps showing
 *  what was set, so a slider does not jump back. */
export const SETTLE_MS = 4000;

export function createOwnerTarget(o: { sound: Sound; locked: boolean; send: (s: Sound) => Promise<EditAnswer>; refused: (a: EditAnswer) => void; delayMs?: number; settleMs?: number }): OwnerTarget {
  let owners = o.sound;
  let shown = o.sound;
  let locked = o.locked;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let settle: ReturnType<typeof setTimeout> | null = null;
  let flying = false;
  let again = false;
  const listeners = new Set<() => void>();
  const same = (a: Sound, b: Sound) => JSON.stringify(a) === JSON.stringify(b);
  const show = (s: Sound) => {
    if (same(s, shown)) return;
    shown = s;
    for (const l of [...listeners]) l();
  };
  const busy = () => timer !== null || flying || settle !== null;
  const calm = () => {
    if (settle) clearTimeout(settle);
    settle = null;
  };
  async function push() {
    timer = null;
    if (locked) return;
    if (flying) return void (again = true);
    flying = true;
    const a = await o.send(shown).catch((): EditAnswer => ({ ok: false, reason: 'no-answer' }));
    flying = false;
    if (!a.ok) {
      again = false;
      calm();
      show(owners);
      return o.refused(a);
    }
    if (again) return ((again = false), void push());
    if (timer || same(owners, shown)) return;
    calm();
    settle = setTimeout(() => ((settle = null), show(owners)), o.settleMs ?? SETTLE_MS);
  }
  const set = (patch: Partial<Sound>) => {
    if (locked) return;
    show(SoundSchema.parse({ ...shown, preset: 'custom', ...patch }));
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void push(), o.delayMs ?? EDIT_DELAY_MS);
  };
  return {
    get: () => shown,
    set,
    preset: (id) => set(presetValues(id)),
    subscribe: (l) => (listeners.add(l), () => void listeners.delete(l)),
    get locked() {
      return locked;
    },
    setLocked(v) {
      if (v === locked) return;
      locked = v;
      if (v) {
        if (timer) (clearTimeout(timer), (timer = null));
        calm();
        show(owners);
      }
      for (const l of [...listeners]) l();
    },
    fromOwner(s) {
      owners = s;
      if (same(s, shown)) return calm();
      if (!busy()) show(s); // (else: what was just set is on its way)
    },
    end() {
      calm();
      if (timer) (clearTimeout(timer), void push()); // (what was just set still goes out)
    },
  };
}
