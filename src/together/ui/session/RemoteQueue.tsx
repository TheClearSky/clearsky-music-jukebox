import { useMemo, type ReactNode } from 'react';
import { sessionCover } from '@/library/sessionCovers';
import { useLibrary } from '@/library/store';
import { usePlayerSel } from '@/player/player';
import { Cover, formatDuration, I } from '@/proto/kit';
import { adderOf } from '../../library/remotePlay';
import { soonProps } from './menu';
import { ByTag } from '../GuestTag';
import { arrivedWords, byParts, type ByPart } from '../../library/sessionRows';
import type { QRow } from '../../library/timeline';
import { allows, leastPower, POWER_INFO, type GuestAction } from '../../powers';
import { guestNotices, useRemote } from '../../remote';
import { useTogether } from '../../session';
import { useSessionLib } from '../../sessionLib';
import './mix.css';

/**
 * The Queue card's Remote side (2026-12-20: "both should have same ui, remote queue should have extra details and same
 * controls as normal queue based on permissions"): what everyone in the session hears, and what comes after it, in the
 * order it plays. The same rows as the own queue (px-q-row), plus whose song it is, who added it and how much of it is
 * here.
 *
 *   now playing                the session's song
 *   Next                       remote mix songs that wait after it
 *   When it is over            remote mix songs behind the whole list
 *
 * Host: everything is allowed. Guest: each key needs its permission; a key that is not allowed is dim and offers to ask.
 */
type RowP = { title: string; artist: string; ms: number; coverId: string | null; by: ByPart[]; here: number | null; onPlay?: () => void; keys?: ReactNode; i: number; /** A song that waits: its start is fetched when somebody is about to tap it. */ sid?: string };
function Row({ title, artist, ms, coverId, by, here, onPlay, keys, i, sid }: RowP) {
  const main = (
    <>
      <Cover coverId={coverId} size={36} label={title} />
      <span className="min-w-0">
        <span className="block truncate text-sm text-paper">{title}</span>
        <span className="block truncate text-xs text-lilac">
          <ByTag parts={by} />
          {artist}
          {here === 1 ? ' · here' : arrivedWords(here === 0 ? null : here)}
        </span>
      </span>
    </>
  );
  return (
    <li {...(sid ? soonProps(sid) : {})} className="px-q-row relative" style={{ ['--i' as string]: Math.min(i, 12) }}>
      {onPlay ? (
        <button type="button" onClick={onPlay} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-label={`Play ${title} now`}>
          {main}
        </button>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-3">{main}</span>
      )}
      <span className="mx-time">{formatDuration(ms)}</span>
      {keys}
      {here !== null && here < 1 && (
        <span className="ss-data" role="progressbar" aria-label={`${title}: here on this device`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(here * 100)}>
          <i style={{ transform: `scaleX(${here})` }} />
        </span>
      )}
    </li>
  );
}

