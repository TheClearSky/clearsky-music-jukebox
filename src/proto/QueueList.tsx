import { fold, useBoth } from '@/ui/motion';
import { Fold } from '@/ui/Fold';
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useBack } from '@/lib/back';
import type { Spot } from '@/player/queue';
import { useDragRows } from './dragRows';
import { Cover, Grip, I } from './kit';
import { foundLine, queueFind } from './queueFind';
import { NextIcon, QueueAsk, type Ask } from './quick';

/**
 * The songs of a queue: this device's own and the remote one, in the same card with the same hands.
 *
 *   Previous songs   folded away; a tap brings one back
 *   Now playing      a card of its own (NowCard, `now`): it stays where it is
 *   Play next        songs that were put there: first to play
 *   the rest         in the order it plays
 *
 * Play next and the rest are one list to drag in, one song or several (Select, or Ctrl / Shift + click). A tap on the very
 * next song plays it; on any other one it asks: now, or next.
 */
export type QSong = {
  id: string;
  title: string;
  artist: string;
  coverId: string | null;
  /** Before the artist (whose song it is) / after it (how much of it is here) / at the row's end. */
  lead?: ReactNode;
  tail?: ReactNode;
  end?: ReactNode;
  /** The song of a queue that is over: it can only be played again. */
  only?: boolean;
  /** More for the row itself (fetched when the pointer rests on it). */
  props?: Record<string, unknown>;
};
export type QueueHands = {
  now(s: QSong): void;
  next(s: readonly QSong[]): void;
  remove(s: readonly QSong[]): void;
  move(ids: readonly string[], spot: Spot): void;
  clearNext?(): void;
  /** Why something cannot be done here (its key is dim, and the hand above says so when it is used). */
  no?(what: 'now' | 'next' | 'remove' | 'move', /** How many songs. */ n?: number): string | undefined;
};
const LEFT_CAP = 200;
const NEXT = 'head:next';
const REST = 'head:rest';
const MORE = 'head:more';
const HEADS = new Set([NEXT, REST, MORE]);

/** After a drop: which song the moved ones now go behind, and into which part. */
export function spotOf(order: readonly string[], id: string, mine: ReadonlySet<string>): Spot {
  const at = order.indexOf(id);
  const rest = order.indexOf(REST);
  return { after: order.slice(0, at).filter((k) => !HEADS.has(k) && !mine.has(k)).at(-1) ?? null, next: rest < 0 || at < rest };
}

/** The playing song: the same card for this device's queue and the remote one. A tap opens Now playing. */
export function NowCard({ title, artist, lead, tail, coverId, src, playing, end }: { title: string; artist: string; lead?: ReactNode; tail?: ReactNode; coverId: string | null; src?: string | null; playing: boolean; end?: ReactNode }) {
  return (
    <div className="ql-now">
      <button type="button" className="ql-now-go" aria-label={`Now playing: ${title}. Open it`} onClick={() => window.dispatchEvent(new CustomEvent('jukebox:now-playing', { detail: { open: true } }))}>
        <Cover coverId={coverId} src={src} size={52} label={title} />
        <span className="ql-now-w">
          <span className="ql-now-k">
            <span className={`px-eq${playing ? '' : ' is-still'}`} aria-hidden>
              <i />
              <i />
              <i />
            </span>
            {playing ? 'Now playing' : 'Paused'}
          </span>
          <span className="ql-now-t">{title}</span>
          <span className="ql-now-a">
            {lead}
            {artist}
            {tail}
          </span>
        </span>
      </button>
      {end}
    </div>
  );
}

/** What the next round plays first, under the end of the queue. */
export function NextRound({ songs, more }: { songs: readonly Pick<QSong, 'id' | 'title' | 'artist' | 'coverId'>[]; more: number }) {
  if (!songs.length) return null;
  return (
    <ol aria-label="The next round">
      {songs.map((s) => (
        <li key={`next-${s.id}`} className="px-q-row is-dim">
          <span className="flex min-w-0 flex-1 items-center gap-3">
            <Cover coverId={s.coverId} size={30} label={s.title} />
            <span className="min-w-0">
              <span className="block truncate text-sm text-paper">{s.title}</span>
              <span className="block truncate text-xs text-lilac">{s.artist}</span>
            </span>
          </span>
        </li>
      ))}
      {more > 0 && <li className="px-qend">+{more} more</li>}
    </ol>
  );
}

