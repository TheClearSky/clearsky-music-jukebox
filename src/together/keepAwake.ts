/**
 * A hidden page of a session that makes no sound is put to the back of the queue: Chrome drops its process to the lowest
 * priority and its timers to one per second. On a busy computer it then stands still for seconds (measured 4.4 s; over
 * 6 s reads as "gone" at the other side), and a guest's Play waits until the host's covered window runs again
 * (2026-12-20: "it started playing like 20 seconds after and it first disconnected and reconnected").
 *
 * A page that makes sound is spared, so while the page is hidden this plays a constant, inaudible signal (-66 dB, no
 * frequency at all; Chrome counts sound from -72 dB). Same test, same moment: longest stall 0.4 s, timers at full speed.
 *
 * Only on computers (a phone stops a hidden page in other ways, and its battery matters), only while `wanted()`, and it
 * gives up after `quietMs` without music, so a forgotten session does not keep a laptop awake.
 */
export const KEEP_AWAKE_LEVEL = 0.0005;
export const KEEP_AWAKE_QUIET_MS = 30 * 60_000;

/**
 * Is another device there to wait for this page? (2026-12-21, option B: "even when nothing is playing the site tries to
 * play something, i can see it on the tab": Chrome shows its speaker for the signal, so a host waiting alone has none.)
 * The host: at least one guest online. A guest: live with the host.
 */
export function othersHere(x: { role: 'host' | 'guest'; guestsOnline: number; view: string }): boolean {
  return x.role === 'host' ? x.guestsOnline > 0 : x.view === 'live';
}

/** Should the signal run now? (Pure, for the tests.) */
export function keepAwakeNow(x: { hidden: boolean; mobile: boolean; wanted: boolean; quietForMs: number }, quietMs = KEEP_AWAKE_QUIET_MS): boolean {
  return x.hidden && !x.mobile && x.wanted && x.quietForMs < quietMs;
}

const isMobile = () => {
  const n = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  return n.userAgentData?.mobile ?? /Android|iPhone|iPad|Mobile/i.test(n.userAgent);
};

export function createKeepAwake(d: { wanted: () => boolean; playing: () => boolean; log: (event: string, data?: Record<string, unknown>) => void }) {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof AudioContext === 'undefined') return { check() {}, end() {} };
  let ctx: AudioContext | null = null;
  let on = false;
  let lastPlaying = Date.now();
  const check = () => {
    const now = Date.now();
    if (d.playing()) lastPlaying = now;
    const want = keepAwakeNow({ hidden: document.visibilityState === 'hidden', mobile: isMobile(), wanted: d.wanted(), quietForMs: now - lastPlaying });
    if (want === on) return;
    on = want;
    try {
      if (want && !ctx) {
        ctx = new AudioContext();
        const src = ctx.createConstantSource();
        const gain = ctx.createGain();
        gain.gain.value = KEEP_AWAKE_LEVEL;
        src.connect(gain).connect(ctx.destination);
        src.start();
      }
      // (Without a tap since the page loaded the browser refuses: then the page is as slow as before, nothing else.)
      void (want ? ctx?.resume() : ctx?.suspend())?.catch(() => {});
      d.log(want ? 'kept awake while hidden' : 'keep awake off');
    } catch (e) {
      d.log('keep awake failed', { error: e instanceof Error ? e.name : String(e) });
    }
  };
  document.addEventListener('visibilitychange', check);
  return {
    check,
    end() {
      document.removeEventListener('visibilitychange', check);
      void ctx?.close().catch(() => {});
      ctx = null;
      on = false;
    },
  };
}