export default function RemoteQueue() {
  const lib = useSessionLib();
  const r = useRemote();
  const session = usePlayerSel((s) => s.session);
  const inSession = usePlayerSel((s) => s.sessionMode);
  const { tracks } = useLibrary();
  const covers = useMemo(() => new Map(tracks.map((t) => [t.trackKey, t.coverId])), [tracks]);
  const isHost = lib ? lib.isHost : !r.active;
  const host = lib?.people().find((p) => p.host)?.name || r.host || 'The host';
  const q = lib?.queue() ?? null;
  const me = lib?.me() ?? '';
  const hostId = lib?.people().find((p) => p.host)?.id ?? '';
  const words = (owner: string, by?: string) => (lib ? byParts(owner, by ?? owner, { me, nameOf: lib.nameOf, host: hostId }) : []);
  const keyOf = (sid: string) => lib?.list().rows.find((x) => x.src.some((s) => s.sid === sid))?.key;
  const coverOf = (key: string | undefined, other: string | null = null) => (key && covers.get(key)) || other;
  const s = useTogether();
  const modes = inSession ? (lib?.modes() ?? null) : (s.now?.modes ?? null);

  /** Do it, or offer to ask for the permission it needs. */
  const may = (a: GuestAction) => isHost || allows(r.rules?.powers ?? new Set(), a);
  const run = (a: GuestAction, what: string, go: () => void) => {
    if (may(a)) return go();
    const power = leastPower(a);
    guestNotices.push(`${host} hasn’t allowed “${POWER_INFO[power].name}”`, { power, what });
  };
  const key = (a: GuestAction, label: string, icon: ReactNode, onClick: () => void) => (
    <button type="button" aria-label={may(a) ? label : `${label}: not allowed yet, ask ${host}`} title={may(a) ? undefined : `${host} hasn’t allowed this: tap to ask`} onClick={onClick} className={`px-ibtn px-q-act${may(a) ? '' : ' is-dim'}`}>
      {icon}
    </button>
  );

  const mixRow = (x: QRow, i: number, first: boolean) => {
    const edit = (a: GuestAction, op: 'now' | 'next' | 'out', what: string) => run(a, what, () => void lib?.editQueue(op, x.sid));
    return (
      <Row
        key={x.sid}
        sid={x.sid}
        i={i}
        title={x.ti}
        artist={x.ar}
        ms={x.ms}
        coverId={coverOf(keyOf(x.sid), sessionCover(x.sid))}
        by={words(x.ow, x.by)}
        here={lib?.arrived(x.sid) ?? null}
        onPlay={() => edit('now', 'now', `play “${x.ti}” now`)}
        keys={
          <>
            {first ? <span className="px-ibtn px-q-act" aria-hidden /> : key('next', `Play ${x.ti} next`, <I.up size={16} />, () => edit('next', 'next', `play “${x.ti}” next`))}
            {key('remove', `Remove ${x.ti} from the remote queue`, <I.close size={16} />, () => edit('remove', 'out', `remove “${x.ti}”`))}
          </>
        }
      />
    );
  };
  const sec = (title: string, n: number, extra?: ReactNode) => (
    <p className="px-qsec">
      <span className="px-qsub">
        {title}
        {n > 0 ? ` · ${n}` : ''}
      </span>
      {extra}
    </p>
  );

  // Now: the session's song.
  const now = session ? { title: session.title, artist: session.artist, coverId: coverOf(session.trackKey, sessionCover(session.sid)), cover: null, by: words(session.owner, adderOf(session)), here: lib?.arrived(session.sid) ?? null } : null;
  const next = [...(q?.next ?? []), ...(q?.song ?? [])];
  const end = q?.end ?? [];
  const waits = next.length + end.length + (q?.more ?? 0);
  const people = lib?.people().length ?? 2;
  const list = isHost ? 'your playlist' : `${host}’s playlist`;
  if (!now && !waits) return <p className="px-4 py-3 text-sm text-lilac">Nothing plays for everyone yet. Play a song, or add some to the remote queue.</p>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-2">
      <div className="px-qhead">
        <p className="px-qfrom">
          Everyone hears <b>the remote mix</b>
        </p>
        <p className="px-qmeta">
          {waits === 1 ? '1 song' : `${waits} songs`} after this one{modes?.shuffle ? ' · Shuffled' : ''}{modes && modes.repeat !== 'off' ? (modes.repeat === 'one' ? ' · Repeat one' : ' · Repeat all') : ''} · {people} devices
        </p>
      </div>
      {now && (
        <div className="px-q-now mx-qnow">
          <Cover coverId={now.coverId} src={now.cover} size={56} label={now.title} className="ring-1 ring-gold-500/50" />
          <div className="min-w-0 flex-1">
            <p className="px-cap px-now">Now playing</p>
            <p className="truncate text-[15px] text-paper">{now.title}</p>
            <p className="truncate text-xs text-lilac">
              <ByTag parts={now.by} />
              {now.artist}
              {now.here === 1 ? ' · here' : arrivedWords(now.here)}
            </p>
          </div>
        </div>
      )}
      {next.length > 0 && (
        <>
          {sec(
            'Next from the remote mix',
            next.length,
            <button type="button" className={`px-qlink${may('clear') ? '' : ' is-dim'}`} onClick={() => run('clear', 'clear the remote queue', () => void lib?.editQueue('clear'))}>
              Clear
            </button>,
          )}
          <ol>{next.map((x, i) => mixRow(x, i, i === 0))}</ol>
        </>
      )}
      {end.length > 0 && (
        <>
          {sec(`When ${list} is over`, end.length)}
          <ol>{end.map((x, i) => mixRow(x, i, false))}</ol>
        </>
      )}
      {(q?.more ?? 0) > 0 && <p className="px-qend">+{q!.more} more</p>}
      {inSession && <p className="px-qend">{modes?.repeat === 'one' ? 'This song repeats' : modes?.repeat === 'all' ? 'Then the whole list again' : 'Then the music stops'}</p>}
    </div>
  );
}
