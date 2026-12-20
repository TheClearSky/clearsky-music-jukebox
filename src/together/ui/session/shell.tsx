import { lazy, Suspense, useSyncExternalStore } from 'react';
import { playlistsView } from '@/collections/playlistsView';
import { sessionLib } from '../../sessionLib';
import { remote } from '../../remote';
import { decks, useDecks } from '@/proto/deck';
import './mix.css';

/**
 * M13 WP-H: the session page's pieces inside the shell's own Songs page (ProtoA3): the kicker, the search field and the
 * lazy list. Small on purpose (main chunk); everything else loads with the session.
 */
const Page = lazy(() => import('./SessionPage'));
export const openSession = () => playlistsView.open({ kind: 'session', id: 'songs' });

const total = () => sessionLib.get()?.list().total ?? 0;
const people = () => sessionLib.get()?.people().length ?? 0;
/** For the title card and the Playlists tab's card. */
export function useSessionTitle() {
  const open = useSyncExternalStore(sessionLib.subscribe, () => sessionLib.get() !== null);
  const songs = useSyncExternalStore(sessionLib.subscribe, total);
  const query = useSyncExternalStore(sessionLib.subscribe, sessionLib.query);
  return { open, songs, query, clear: () => sessionLib.setQuery(''), title: query.trim() ? `“${query.trim()}”` : 'Remote Mix' };
}
export function SessionKicker() {
  const songs = useSyncExternalStore(sessionLib.subscribe, total);
  const n = useSyncExternalStore(sessionLib.subscribe, people);
  return (
    <>
      <span className="ax-scan-long">Remote mix · </span>
      {songs === 1 ? '1 song' : `${songs} songs`}
      {n > 0 && ` · ${n === 1 ? 'only you here' : `${n} devices`}`}
    </>
  );
}
/** Opens the shared list: the remote mix, or (no session library) the host's queue page. */
export const openRemote = () => (sessionLib.get() ? openSession() : playlistsView.open({ kind: 'remote', id: 'host' }));
/** In the title card while listening together (2026-12-20: "make a toggle on the banner when connected remotely for
 *  quickly toggling between local songs and remote playlist"). */
export function useMixSwitch() {
  const lib = useSyncExternalStore(sessionLib.subscribe, () => sessionLib.get() !== null);
  const r = useSyncExternalStore(remote.subscribe, () => remote.get().active && !remote.get().demo);
  return lib || r;
}
/** `on`: the remote mix's page is open. With the session library the switch changes this device over (proto/deck.tsx);
 *  Remote opens the mix too, and Local goes back to the own tab. */
export function MixSwitch({ on, onLocal }: { on: boolean; onLocal: () => void }) {
  const d = useDecks();
  const far = d.choose ? d.side === 'remote' : on;
  const go = (side: 'local' | 'remote') => {
    if (d.choose) decks.setSide(side);
    if (side === 'remote') openRemote();
    else if (on) onLocal();
  };
  return (
    <div className="mx-sw" role="group" aria-label="Listen to your own songs or the remote mix">
      <button type="button" aria-pressed={!far} onClick={() => go('local')}>
        Local
      </button>
      <button type="button" aria-pressed={far} onClick={() => go('remote')}>
        Remote
      </button>
    </div>
  );
}
/** The Songs page's search field (without the filter words: filters work on this device's own library). */
export function SessionSearch({ icon }: { icon: React.ReactNode }) {
  const q = useSyncExternalStore(sessionLib.subscribe, sessionLib.query);
  return (
    <label className="sa-search ax-search fx-search ss-search">
      {icon}
      <input type="search" value={q} onChange={(e) => sessionLib.setQuery(e.target.value)} placeholder="Search the remote mix…" aria-label="Search the remote mix" />
    </label>
  );
}
export const SessionPane = ({ onArtist }: { onArtist: (name: string) => void }) => (
  <Suspense fallback={null}>
    <Page onArtist={onArtist} />
  </Suspense>
);
