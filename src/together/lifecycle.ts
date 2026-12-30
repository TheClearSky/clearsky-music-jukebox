/**
 * M12 WP2/WP3: the page lifecycle while a Listen together session runs. Every event goes into the debug log (so a
 * real-phone test shows what the browser did when the screen locked or the app went to the background), and the
 * session hears when the page comes back (`onBack`: visible again, online again or on another network, a `pageshow` from the back/forward cache, or
 * Chrome's `resume` after a freeze).
 */
export function watchLifecycle(log: (event: string, data?: Record<string, unknown>) => void, onBack: (why: string, hiddenMs: number | null) => void): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  let hiddenAt: number | null = document.visibilityState === 'hidden' ? Date.now() : null;
  const back = (why: string) => {
    const ms = hiddenAt === null ? null : Date.now() - hiddenAt;
    hiddenAt = null;
    onBack(why, ms);
  };
  const vis = () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      log('page hidden');
    } else {
      log('page visible', { hiddenMs: hiddenAt === null ? null : Date.now() - hiddenAt });
      back('visible');
    }
  };
  const pagehide = (e: PageTransitionEvent) => log('pagehide', { persisted: e.persisted });
  const pageshow = (e: PageTransitionEvent) => {
    log('pageshow', { persisted: e.persisted });
    if (e.persisted) back('pageshow');
  };
  const freeze = () => log('page frozen');
  const resume = () => {
    log('page resumed (after a freeze)');
    back('resume');
  };
  // (another network, or one again: the old path is most likely dead)
  const online = () => (log('network online'), onBack('online', null));
  const net = (navigator as { connection?: EventTarget }).connection;
  const changed = () => (log('network changed'), onBack('network', null));
  const offline = () => log('network offline');
  const focus = () => log('window focus');
  const blur = () => log('window blur');
  document.addEventListener('visibilitychange', vis);
  window.addEventListener('pagehide', pagehide);
  window.addEventListener('pageshow', pageshow);
  document.addEventListener('freeze', freeze);
  document.addEventListener('resume', resume);
  window.addEventListener('online', online);
  window.addEventListener('offline', offline);
  net?.addEventListener?.('change', changed);
  window.addEventListener('focus', focus);
  window.addEventListener('blur', blur);
  log('lifecycle watch on', { visibility: document.visibilityState, online: navigator.onLine });
  return () => {
    document.removeEventListener('visibilitychange', vis);
    window.removeEventListener('pagehide', pagehide);
    window.removeEventListener('pageshow', pageshow);
    document.removeEventListener('freeze', freeze);
    document.removeEventListener('resume', resume);
    window.removeEventListener('online', online);
    window.removeEventListener('offline', offline);
    net?.removeEventListener?.('change', changed);
    window.removeEventListener('focus', focus);
    window.removeEventListener('blur', blur);
  };
}
