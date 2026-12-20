import { lazy, Suspense } from 'react';
import { playlistsView } from '@/collections/playlistsView';
import { remoteName, useRemote } from '../remote';
import { sessionLib } from '../sessionLib';
import { openSession, useSessionTitle } from './session/shell';
import './remoteCard.css';

/**
 * M12 WP4 (D1): the guest's remote temporary playlist in the Playlists tab: a card on top of the tab while a session
 * runs (it opens the page), and the page itself (a lazy chunk). Light on purpose: the tab imports it without the
 * session engine; the store (remote.ts) is filled by the engine.
 */
export function RemoteSection() {
  const r = useRemote();
  const ses = useSessionCard();
  if (ses)
    return (
      <section className="pl-sec" aria-label="Remote mix">
        <h2 className="pl-h">
          <span>Remote</span>
          <span className="pl-h-note">One temporary playlist for everyone here · it ends with the session</span>
        </h2>
        {ses}
      </section>
    );
  if (!r.active) return null;
  const n = r.cache.total;
  return (
    <section className="pl-sec" aria-label="Remote playlist">
      <h2 className="pl-h">
        <span>Remote</span>
        <span className="pl-h-note">{r.host || 'The host'}’s queue, live · it can’t be saved yet</span>
      </h2>
      <button type="button" className="rq-card" onClick={() => playlistsView.open({ kind: 'remote', id: 'host' })} aria-label={`Open ${remoteName(r.host)}, ${n} songs`}>
        <span className="rq-card-k">Remote playlist · live</span>
        <span className="rq-card-t">{remoteName(r.host)}</span>
        <span className="rq-card-f">
          <span>{n === 1 ? '1 song' : `${n} songs`}</span>
          <span>{r.label ? `Playing from ${r.label}` : 'Open'}</span>
        </span>
        <span className="rq-card-stamp">Remote</span>
      </button>
    </section>
  );
}

/** M13 WP-H: with the session library open, ONE card leads to ONE page, the session's songs (the host's queue is a key on
 *  that page, and Back from it returns there), instead of two pages that look alike. Null: no session library. */
function useSessionCard(extra = '') {
  const c = useSessionTitle();
  if (!c.open) return null;
  const words = c.songs === 1 ? '1 song' : `${c.songs} songs`;
  return (
    <button type="button" className={`rq-card${extra}`} onClick={openSession} aria-label={`Open the remote mix, ${words}`}>
      <span className="rq-card-k">Listening together · live</span>
      <span className="rq-card-t">Remote mix</span>
      <span className="rq-card-f">
        <span>{words}</span>
        <span>Open</span>
      </span>
      {!extra && <span className="rq-card-stamp">Temporary</span>}
    </button>
  );
}
/** Back from the host's queue: to the session's songs when that is where it was opened from. */
export const closeRemote = () => (sessionLib.get() ? openSession() : playlistsView.close());

const Page = lazy(() => import('./RemotePage'));
/** The opened remote playlist (PlaylistPageHost mounts it for `{ kind: 'remote' }`). */
export function RemotePageHost({ onClose }: { onClose: () => void }) {
  return (
    <Suspense fallback={null}>
      <Page onClose={onClose} />
    </Suspense>
  );
}

/** A guest with no music of their own (the empty library) still gets to the host's queue (M12 D1). */
export function RemoteEmptyLink() {
  const r = useRemote();
  const ses = useSessionCard(' rq-card-empty');
  if (ses) return ses;
  if (!r.active) return null;
  return (
    <button type="button" className="rq-card rq-card-empty" onClick={() => playlistsView.open({ kind: 'remote', id: 'host' })}>
      <span className="rq-card-k">Listening together · remote playlist</span>
      <span className="rq-card-t">{remoteName(r.host)}</span>
      <span className="rq-card-f">
        <span>{r.cache.total === 1 ? '1 song' : `${r.cache.total} songs`} · the host’s queue, live</span>
      </span>
    </button>
  );
}
