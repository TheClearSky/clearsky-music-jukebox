import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { collections } from '@/collections/collections';
import { saveSongs } from '@/collections/saveSongs';
import { useBack } from '@/lib/back';
import { libraryDb, libraryStore, useLibrary } from '@/library/store';
import { infoFromKey } from '@/library/missing';
import { localDay, type PlayRow } from '@/player/playLog';
import { I, playInOrder, toast } from '@/proto/kit';
import { reducedMotion } from '@/prefs/prefs';
import { pop, useBoth } from '@/ui/motion';
import type { AppEvent } from '@/library/db';
import { cardsOf } from './cards';
import { recapPicture } from './picture';
import { buildRecap, recapYears, type Recap } from './recap';
import { count, minutes } from './words';
import './recap.css';

let root: Root | null = null, host: HTMLElement | null = null, back: HTMLElement | null = null;
function close() {
  root?.unmount();
  host?.remove();
  root = host = null;
  back?.focus?.({ preventScroll: true });
  back = null;
}
export function mountRecap(near: HTMLElement | null) {
  close();
  back = near;
  host = document.createElement('div');
  (document.querySelector('.px-root') ?? document.body).appendChild(host);
  root = createRoot(host);
  root.render(<RecapShow onClose={close} />);
}

const TOP = 100;
/** How long a card stays by itself. */
const STAY = 9000;
type Log = { plays: PlayRow[]; events: AppEvent[] };

function RecapShow({ onClose }: { onClose: () => void }) {
  const { tracks } = useLibrary();
  const [log, setLog] = useState<Log | 'broken' | null>(null);
  const [year, setYear] = useState<number | null>(null);
  const [at, setAt] = useState(0);
  const [paused, setPaused] = useState(reducedMotion);
  const box = useRef<HTMLDivElement>(null);
  const boxRef = useBoth(box, pop);
  useBack(true, onClose);
  useEffect(() => {
    let live = true;
    (async () => {
      await collections().load();
      const d = await libraryDb();
      const [plays, events] = await Promise.all([d.getAll('plays'), d.getAll('events')]);
      if (live) setLog({ plays, events });
    })().catch(() => live && setLog('broken'));
    box.current?.focus({ preventScroll: true });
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
  const cards = useMemo(() => (r ? cardsOf(r) : []), [r]);
  const card = cards[at];
  const go = (by: number) => setAt((i) => Math.max(0, Math.min(cards.length - 1, i + by)));
  const run = !!card && !card.wait && !paused;
  // The card's time is a timer (the bar on top only shows it: with reduced motion that one jumps to its end at once).
  const left = useRef(STAY);
  useEffect(() => void (left.current = STAY), [shown, at]);
  useEffect(() => {
    if (!run) return;
    const t0 = performance.now();
    // (out of sight nothing moves on)
    const on = () => (document.hidden ? document.addEventListener('visibilitychange', on, { once: true }) : go(1));
    const t = setTimeout(on, left.current);
    return () => {
      clearTimeout(t);
      document.removeEventListener('visibilitychange', on);
      left.current = Math.max(500, left.current - (performance.now() - t0));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, shown, at]);

  useEffect(() => {
    const el = box.current!;
    const key = (e: KeyboardEvent) => {
      // (the page under it has keys of its own: none of them while this is open)
      e.stopPropagation();
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Tab') {
        const all = [...el.querySelectorAll<HTMLElement>('button:not(:disabled)')].filter((b) => b.getClientRects().length), i = all.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        all[(i + (e.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
      } else if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) (e.preventDefault(), setPaused((p) => !p));
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });

  return (
    <div ref={boxRef} className="rc" role="dialog" aria-modal="true" aria-label={shown ? `Your year ${shown}` : 'Your year'} tabIndex={-1} data-ground={card?.ground ?? 'velvet'}>
      {card && at > 0 && <button type="button" className="rc-side is-back" aria-label="Card before" onClick={() => go(-1)}>‹</button>}
      <div className="rc-card" data-ground={card?.ground ?? 'velvet'} data-paused={!run || undefined} onClick={(e) => !(e.target as HTMLElement).closest('button') && card && go(e.clientX < e.currentTarget.getBoundingClientRect().left + e.currentTarget.clientWidth * 0.3 ? -1 : 1)}>
        <div className="rc-top">
          <div className="rc-steps" aria-hidden>
            {cards.map((c, i) => <i key={c.id} data-is={i < at ? 'done' : i === at ? 'now' : undefined}>{i === at && <b key={c.id} style={{ animationDuration: `${STAY}ms` }}/>}</i>)}
          </div>
          <div className="rc-keys">
            {years.length > 1 && <span className="rc-years" role="group" aria-label="Year">{years.slice(0, 4).map((y) => <button key={y} type="button" aria-pressed={y === shown} onClick={() => (setYear(y), setAt(0))}>{y}</button>)}</span>}
            <span className="rc-gap" />
            {card && !card.wait && <button type="button" aria-label={paused ? 'Go on by itself' : 'Hold this card'} title={paused ? 'Go on by itself' : 'Hold this card'} onClick={() => setPaused(!paused)}>{paused ? '▶' : '❚❚'}</button>}
            <button type="button" aria-label="Close" onClick={onClose}><I.close size={18} /></button>
          </div>
        </div>
        {card ? (
          <section key={`${shown}-${card.id}`} className="rc-body" data-card={card.id} aria-live="polite">
            {card.id === 'end' ? <End r={r!} again={() => setAt(0)} onClose={onClose} /> : card.body({ r: r!, next: () => go(1) })}
          </section>
        ) : (
          <section className="rc-body"><div className="rc-mid">
            {!log ? <p>Counting…</p> : log === 'broken' ? <p>Your listening could not be read. Close this and try again.</p> : <><h3 className="rc-big">Nothing to count yet</h3><p>Play some songs. Every minute from now on is in your year.</p></>}
          </div></section>
        )}
      </div>
      {card && at < cards.length - 1 && <button type="button" className="rc-side is-next" aria-label="Next card" onClick={() => go(1)}>›</button>}
    </div>
  );
}

function End({ r, again, onClose }: { r: Recap; again: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const top = r.songs.filter((s) => s.plays).slice(0, TOP);
  const name = `Your top songs ${r.year}`;
  const picture = async () => {
    setBusy(true);
    try {
      const file = new File([await recapPicture(r)], `my-year-in-music-${r.year}.png`, { type: 'image/png' });
      if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
      else {
        const url = URL.createObjectURL(file), a = document.createElement('a');
        a.href = url;
        a.download = file.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        setDone('The picture is in your downloads.');
      }
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setDone('The picture could not be made.');
    } finally {
      setBusy(false);
    }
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
