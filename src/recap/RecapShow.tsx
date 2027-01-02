import { useEffect, useMemo, useState } from 'react';
import { collections } from '@/collections/collections';
import { saveSongs } from '@/collections/saveSongs';
import { libraryDb, libraryStore, useLibrary } from '@/library/store';
import { infoFromKey } from '@/library/missing';
import { localDay, type PlayRow } from '@/player/playLog';
import { playInOrder, toast } from '@/proto/kit';
import type { AppEvent } from '@/library/db';
import { cardsOf } from './cards';
import { closeDeck, Deck, openDeck, type DeckCard } from './Deck';
import { givePicture, recapPicture } from './picture';
import { buildRecap, recapYears, type Recap } from './recap';
import { count, minutes } from './words';

export const mountRecap = (near: HTMLElement | null) => openDeck(<RecapShow onClose={closeDeck} />, near);

const TOP = 100;
type Log = { plays: PlayRow[]; events: AppEvent[] };

function RecapShow({ onClose }: { onClose: () => void }) {
  const { tracks } = useLibrary();
  const [log, setLog] = useState<Log | 'broken' | null>(null);
  const [year, setYear] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      await collections().load();
      const d = await libraryDb();
      const [plays, events] = await Promise.all([d.getAll('plays'), d.getAll('events')]);
      if (live) setLog({ plays, events });
    })().catch(() => live && setLog('broken'));
    return () => void (live = false);
  }, []);

  const years = useMemo(() => (log && log !== 'broken' ? recapYears(log.plays) : []), [log]);
  const shown = year ?? years[0];
  const r = useMemo(() => {
    if (!log || log === 'broken' || !shown) return null;
    return buildRecap({ year: shown, today: localDay(Date.now(), new Date().getTimezoneOffset()).day, ...log, likes: collections().get().likes, tracks });
    // (the songs as they were when it opened: a running scan must not rebuild the cards under the reader)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [log, shown, tracks.length > 0]);
  const cards = useMemo(() => (r ? cardsOf(r).map((c): DeckCard => ({ ...c, body: (p) => (c.id === 'end' ? <End r={r} again={p.again} onClose={onClose} /> : c.body({ r, next: p.next })) })) : []), [r, onClose]);
  return (
    <Deck
      label={shown ? `Your year ${shown}` : 'Your year'} set={shown ?? 0} cards={cards} onClose={onClose}
      keys={years.length > 1 && <span className="rc-years" role="group" aria-label="Year">{years.slice(0, 4).map((y) => <button key={y} type="button" aria-pressed={y === shown} onClick={() => setYear(y)}>{y}</button>)}</span>}
      empty={!log ? <p>Counting…</p> : log === 'broken' ? <p>Your listening could not be read. Close this and try again.</p> : <><h3 className="rc-big">Nothing to count yet</h3><p>Play some songs. Every minute from now on is in your year.</p></>}
    />
  );
}

function End({ r, again, onClose }: { r: Recap; again: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const top = r.songs.filter((s) => s.plays).slice(0, TOP);
  const name = `Your top songs ${r.year}`;
  const picture = async () => {
    setBusy(true);
    const said = await givePicture(() => recapPicture(r), `my-year-in-music-${r.year}.png`);
    if (said) setDone(said);
    setBusy(false);
  };
  const list = async () => {
    setBusy(true);
    const p = await saveSongs(name, top.map((s) => ({ k: s.k, t: s.t, a: s.a, ms: infoFromKey(s.k).ms })));
    setBusy(false);
    if (p) setDone(`Saved as “${p.name}” in your playlists.`);
    else setDone('The playlist could not be saved.');
  };
  const playAll = () => {
    const by = new Map(libraryStore.get().tracks.filter((t) => !t.unplayable).map((t) => [t.trackKey, t]));
    const here = top.flatMap((s) => by.get(s.k) ?? []);
    if (!here.length) return setDone('None of these songs are on this device now.');
    onClose();
    playInOrder(here, 'playlist', { label: name });
    toast(`Playing ${name.toLowerCase()}`);
  };
  return (
    <>
      <header className="rc-h"><p className="rc-k">That was {r.year}{r.soFar ? ', so far' : ''}</p><h3>{r.type?.name ?? 'Your year in music'}</h3></header>
      <dl className="rc-sum">
        <div><dt>Minutes</dt><dd>{count(minutes(r.heard))}</dd></div>
        <div><dt>Top song</dt><dd>{top[0]?.t ?? '–'}</dd></div>
        <div><dt>Top artist</dt><dd>{r.artists[0]?.name ?? '–'}</dd></div>
        <div><dt>Longest streak</dt><dd>{r.streak.days} {r.streak.days === 1 ? 'day' : 'days'}</dd></div>
      </dl>
      <div className="rc-acts">
        {top.length > 0 && <button type="button" className="rc-key is-main" onClick={playAll}>Play my top {top.length === 1 ? 'song' : `${top.length} songs`}</button>}
        {top.length > 0 && <button type="button" className="rc-key" disabled={busy} onClick={() => void list()}>Save them as a playlist</button>}
        <button type="button" className="rc-key" disabled={busy} onClick={() => void picture()}>Save a picture of my year</button>
        <button type="button" className="rc-key" onClick={again}>From the start</button>
      </div>
      <p className="rc-say" role="status">{done ?? ' '}</p>
    </>
  );
}
