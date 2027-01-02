import { useEffect, useSyncExternalStore } from 'react';

/**
 * The screen stays on while somebody needs it (lyrics, singing, a game, the night screen): one lock for the whole app,
 * lent to each of them. The browser takes it away whenever the page is hidden, so it is asked for again when the page is
 * looked at; it also refuses or takes it when the battery is low.
 *
 *   off      nobody needs it            on       the screen stays on
 *   waiting  asked, or the page is hidden
 *   refused  the browser said no, or took it while the page was looked at (`again` tries once more)
 *   none     this browser cannot do it
 */
export type WakeState = 'off' | 'waiting' | 'on' | 'refused' | 'none';

const holders = new Set<object>();
const listeners = new Set<() => void>();
let state: WakeState = 'off';
let lock: WakeLockSentinel | null = null;
let asking = false;
let cameBack = false;

function set(s: WakeState) {
  if (s === state) return;
  state = s;
  for (const l of [...listeners]) l();
}
const seen = () => document.visibilityState === 'visible';
const without = (): WakeState => (!holders.size ? 'off' : seen() ? 'refused' : 'waiting');

async function ask(): Promise<void> {
  if (!holders.size || lock || asking) return;
  if (typeof navigator === 'undefined' || typeof document === 'undefined' || !navigator.wakeLock) return set('none');
  set('waiting');
  if (!seen()) return;
  asking = true;
  cameBack = false;
  const got = await navigator.wakeLock.request('screen').catch(() => null);
  asking = false;
  if (!holders.size) return void got?.release().catch(() => {}); // (nobody needs it any more)
  if (got && !got.released) {
    lock = got;
    got.addEventListener('release', () => {
      if (lock !== got) return;
      lock = null;
      set(without());
    });
    return set('on');
  }
  // (hidden and back while it was asked: that answer was about the hidden page)
  if (cameBack) return ask();
  set(without());
}
const onLook = () => {
  if (!seen()) return;
  cameBack = asking;
  void ask();
};

export const wakeLock = {
  get: () => state,
  subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  /** Keep the screen on until the returned function is called. */
  hold(): () => void {
    const me = {};
    if (!holders.size && typeof document !== 'undefined') document.addEventListener('visibilitychange', onLook);
    holders.add(me);
    void ask();
    return () => {
      if (!holders.delete(me) || holders.size) return;
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onLook);
      const was = lock;
      lock = null;
      void was?.release().catch(() => {});
      set('off');
    };
  },
  /** After `refused`: try once more (the charger is in now). */
  again: () => void ask(),
};
export const useWakeState = () => useSyncExternalStore(wakeLock.subscribe, wakeLock.get);
/** The screen stays on while `on`. */
export const useWakeLock = (on: boolean) => useEffect(() => (on ? wakeLock.hold() : undefined), [on]);
