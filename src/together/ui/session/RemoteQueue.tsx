import { useEffect, useMemo, useState } from 'react';
import { sessionCover } from '@/library/sessionCovers';
import { useLibrary } from '@/library/store';
import { usePlayerSel } from '@/player/player';
import { useNameOf } from '@/collections/tempPlayerLink';
import { queueNameText } from '@/player/queueName';
import { QueueList, type QSong } from '@/proto/QueueList';
import { Cover, formatDuration, toast } from '@/proto/kit';
import { adderOf } from '../../library/remotePlay';
import { soonProps } from './menu';
import { ByTag } from '../GuestTag';
import { arrivedWords, byParts } from '../../library/sessionRows';
import { move } from '@/player/line';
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
 * It is the remote mix itself (the same songs, player/line.ts has the rules), so what goes out here is out of the mix.
 *
 * Host: everything is allowed. Guest: each key needs its permission; a key that is not allowed is dim and offers to ask.
 */
export default function RemoteQueue({ find = '' }: { /** Only the songs that match; they cannot be dragged. */ find?: string }) {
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
  const ACT = { now: 'now', next: 'next', remove: 'remove', move: 'move' } as const;
  const rowsOf = useMemo(() => new Map((lib?.list().rows ?? []).flatMap((x) => x.src.map((s) => [s.sid, x] as const))), [lib?.list().rows]); // eslint-disable-line react-hooks/exhaustive-deps

  // What was just dropped or taken out, until the host's queue says so itself (a guest's request takes a moment, or is refused).
  const [mine, setMine] = useState<{ rows: QRow[]; rev: string } | null>(null);
  const rev = q ? `${q.epoch}|${q.rev}` : '';
  const real = q?.next ?? [];
  const rows = mine && mine.rev === rev ? mine.rows : real;
  useEffect(() => {
    if (!mine) return;
    const t = setTimeout(() => setMine(null), 3000);
    return () => clearTimeout(t);
  }, [mine]);
  const shape = (x: Pick<QRow, 'sid' | 'ti' | 'ar' | 'ms' | 'ow' | 'by'>): QSong => {
    const here = lib?.arrived(x.sid) ?? null;
    return {
      id: x.sid,
      title: x.ti,
      artist: x.ar,
      coverId: coverOf(rowsOf.get(x.sid)?.key, sessionCover(x.sid)),
      lead: <ByTag parts={words(x.ow, x.by)} />,
      tail: here === 1 ? ' · here' : arrivedWords(here === 0 ? null : here),
      props: soonProps(x.sid),
      end: (
        <>
          <span className="mx-time">{formatDuration(x.ms)}</span>
          {here !== null && here < 1 && (
            <span className="ss-data" role="progressbar" aria-label={`${x.ti}: here on this device`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(here * 100)}>
              <i style={{ transform: `scaleX(${here})` }} />
            </span>
          )}
        </>
      ),
    };
  };
  const played = (q?.ord ?? []).slice(0, Math.max(0, q?.i ?? 0)).flatMap((sid) => {
    const x = rowsOf.get(sid);
    const s = x?.src.find((y) => y.sid === sid);
    return x && s ? [shape({ sid, ti: x.title, ar: x.artist, ms: x.ms, ow: s.owner, by: s.by })] : [];
  });
  const keys = useMemo(() => (q?.ord ?? []).flatMap((sid) => rowsOf.get(sid)?.key ?? []), [q?.ord, rowsOf]);
  const name = useNameOf(keys);
  const called = name.kind === 'list' || name.of.length ? ` · ${queueNameText(name)}` : '';
  const said = (list: readonly QSong[]) => (list.length === 1 ? `“${list[0].title}”` : `${list.length} songs`);

  // Now: the session's song.
  // Until the player has loaded it, what the mix says about it: a block that came later pushed the list down under the
  // hand (a press meant for a row landed on a heading).
  const nowSid = lib?.nowNext().now ?? null;
  const nowRow = nowSid ? rowsOf.get(nowSid) : undefined;
  const nowSrc = nowRow?.src.find((y) => y.sid === nowSid);
  const soonNow = nowSid || real.length ? { title: nowRow?.title ?? '…', artist: nowRow?.artist ?? '', coverId: coverOf(nowRow?.key, nowSid ? sessionCover(nowSid) : null), cover: null, by: nowSrc ? words(nowSrc.owner, nowSrc.by) : [], here: nowSid ? (lib?.arrived(nowSid) ?? null) : null } : null;
  const now = session ? { title: session.title, artist: session.artist, coverId: coverOf(session.trackKey, sessionCover(session.sid)), cover: null, by: words(session.owner, adderOf(session)), here: lib?.arrived(session.sid) ?? null } : soonNow;
  const waits = real.length + (q?.more ?? 0);
  const people = lib?.people().length ?? 2;
  if (!now && !waits && !played.length) return <p className="px-4 py-3 text-sm text-lilac">Nothing is in the remote mix yet. Add songs to it, or import your local queue on its page.</p>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-2">
      <div className="px-qhead">
        <p className="px-qfrom">
          Everyone hears <b>the remote mix</b>{called}
        </p>
        <p className="px-qmeta">
          {waits === 1 ? '1 song' : `${waits} songs`} after this one{modes?.shuffle ? ' · Shuffled' : ''}{modes && modes.repeat !== 'off' ? (modes.repeat === 'one' ? ' · Repeat one' : ' · Repeat all') : ''} · {people} devices
          {waits > 0 && (
            <>
              {' · '}
              <button type="button" className={`px-qlink${may('clear') ? '' : ' is-dim'}`} onClick={() => run('clear', 'clear the remote queue', () => void lib?.editQueue('clear'))}>
                Clear all
              </button>
            </>
          )}
        </p>
      </div>
      <QueueList
        prev={played}
        next={rows.filter((x) => x.h).map(shape)}
        rest={rows.filter((x) => !x.h).map(shape)}
        more={q?.more ?? 0}
        restName="After that"
        find={find}
        now={
          now && (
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
          )
        }
        hands={{
          no: (what) => (may(ACT[what]) ? undefined : `${host} hasn’t allowed this: tap to ask`),
          now: (s) => run('now', `play “${s.title}” now`, () => void lib?.editQueue('now', [s.id])),
          next: (list) =>
            run('next', `play ${said(list)} next`, () => {
              if (list.length === 1) lib?.editQueue('next', [list[0].id]);
              else lib?.enqueue(list.map((s) => s.id), 'next');
            }),
          remove: (list) =>
            run('remove', `remove ${said(list)}`, () => {
              const out = new Set(list.map((s) => s.id));
              if (lib?.editQueue('out', [...out])) (setMine({ rows: rows.filter((x) => !out.has(x.sid)), rev }), toast(`${said(list)} ${list.length === 1 ? 'is' : 'are'} out of the remote mix`));
            }),
          move: (ids, spot) =>
            run('move', 'move songs in the queue', () => {
              if (!ids.length || !lib?.editQueue('move', ids, spot) || isHost) return;
              const m = move({ items: rows.map((x, at) => ({ id: x.sid, at, x, ...(x.h ? { next: true as const } : {}) })), index: -1 }, ids, spot, false);
              if (m) setMine({ rows: m.items.map(({ x, next }) => ({ ...x, h: next })), rev });
            }),
        }}
        end={inSession && <p className="px-qend">{modes?.repeat === 'one' ? 'This song repeats' : modes?.repeat === 'all' ? `Then the whole queue again${modes.shuffle ? ', shuffled' : ''}` : 'Then the music stops'}</p>}
      />
    </div>
  );
}
