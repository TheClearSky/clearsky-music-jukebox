/**
 * M12 WP1: "Reconnect now" and the one automatic try when the page comes back. Both call the peer library's
 * `restartTransport()` (fresh WebRTC connections; the room, the code and the members stay). Kept in its own module
 * (one factory) so it can be swapped for a library call later.
 *
 * Guards (so it can never loop):
 *  - one restart at a time: a second press while one runs gets the same promise;
 *  - the automatic try needs the page to have come back (`arm`), fires at most ONCE per arm, only while the path is not
 *    direct, only inside the arm window, and never sooner than `minGapMs` after the last restart of any kind;
 *  - it first gives the old path `holdMs` to heal. A page that froze for some seconds (a busy computer, a covered window)
 *    reads "not direct" until the next heartbeat, 2 s later, and a restart then would throw a good link away
 *    (2026-12-19: "the disconnect was real").
 */

export type ReconnectResult = 'ok' | 'nothing' | 'failed';
export type ReconnectWhy = 'button' | 'visible';

export type Reconnector = ReturnType<typeof createReconnector>;

export function createReconnector(deps: {
  restart: (why: ReconnectWhy) => Promise<boolean>;
  log: (event: string, data?: Record<string, unknown>) => void;
  onBusy?: (busy: boolean, result: ReconnectResult | null) => void;
  now?: () => number;
  /** The automatic try waits at least this long after any restart. */
  minGapMs?: number;
  /** How long after the page comes back the automatic try may still fire (the dead path can take a few seconds to show). */
  armMs?: number;
  /** Not direct for this long before the automatic try (0 = at once). */
  holdMs?: number;
  later?: (cb: () => void, ms: number) => void;
}) {
  const now = deps.now ?? Date.now;
  const minGap = deps.minGapMs ?? 20_000;
  const armMs = deps.armMs ?? 15_000;
  const holdMs = deps.holdMs ?? 3000;
  const later = deps.later ?? ((cb: () => void, ms: number) => void setTimeout(cb, ms));
  /** Since when the path is not direct (null = it is). */
  let badSince: number | null = null;
  let running: Promise<ReconnectResult> | null = null;
  let lastAt = -Infinity;
  let armedUntil = 0;
  let autoTries = 0;

  function run(why: ReconnectWhy): Promise<ReconnectResult> {
    if (running) return running;
    const t = now();
    lastAt = t;
    deps.log('restartTransport called', { why });
    deps.onBusy?.(true, null);
    running = deps
      .restart(why)
      .then(
        (ok): ReconnectResult => (ok ? 'ok' : 'nothing'),
        (e: unknown): ReconnectResult => {
          deps.log('restartTransport threw', { error: e instanceof Error ? e.message : String(e) });
          return 'failed';
        },
      )
      .then((r) => {
        deps.log('restartTransport result', { why, result: r, ms: Math.round(now() - t) });
        running = null;
        deps.onBusy?.(false, r);
        return r;
      });
    return running;
  }

  return {
    get busy() {
      return running !== null;
    },
    /** How many automatic tries ran (tests and the log). */
    get autoTries() {
      return autoTries;
    },
    /** The button. */
    now: () => run('button'),
    /** The page came back (visible / pageshow / resume): allow one automatic try for a while. */
    arm() {
      armedUntil = now() + armMs;
    },
    /** Called on every view change: fires the armed try once when the path is not direct. */
    check(notDirect: boolean): Promise<ReconnectResult> | null {
      const t = now();
      if (!notDirect) badSince = null;
      if (!notDirect || armedUntil === 0) return null;
      if (badSince === null) {
        badSince = t;
        if (holdMs > 0) later(() => void (badSince !== null && this.check(true)), holdMs + 50);
      }
      // (a path that goes at the very end of the window still gets its wait)
      if (t > armedUntil + (holdMs && holdMs + 100)) {
        armedUntil = 0;
        return null;
      }
      if (running || t - lastAt < minGap || t - badSince < holdMs) return null;
      armedUntil = 0;
      autoTries++;
      return run('visible');
    },
    disarm() {
      armedUntil = 0;
    },
  };
}
