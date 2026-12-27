import { fold } from '@/ui/motion';
import { openSession, useSessionTitle } from './session/shell';
import './remoteCard.css';

/**
 * The remote mix in the Playlists tab: a card on top of the tab while a session runs (it opens the session's page).
 * Light on purpose: the tab imports it without the session engine. (2026-12-22: the host's own queue as a second
 * "remote playlist" is gone with the stream-only session; everything flows through the mix.)
 */
export function RemoteSection() {
  const ses = useSessionCard();
  if (!ses) return null;
  return (
    <section ref={fold} className="pl-sec" aria-label="Remote mix">
      <h2 className="pl-h">
        <span>Remote</span>
        <span className="pl-h-note">One temporary playlist for everyone here · it ends with the session</span>
      </h2>
      {ses}
    </section>
  );
}

/** M13 WP-H: ONE card leads to ONE page, the session's songs. Null: no session library open. */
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

/** A guest with no music of their own (the empty library) still gets to the remote mix (M12 D1). */
export function RemoteEmptyLink() {
  return useSessionCard(' rq-card-empty');
}