type Props = { prev: readonly QSong[]; next: readonly QSong[]; rest: readonly QSong[]; /** Waiting songs that are not listed. */ more?: number; restName: string; hands: QueueHands; find?: string; now?: ReactNode; /** The song on that card, for the search. */ nowWords?: { title: string; artist: string } | null; end?: ReactNode };
export function QueueList({ prev, next, rest, more = 0, restName, hands, find = '', now, nowWords, end }: Props) {
  const match = useMemo(() => queueFind(find), [find]);
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const [last, setLast] = useState<string | null>(null);
  const no = (w: 'now' | 'next' | 'remove' | 'move', n?: number) => hands.no?.(w, n);

  const waiting = [...next, ...rest];
  const all = [...prev, ...waiting];
  const mine = picked ? waiting.filter((s) => picked.has(s.id)) : [];
  const done = () => (setPicked(null), setLast(null));
  useBack(!!picked, done);
  useEffect(() => {
    if (!picked) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.is-dragging') && (e.preventDefault(), e.stopImmediatePropagation(), done());
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, [!!picked]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (picked && !waiting.length) done();
  });
  const pick = (id: string, range: boolean) => {
    const s = new Set(picked ?? []);
    const [a, b] = [waiting.findIndex((x) => x.id === last), waiting.findIndex((x) => x.id === id)];
    if (range && a >= 0 && b >= 0) for (let i = Math.min(a, b); i <= Math.max(a, b); i++) s.add(waiting[i].id);
    else if (!s.delete(id)) s.add(id);
    setLast(id);
    setPicked(s);
  };

  const groupOf = (id: string) => (picked?.has(id) ? mine.map((s) => s.id) : [id]);
  const drag = useDragRows({
    can: () => !no('move'),
    denied: () => hands.move([], { after: null, next: false }),
    group: groupOf,
    onMove(order, id) {
      const ids = groupOf(id);
      hands.move(ids, spotOf(order, id, new Set(ids)));
    },
  });
  const listRef = useBoth(drag.ref, fold);
  const shown = drag.hold({ next, rest: rest.slice(0, LEFT_CAP), over: Math.max(0, rest.length - LEFT_CAP) + more });

  const row = (s: QSong, i: number, part: 'prev' | 'next' | 'rest', loose = false) => {
    const first = i === 0 && part !== 'prev';
    const on = !!picked?.has(s.id);
    const select = !!picked && part !== 'prev';
    const tap = (e: React.MouseEvent<HTMLElement>) => {
      if (part !== 'prev' && (select || e.ctrlKey || e.metaKey || (e.shiftKey && last))) return pick(s.id, e.shiftKey);
      if (first || s.only || (no('now') && no('next'))) return hands.now(s);
      setAsk({ id: s.id, title: s.title, from: e.currentTarget, played: part === 'prev' });
    };
    return (
      <li ref={part === 'prev' || loose ? fold : undefined} key={s.id} {...s.props} data-drag={loose || part === 'prev' ? undefined : s.id} className={`px-q-row relative${on ? ' is-picked' : ''}${ask?.id === s.id ? ' is-asked' : ''}`} style={{ ['--i' as string]: Math.min(i, 12) }}>
        {!loose && part !== 'prev' && <Grip title={s.title} no={no('move')} />}
        <button type="button" onClick={tap} {...(select ? { role: 'checkbox', 'aria-checked': on } : {})} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-label={select ? `Select ${s.title}` : first ? `Play ${s.title} now` : `Play ${s.title} now or next`}>
          {select && (
            <span className="ql-tick" aria-hidden>
              {on ? '✓' : ''}
            </span>
          )}
          <Cover coverId={s.coverId} size={36} label={s.title} />
          <span className="min-w-0">
            <span className="block truncate text-sm text-paper">{s.title}</span>
            <span className="block truncate text-xs text-lilac">
              {s.lead}
              {s.artist}
              {s.tail}
            </span>
          </span>
        </button>
        {s.end}
        {!select && !s.only && (
          <>
            {first ? (
              <span className="px-ibtn px-q-act" aria-hidden />
            ) : (
              <button type="button" aria-label={`Play ${s.title} next`} title={no('next') ?? 'Play next'} onClick={() => hands.next([s])} className={`px-ibtn px-q-act${no('next') ? ' is-dim' : ''}`}>
                <NextIcon />
              </button>
            )}
            <button type="button" aria-label={`Remove ${s.title} from the queue`} title={no('remove') ?? 'Remove'} onClick={() => hands.remove([s])} className={`px-ibtn px-q-act${no('remove') ? ' is-dim' : ''}`}>
              <I.close size={16} />
            </button>
          </>
        )}
      </li>
    );
  };
  const asking = ask && all.find((s) => s.id === ask.id);
  const pop = ask && asking && <QueueAsk ask={ask} dim={{ now: !!no('now'), next: !!no('next') }} onClose={() => setAsk(null)} onNow={() => hands.now(asking)} onNext={() => hands.next([asking])} />;

  if (match) {
    const parts = [['prev', 'Previous songs', prev], ['next', 'Play next', next], ['rest', restName, rest]] as const;
    const hits = parts.map(([part, name, songs]) => ({ part, name, at: songs.flatMap((s, i) => (match(s.title, s.artist) ? [{ s, i }] : [])) }));
    const nowHit = !!now && !!nowWords && match(nowWords.title, nowWords.artist);
    const n = hits.reduce((a, h) => a + h.at.length, nowHit ? 1 : 0);
    return (
      <>
        <p className="px-qsec px-qmeta" role="status">
          {foundLine(n, all.length + (now ? 1 : 0))}
          {more > 0 ? ` · ${more} more are not shown here` : ''}
        </p>
        {nowHit && now}
        {hits.map((h) => h.at.length > 0 && (
          <Fragment key={h.part}>
            <p className="px-qsec">
              <span className="px-qsub">
                {h.name} · {h.at.length}
              </span>
            </p>
            <ol>{h.at.slice(0, LEFT_CAP).map(({ s, i }) => row(s, h.part === 'rest' ? next.length + i : i, h.part, true))}</ol>
            {h.at.length > LEFT_CAP && <p className="px-qend">+{h.at.length - LEFT_CAP} more</p>}
          </Fragment>
        ))}
        {pop}
      </>
    );
  }
  const n = shown.next.length;
  // One line for all the songs that wait: how many, and Select. While selecting, the same line holds what to do with them.
  const head = waiting.length > 0 && (picked ? (
    <div className="ql-bar is-on" role="toolbar" aria-label="Selected songs">
      <b aria-live="polite">{mine.length > 1 ? `${mine.length} selected, drag together` : mine.length ? '1 selected' : 'Tap songs to select'}</b>
      <span className="px-qlinks">
        <button type="button" className={`px-qlink${no('next', mine.length) ? ' is-dim' : ''}`} disabled={!mine.length} title={no('next', mine.length)} onClick={() => (hands.next(mine), no('next', mine.length) || done())}>
          Play next
        </button>
        <button type="button" className={`px-qlink${no('remove') ? ' is-dim' : ''}`} disabled={!mine.length} title={no('remove')} onClick={() => (hands.remove(mine), no('remove') || done())}>
          Remove
        </button>
        <button type="button" className="px-qlink" onClick={done}>
          Done
        </button>
      </span>
    </div>
  ) : (
    <div className="ql-bar">
      <b>Up next · {waiting.length + more}</b>
      {waiting.length > 1 && (
        <button type="button" className="px-qlink" onClick={() => setPicked(new Set())} title="Select several songs to move, queue or remove together (or Ctrl + click them)">
          Select
        </button>
      )}
    </div>
  ));
  return (
    <>
      {prev.length > 0 && (
        <>
          <p className="px-qsec">
            <button type="button" className="ql-fold px-qsub" aria-expanded={open} onClick={() => setOpen(!open)}>
              Previous songs · {prev.length} <I.chevronDown size={14} />
            </button>
          </p>
          <Fold open={open}>
            <ol aria-label="Previous songs">{open && prev.slice(-LEFT_CAP).map((s, i) => row(s, i, 'prev'))}</ol>
          </Fold>
        </>
      )}
      {now}
      {head}
      {waiting.length > 0 && (
        <ol ref={listRef} className="dr-list">
          <li key={NEXT} data-fixed="" data-key={NEXT} className="px-qsec">
            <span className="px-qsub">Play next{n ? ` · ${n}` : ''}</span>
            <span className="px-qlinks">
              {n > 0 && hands.clearNext ? (
                <button type="button" onClick={hands.clearNext} title={no('remove')} className={`px-qlink${no('remove') ? ' is-dim' : ''}`}>
                  Clear
                </button>
              ) : (
                n === 0 && <span className="dr-hint">{no('move') ? 'Songs queued with Play next' : 'Drag songs up here'}</span>
              )}
            </span>
          </li>
          {shown.next.map((s, i) => row(s, i, 'next'))}
          {shown.rest.length > 0 && (
            <li key={REST} data-fixed="" data-key={REST} className="px-qsec">
              <span className="px-qsub">
                {restName} · {shown.rest.length + shown.over}
              </span>
            </li>
          )}
          {shown.rest.map((s, i) => row(s, n + i, 'rest'))}
          {shown.over > 0 && (
            <li key={MORE} data-fixed="" data-key={MORE} className="px-qend">
              +{shown.over} more
            </li>
          )}
        </ol>
      )}
      {end}
      {pop}
    </>
  );
}
