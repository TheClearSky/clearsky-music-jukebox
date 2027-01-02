import { useEffect, useMemo, useState } from 'react';
import { sessionCover } from '@/library/sessionCovers';
import { useLibrary } from '@/library/store';
import { usePlayerSel } from '@/player/player';
import { useNameOf } from '@/collections/tempPlayerLink';
import { queueNameText } from '@/player/queueName';
import { saveSongs } from '@/collections/saveSongs';
import { mixName } from '../../mixName';
import { NextRound, NowCard, QueueList, type QSong } from '@/proto/QueueList';
import { formatDuration, toast } from '@/proto/kit';
import { QueueRows } from '@/proto/slots/views';
import { adderOf } from '../../library/remotePlay';
import { soonProps } from './menu';
import { ByTag } from '../GuestTag';
import { byParts, hereWords } from '../../library/sessionRows';
import { move } from '@/player/line';
import type { QRow } from '../../library/timeline';
import { allows, leastPower, POWER_INFO, type GuestAction } from '../../powers';
import { guestNotices, useRemote } from '../../remote';
import { useTogether } from '../../session';
import { useSessionLib } from '../../sessionLib';
import { RemoteCatchy } from './RemoteCatchy';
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
  const playing = usePlayerSel((s) => s.playing);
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
  const nextOf = (n: number): GuestAction => (n > 1 ? 'many' : 'next');
  const rowsOf = useMemo(() => new Map((lib?.list().rows ?? []).flatMap((x) => x.src.map((s) => [s.sid, x] as const))), [lib?.list().rows]); // eslint-disable-line react-hooks/exhaustive-deps

  // What was just dropped or taken out, until the host's queue says so itself (a guest's request takes a moment, or is refused).
  const [mine, setMine] = useState<{ rows: QRow[]; rev: string } | null>(null);
  const rev = q ? `${q.epoch}|${q.rev}` : '';
  // Every song that waits: the message carries the rows of the first ones, the mix itself has the others.
  const real = useMemo(() => {
    const told = q?.next ?? [];
    if (!q?.more) return told;
    const have = new Set(told.map((x) => x.sid));
    const others = q.ord.slice(q.i + 1).flatMap((sid, at): QRow[] => {
      const x = rowsOf.get(sid);
      const src = x?.src.find((y) => y.sid === sid);
      return x && src && !have.has(sid) ? [{ ...(at < (q.nx ?? 0) ? { h: true as const } : {}), sid, ti: x.title, ar: x.artist, ms: x.ms, ow: src.owner, ...(src.by ? { by: src.by } : {}) }] : [];
    });
    return [...told, ...others];
  }, [q, rowsOf]);
  const more = Math.max(0, (q?.next.length ?? 0) + (q?.more ?? 0) - real.length);
  useEffect(() => void lib?.loadAll().catch(() => {}), [lib]);
  const rows = mine && mine.rev === rev ? mine.rows : real;
  useEffect(() => {
    if (!mine) return;
    const t = setTimeout(() => setMine(null), 3000);
    return () => clearTimeout(t);
  }, [mine]);
  const shape = (x: Pick<QRow, 'sid' | 'ti' | 'ar' | 'ms' | 'ow' | 'by'>): QSong => {
    const got = lib?.arriving(x.sid) ?? null, here = got?.share ?? null;
    return {
      id: x.sid,
      title: x.ti,
      artist: x.ar,
      coverId: coverOf(rowsOf.get(x.sid)?.key, sessionCover(x.sid)),
      lead: <ByTag parts={words(x.ow, x.by)} />,
      tail: here === 0 ? '' : hereWords(got),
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
  const called = keys.length ? ` · ${queueNameText(name)}` : '';
  const said = (list: readonly QSong[]) => (list.length === 1 ? `“${list[0].title}”` : `${list.length} songs`);

  const save = () => {
    const songs = (q?.ord ?? []).flatMap((sid) => {
      const x = rowsOf.get(sid);
      return x ? [{ k: x.key, t: x.title, a: x.artist, ms: x.ms }] : [];
    });
    void saveSongs(queueNameText(name) === 'Custom mix' ? mixName(lib?.people().filter((p) => !p.me).map((p) => p.name) ?? []) : queueNameText(name), songs);
  };
  /** Taken out: said, and brought back with Undo when this device has the songs itself (another's song is no longer on offer). */
  const gone = (list: readonly QSong[], /** Songs that have played and went too (they do not come back). */ old = 0) => {
    const words = `${old ? `${list.length + old} songs` : said(list)} ${list.length + old === 1 ? 'is' : 'are'} out of the remote mix`;
    const own = list.flatMap((x) => tracks.find((t) => t.trackKey === rowsOf.get(x.id)?.key && !t.unplayable) ?? []);
    if (!lib || own.length < list.length || !lib.may('P10') || !may('move')) return toast(words);
    const out = new Set(list.map((x) => x.id));
    const was = rows.map((x) => ({ sid: x.sid, h: !!x.h, key: rowsOf.get(x.sid)?.key }));
    // (a song that has played has no place among the ones that wait)
    if (was.filter((x) => out.has(x.sid)).length < out.size) return toast(words);
    toast(words, {
      label: 'Undo',
      run: () => void lib.shareTracks(own).then(async ({ took }) => {
        if (took.length < own.length) toast(took.length ? `${own.length - took.length} of ${own.length} songs could not be put back` : own.length === 1 ? `“${own[0].title}” could not be put back` : 'The songs could not be put back');
        if (!took.length) return;
        // (they come in at the end; once the queue has them they go back to their place)
        for (let n = 0; n < 40 && !took.every((sid) => lib.queue()?.ord.includes(sid)); n++) await new Promise((r) => setTimeout(r, 100));
        const back = new Map(lib.list().rows.flatMap((x) => x.src.filter((s) => took.includes(s.sid)).map((s) => [x.key, s.sid] as const)));
        const now = lib.queue();
        const waits = new Set(now?.ord.slice(now.i + 1));
        // Neighbours go together, each group behind the nearest song before it that still waits.
        for (let i = 0, after: string | null = null; i < was.length; ) {
          if (!out.has(was[i].sid)) {
            if (waits.has(was[i].sid)) after = was[i].sid;
            i++;
            continue;
          }
          const ids: string[] = [];
          const next = was[i].h;
          for (; i < was.length && out.has(was[i].sid) && was[i].h === next; i++) {
            const sid = back.get(was[i].key ?? '');
            if (sid) ids.push(sid);
          }
          if (ids.length && lib.editQueue('move', ids, { after, next })) after = ids.at(-1)!;
        }
      }),
    });
  };

  // Now: the session's song.
  // Until the player has loaded it, what the mix says about it: a block that came later pushed the list down under the
  // hand (a press meant for a row landed on a heading).
  const nowSid = lib?.nowNext().now ?? null;
  const nowRow = nowSid ? rowsOf.get(nowSid) : undefined;
  const nowSrc = nowRow?.src.find((y) => y.sid === nowSid);
  const soonNow = nowSid || real.length ? { title: nowRow?.title ?? (nowSid ? '…' : 'Nothing is playing yet'), artist: (nowRow && [nowRow.artist, ...(nowRow.ft ?? [])].join(', ')) ?? (nowSid ? '' : 'Tap a song below to start'), coverId: coverOf(nowRow?.key, nowSid ? sessionCover(nowSid) : null), cover: null, by: nowSrc ? words(nowSrc.owner, nowSrc.by) : [], here: nowSid ? (lib?.arriving(nowSid) ?? null) : null } : null;
  const now = session ? { title: session.title, artist: [session.artist, ...(session.featuring ?? [])].join(', '), coverId: coverOf(session.trackKey, sessionCover(session.sid)), cover: null, by: words(session.owner, adderOf(session)), here: lib?.arriving(session.sid) ?? null } : soonNow;
  const waits = real.length + more;
  const people = lib?.people().length ?? 2;
  if (!now && !waits && !played.length && lib && !isHost && (lib.list().rev < 0 || lib.list().total > 0)) return <p className="px-4 py-3 text-sm text-lilac">Loading the remote mix…</p>;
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
              <button type="button" className={`px-qlink${may('clear') ? '' : ' is-dim'}`} onClick={() => run('clear', 'clear the remote queue', () => {
                const list = rows.map(shape);
                if (lib?.editQueue('clear')) gone(list, played.length);
              })}>
                Clear all
              </button>
            </>
          )}
          {keys.length > 1 && (
            <>
              {' · '}
              <button type="button" className="px-qlink" title="As a playlist on this device" onClick={save}>
                Save
              </button>
            </>
          )}
        </p>
        {lib && lib.modes()?.catchy !== undefined && <RemoteCatchy lib={lib} may={may('catchy')} run={(go) => run('catchy', 'change Catchy mode for everyone', go)} />}
        <QueueRows />
      </div>
      <QueueList
        prev={played}
        next={rows.filter((x) => x.h).map(shape)}
        rest={rows.filter((x) => !x.h).map(shape)}
        more={more}
        restName="After that"
        find={find}
        nowWords={now && (session || nowRow) ? { title: now.title, artist: now.artist } : null}
        now={
          now && (
            <NowCard title={now.title} artist={now.artist} lead={<ByTag parts={now.by} />} tail={hereWords(now.here)} coverId={now.coverId} src={now.cover} playing={!!session && playing} />
          )
        }
        hands={{
          no: (what, n = 1) => (may(what === 'next' ? nextOf(n) : ACT[what]) ? undefined : `${host} hasn’t allowed this: tap to ask`),
          now: (s) => run('now', `play “${s.title}” now`, () => void lib?.editQueue('now', [s.id])),
          next: (list) =>
            run(nextOf(list.length), `play ${said(list)} next`, () => {
              if (list.length === 1) lib?.editQueue('next', [list[0].id]);
              else lib?.enqueue(list.map((s) => s.id), 'next');
            }),
          remove: (list) =>
            run('remove', `remove ${said(list)}`, () => {
              const out = new Set(list.map((s) => s.id));
              if (lib?.editQueue('out', [...out])) (setMine({ rows: rows.filter((x) => !out.has(x.sid)), rev }), gone(list));
            }),
          clearNext: () => {
            const list = rows.filter((x) => x.h).map(shape);
            run('remove', `remove ${said(list)}`, () => void (lib?.editQueue('out', list.map((x) => x.id)) && gone(list)));
          },
          move: (ids, spot) =>
            run('move', 'move songs in the queue', () => {
              if (!ids.length || !lib?.editQueue('move', ids, spot) || isHost) return;
              const m = move({ items: rows.map((x, at) => ({ id: x.sid, at, x, ...(x.h ? { next: true as const } : {}) })), index: -1 }, ids, spot, false);
              if (m) setMine({ rows: m.items.map(({ x, next }) => ({ ...x, h: next })), rev });
            }),
        }}
        end={inSession && <><p className="px-qend">{modes?.repeat === 'one' ? 'This song repeats' : modes?.repeat === 'all' ? `Then the whole queue again${modes.shuffle ? ', shuffled' : ''}` : 'Then the music stops'}</p>{modes?.repeat === 'all' && <NextRound songs={(q?.rd ?? []).flatMap((sid) => { const x = rowsOf.get(sid); return x ? [{ id: sid, title: x.title, artist: x.artist, coverId: coverOf(x.key, sessionCover(sid)) }] : []; })} more={Math.max(0, (q?.ord.length ?? 0) - 20)} />}</>}
      />
    </div>
  );
}
