import { Fold } from '@/ui/Fold';
import { fold } from '@/ui/motion';
import { lazy, Suspense, useSyncExternalStore } from 'react';
import { reconnectNow, useTogether } from '../session';
import { relayInUse, relayOn, relayStale, setRelayOn, subscribeRelay } from './relay';

const RelaySection = lazy(() => import('./RelaySection'));

export const useRelayOn = () => useSyncExternalStore(subscribeRelay, relayOn);
export const RELAY_LABEL = 'Use a relay server';
export const relayWords = (on: boolean) =>
  on
    ? 'The music goes through this server, still encrypted, when no direct link opens. One side’s relay is enough. Kept in this browser only.'
    : 'Off: direct links only. Turn it on when a network blocks them, as some mobile networks do.';

/** In a session, a change counts from the next connections: this makes them. */
export function RelayStale({ className, keyClass }: { className: string; keyClass: string }) {
  const s = useTogether();
  const stale = useSyncExternalStore(subscribeRelay, relayStale);
  const inUse = useSyncExternalStore(subscribeRelay, relayInUse);
  const on = useRelayOn();
  if (s.role === 'none' || !stale) return null;
  return (
    <p ref={fold} role="status" className={className} data-jb="relay-stale">
      This session still uses {inUse ? (on ? 'the settings from before' : 'the relay') : 'no relay'}.{' '}
      <button type="button" className={keyClass} data-jb="relay-reconnect" onClick={() => void reconnectNow()}>
        Reconnect now to {inUse && !on ? 'stop using it' : 'use it'}
      </button>
    </p>
  );
}

/**
 * The session popup's checkbox (2026-12-23: "it should also be in session modal as a checkbox that reveals more
 * inputs", "make sure both are synced"): the same switch and the same form as Settings. `start`: Start / Join saves
 * what was typed (commitRelay), so there is no Save key.
 */
export function RelayCheck({ start = false }: { start?: boolean }) {
  const on = useRelayOn();
  return (
    <div className="tg-relay" data-jb="relay-check-row">
      <label className="tg-check">
        <input type="checkbox" checked={on} onChange={(e) => setRelayOn(e.target.checked)} />
        <span>
          {RELAY_LABEL}
          <small>{relayWords(on)}</small>
        </span>
      </label>
      <Fold open={on}>
        <Suspense fallback={<p className="tg-note">Loading…</p>}>
          <RelaySection look={start ? 'start' : 'popup'} />
        </Suspense>
      </Fold>
      <RelayStale className="tg-note" keyClass="tg-link-btn" />
    </div>
  );
}
