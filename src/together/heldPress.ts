/**
 * A guest's Play or Pause pressed while the host cannot be reached (its page reloads, the network drops) is kept and
 * sent when the host is back; before, it was lost without a word (2026-12-20: "the guest clicking play doesnt start the
 * song"). Only the last one counts, and only for a minute.
 */
export const HOLD_MS = 60_000;
export function createHeldPress(now: () => number = Date.now) {
  let away: () => boolean = () => false;
  let say: (play: boolean, here: boolean) => void = () => {};
  /** What this device can do about it by itself, now (true: done). */
  let here: (play: boolean) => boolean = () => false;
  let held: { at: number; send: () => void } | null = null;
  return {
    /** The open session's guest: is the host away, and how to tell the person (null: no session). */
    wire(to: { away: () => boolean; say: (play: boolean, here: boolean) => void } | null) {
      held = null;
      away = to?.away ?? (() => false);
      say = to?.say ?? (() => {});
    },
    onHere: (f: ((play: boolean) => boolean) | null) => void (here = f ?? (() => false)),
    /** True = the host is away: kept for later. */
    hold(play: boolean, send: () => void): boolean {
      if (!away()) return false;
      held = { at: now(), send };
      say(play, here(play));
      return true;
    },
    /** The host's own message arrived: it is back. */
    back() {
      const h = held;
      held = null;
      if (h && now() - h.at < HOLD_MS) h.send();
    },
    waiting: () => held !== null,
  };
}
export const heldPress = createHeldPress();
