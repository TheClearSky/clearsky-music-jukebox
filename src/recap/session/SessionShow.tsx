import { useMemo, useState } from 'react';
import { saveSongs } from '@/collections/saveSongs';
import { localKey } from '@/library/localKey';
import { trackId } from '@/library/search';
import { useLibrary } from '@/library/store';
import { player } from '@/player/player';
import { toast } from '@/proto/kit';
import type { Note } from '@/together/recap/note';
import { recapStore } from '@/together/recap/store';
import { Deck } from '../Deck';
import { givePicture } from '../picture';
import { many, time } from '../words';
import { buildSession, dateOf, titleOf, type SessionRecap } from './build';
import { cardsOf, type Here } from './cards';
import { sessionPicture } from './picture';
import './session.css';

/** A moment is heard with the seconds that lead to it. */
const LEAD_S = 5;

export function SessionShow({ note, onClose }: { note: Note; onClose: () => void }) {
  const { tracks } = useLibrary();
  const r = useMemo(() => buildSession(note), [note]);
  const here = useMemo((): Here => {
    const want = new Set(note.songs.map((s) => localKey(s.k)));
    const by = new Map(tracks.filter((t) => want.has(t.trackKey)).map((t) => [t.trackKey, t]));
    return {
      coverOf: (k) => by.get(localKey(k))?.coverId ?? null,
      hear: (k) => {
        const t = by.get(localKey(k));
        return t && !t.unplayable ? (sec) => void player.playNowHere(trackId(t)).then(() => player.seek(Math.max(0, sec - LEAD_S))) : null;
      },
    };
  }, [note, tracks]);
  const cards = useMemo(() => cardsOf(r, here, (p) => <End r={r} here={here} again={p.again} onClose={onClose} />), [r, here, onClose]);
  return <Deck look="session" label={`Your session: ${titleOf(r)}`} set={note.id} cards={cards} onClose={onClose} />;
}

function End({ r, here, again, onClose }: { r: SessionRecap; here: Here; again: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [names, setNames] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const work = async (f: () => Promise<string | null>) => {
    setBusy(true);
    const said = await f();
    setBusy(false);
    if (said) setDone(said);
  };
  const day = new Date(r.note.from).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
  const list = async () => {
    const songs = [...new Map(r.songs.map((s) => [s.k, { k: localKey(s.k), t: s.t, a: s.a || 'Unknown artist', ms: s.ms }])).values()];
    const p = await saveSongs(`${titleOf(r)}, ${day}`, songs);
    return p ? `Saved as “${p.name}” in your playlists.` : 'The playlist could not be saved.';
  };
  const gone = () => {
    onClose();
    void recapStore.remove(r.note.id);
    toast('The recap is deleted', { label: 'Undo', run: () => void recapStore.put(r.note) });
  };
  return (
    <>
      <header className="rc-h"><p className="rc-k">{dateOf(r.note.from)}</p><h3>{titleOf(r)}</h3></header>
      <dl className="rc-sum">
        <div><dt>Together</dt><dd>{time(r.note.together)}</dd></div>
        <div><dt>Songs</dt><dd>{r.songs.length}</dd></div>
        {r.artist && <div><dt>Most of all</dt><dd className="rc-one">{r.artist.name}</dd></div>}
      </dl>
      <div className="rc-acts">
        <button type="button" className="rc-key is-main" disabled={busy} onClick={() => void work(list)}>Save the {many(new Set(r.songs.map((s) => s.k)).size, 'song')} as a playlist</button>
        <button type="button" className="rc-key" disabled={busy} onClick={() => void work(() => givePicture(() => sessionPicture(r, names, here.coverOf), 'our-session.png'))}>Save a picture</button>
        {r.others.length > 0 && <button type="button" role="switch" aria-checked={names} className="rc-switch" onClick={() => setNames(!names)}><i aria-hidden /><span>Their names in the picture</span></button>}
        <div className="rc-pair">
          <button type="button" className="rc-key" onClick={again}>From the start</button>
          <button type="button" className="rc-key" onClick={gone}>Delete recap</button>
        </div>
      </div>
      <p className="rc-say" role="status">{done ?? ' '}</p>
    </>
  );
}
