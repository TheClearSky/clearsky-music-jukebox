import { lazy, Suspense, useSyncExternalStore } from 'react';
import { place } from '@/lib/place';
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
  const whose = useWhereName();
  return { open, songs, query, clear: () => sessionLib.setQuery(''), title: query.trim() ? `“${query.trim()}”` : whose ? `${whose}’s library` : 'Remote Mix' };
}
/** Null = the mix, else the member whose whole library the mix page looks through (before the page sets it: the one a
 *  reload came back to, lib/place.ts). */
export const whereNow = (): string | null => {
  const w = sessionLib.where();
  return w === undefined ? (place.get().where ?? null) : w;
};
/** Whose whole library the mix page looks through (null: the mix itself). */
export function useWhereName(): string | null {
  return useSyncExternalStore(sessionLib.subscribe, () => {
    const id = whereNow();
    return (id && sessionLib.get()?.people().find((p) => p.id === id && !p.me)?.name) || null;
  });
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
  // 2026-12-21 ("when i open other playlists, toggle in header stays on remote, should become local"): the title card's
  // switch says which page is open; what this device hears is the bar's and the Queue card's switch.
  const far = on;
  const go = (side: 'local' | 'remote') => {
    // (a press does what is not so yet: the side this device hears, and the page)
    if (d.choose && d.side !== side) decks.setSide(side);
    if (side === 'remote') !on && openRemote();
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
  const whose = useWhereName();
  const what = whose ? `${whose}’s library` : 'the remote mix';
  return (
    <label className="sa-search ax-search fx-search ss-search">
      {icon}
      <input type="search" value={q} onChange={(e) => sessionLib.setQuery(e.target.value)} placeholder={`Search ${what}…`} aria-label={`Search ${what}`} />
    </label>
  );
}
export const SessionPane = ({ onArtist }: { onArtist: (name: string) => void }) => (
  <Suspense fallback={null}>
    <Page onArtist={onArtist} />
  </Suspense>
);
