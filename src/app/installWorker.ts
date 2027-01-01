/**
 * The page side of "start without internet" (public/session-sw.js, part 2). Production builds only: the dev server has
 * no list of files, and there the worker is registered by a session alone (together/bytes/swBridge.ts).
 */
const FILE = `${import.meta.env.BASE_URL}session-sw.js`;

/** How long the first screen has the line for itself. */
const SETTLE_MS = 4000;

/** Who sends session songs through the worker right now: while anyone does, a new worker does not take over. */
const pipes = new Set<symbol>();
export function pipeOpen(): () => void {
  const me = Symbol('pipe');
  pipes.add(me);
  return () => void pipes.delete(me);
}

/** What the worker is told about this page: the start file it runs (its release) and whether it may be disturbed. */
export function aboutPage(script: string | undefined, base: string): { entry: string; busy: boolean } {
  const path = script ? new URL(script).pathname : '';
  return { entry: path.startsWith(base) ? path.slice(base.length) : path, busy: pipes.size > 0 };
}

/** What to say when a part of the app could not be loaded. `reload` = offer to open the newest page. */
export const lostPart = (online: boolean) =>
  online ? { text: 'This part could not load. The app may have been updated.', reload: true } : { text: 'This part needs internet the first time.', reload: false };

export function startOffline(say: (text: string, action?: { label: string; run: () => void }) => void) {
  // (Vite's own event; the error itself goes on to whoever asked for the part)
  window.addEventListener('vite:preloadError', () => {
    const { text, reload } = lostPart(navigator.onLine);
    say(text, reload ? { label: 'Reload', run: () => location.reload() } : undefined);
  });
  const sw = 'serviceWorker' in navigator && window.isSecureContext ? navigator.serviceWorker : null;
  if (!sw) return;
  sw.addEventListener('message', (e) => {
    if ((e.data as { t?: string } | null)?.t !== 'jb-page') return;
    e.ports[0]?.postMessage(aboutPage(document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src, import.meta.env.BASE_URL));
  });
  const go = async () => {
    try {
      await sw.register(FILE, { scope: import.meta.env.BASE_URL });
      const reg = await sw.ready;
      reg.active?.postMessage({ t: 'jb-hello' });
      reg.waiting?.postMessage({ t: 'jb-hello', waiting: true });
    } catch {
      // private mode, or no internet: the app works as before
    }
  };
  // After the load, and then some: the first screen fetches its own parts after the load event, and on a slow line the
  // files for later (about 1 MB) took the room from them (measured 2027-01-01).
  const quiet = () => ('requestIdleCallback' in window ? requestIdleCallback(() => void go(), { timeout: 4000 }) : void go());
  const later = () => setTimeout(quiet, SETTLE_MS);
  if (document.readyState === 'complete') later();
  else window.addEventListener('load', later, { once: true });
}
