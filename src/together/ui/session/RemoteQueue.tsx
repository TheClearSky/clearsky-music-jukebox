import { useMemo, type ReactNode } from 'react';
import { memberCover, sessionCover } from '@/library/sessionCovers';
import { useLibrary } from '@/library/store';
import { trackId } from '@/library/search';
import { useOwnQueue, usePlayerSel, useTrack } from '@/player/player';
import { queueRows } from '@/player/queue';
import { useDecks } from '@/proto/deck';
import { Cover, formatDuration, I, QueuePanel } from '@/proto/kit';
import { adderOf } from '../../library/remotePlay';
import { ByTag } from '../GuestTag';
import { arrivedWords, byParts, type ByPart } from '../../library/sessionRows';
import type { QRow } from '../../library/timeline';
import { allows, leastPower, POWER_INFO, type EditOp, type GuestAction } from '../../powers';
import type { RemoteRow } from '../../protocol';
import { guestNotices, remoteApi, useRemote } from '../../remote';
import { firstMissing, loadedRun } from '../../remoteQueue';
import { useTogether } from '../../session';
import { useSessionLib } from '../../sessionLib';
import './mix.css';

/**
 * The Queue card's Remote side (2026-12-20: "both should have same ui, remote queue should have extra details and same
 * controls as normal queue based on permissions"): what everyone in the session hears, and what comes after it, in the
 * order it plays. The same rows as the own queue (px-q-row), plus whose song it is, who added it and how much of it is
 * here.
 *
 *   now playing                the session's song, or the host's own one (streamed)
 *   Next                       remote mix songs that wait after it
 *   <Host>'s playlist          the host's own list, when that is what plays or what goes on afterwards
 *   When it is over            remote mix songs behind the whole list
 *
 * Host: everything is allowed. Guest: each key needs its permission; a key that is not allowed is dim and offers to ask.
 */
type RowP = { title: string; artist: string; ms: number; coverId: string | null; by: ByPart[]; here: number | null; onPlay?: () => void; keys?: ReactNode; i: number };
function Row({ title, artist, ms, coverId, by, here, onPlay, keys, i }: RowP) {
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
    <li className="px-q-row relative" style={{ ['--i' as string]: Math.min(i, 12) }}>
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

export default function RemoteQueue({ onArtist }: { onArtist?: (name: string) => void }) {
  const lib = useSessionLib();
  const r = useRemote();
  const deck = useDecks().remote;
  const session = usePlayerSel((s) => s.session);
  const inSession = usePlayerSel((s) => s.sessionMode);
  const ownTrack = useTrack();
  const ownList = useOwnQueue();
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
  // (the host's own list: not when it only sits there from an earlier visit)
  const back = inSession ? !!lib?.comesBack() : !s.now?.quiet;
  const modes = inSession ? (lib?.modes() ?? null) : (s.now?.modes ?? null);

  /** Do it, or offer to ask for the permission it needs. */
  const may = (a: GuestAction) => isHost || allows(r.rules?.powers ?? new Set(), a);
  const run = (a: GuestAction, what: string, go: () => void, edit?: { op: EditOp; keys: readonly string[] }) => {
    if (may(a)) return go();
    const power = leastPower(a);
    guestNotices.push(`${host} hasn’t allowed “${POWER_INFO[power].name}”`, { power, what, ...(edit ? { edit } : {}) });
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
  const hostRow = (x: RemoteRow, i: number) => {
    const first = i === (inSession && rows[0]?.part === 'now' ? 1 : 0);
    const edit = (op: 'now' | 'next' | 'remove', what: string) => run(op, what, () => void remoteApi().edit(op, [x.key], { words: `“${x.title}”` }), { op, keys: [x.key] });
    const now = x.part === 'now';
    return (
      <Row
        key={x.key}
        i={i}
        title={x.title}
        artist={x.artist}
        ms={x.dur * 1000}
        coverId={coverOf(x.key, lib && hostId ? memberCover(hostId, x.key) : null)}
        by={x.by ? [x.by === r.me ? { text: 'added by you', who: 'you' } : { text: `added by ${x.by}`, who: 'guest' }] : []}
        here={null}
        onPlay={now ? undefined : () => edit('now', `play “${x.title}” now`)}
        keys={
          !now && (
            <>
              {first ? <span className="px-ibtn px-q-act" aria-hidden /> : key('next', `Play ${x.title} next`, <I.up size={16} />, () => edit('next', `play “${x.title}” next`))}
              {key('remove', `Remove ${x.title} from the queue`, <I.close size={16} />, () => edit('remove', `remove “${x.title}”`))}
            </>
          )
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

  // Now: the session's song, or the host's own one.
  const now = session
    ? { title: session.title, artist: session.artist, coverId: coverOf(session.trackKey, sessionCover(session.sid)), cover: null, by: words(session.owner, adderOf(session)), here: lib?.arrived(session.sid) ?? null }
    : deck
      ? { title: deck.title, artist: deck.artist, coverId: deck.coverId, cover: deck.cover, by: [{ text: `By ${host}`, who: 'host' as const }], here: null }
      : isHost && !inSession && ownTrack && !s.now?.quiet
        ? { title: ownTrack.title, artist: ownTrack.artist, coverId: ownTrack.coverId, cover: null, by: [{ text: 'By you', who: 'you' as const }], here: null }
        : null;
  const rows = isHost ? [] : loadedRun(r.cache).filter((x) => inSession || x.part !== 'now');
  const missing = isHost ? -1 : firstMissing(r.cache, loadedRun(r.cache).length);
  // (the host's song that was on when a session song cut in: it goes on from where it was)
  const held = isHost && inSession && back ? tracks.find((t) => trackId(t) === ownList.current) : undefined;
  const ownN = isHost ? queueRows(ownList).length + (held ? 1 : 0) : Math.max(0, r.cache.total - (inSession ? 0 : 1));
  const next = [...(q?.next ?? []), ...(q?.song ?? [])];
  const end = q?.end ?? [];
  const waits = next.length + end.length + (back ? ownN : 0) + (q?.more ?? 0);
  const people = lib?.people().length ?? 2;
  const list = isHost ? 'your playlist' : `${host}’s playlist`;
  if (!now && !waits) return <p className="px-4 py-3 text-sm text-lilac">Nothing plays for everyone yet. Play a song, or add some to the remote queue.</p>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-2">
      <div className="px-qhead">
        <p className="px-qfrom">
          Everyone hears <b>{inSession ? 'the remote mix' : list}</b>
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
      {back && ownN > 0 && (
        <>
          {(inSession || !isHost) && sec(inSession ? `Then ${list} goes on` : `${next.length ? 'Then' : 'Next'} from ${list}`, ownN)}
          {held && (
            <ol>
              <Row i={0} title={held.title} artist={held.artist} ms={held.durationMs} coverId={held.coverId} by={[]} here={null} />
            </ol>
          )}
          {isHost ? <QueuePanel onArtist={onArtist} compact bare /> : <ol>{rows.map(hostRow)}</ol>}
          {missing >= 0 && (
            <p className="px-qend">
              <button type="button" className="px-qlink" onClick={() => remoteApi().page(missing)}>
                Show more
              </button>
            </p>
          )}
        </>
      )}
      {end.length > 0 && (
        <>
          {sec(`When ${list} is over`, end.length)}
          <ol>{end.map((x, i) => mixRow(x, i, false))}</ol>
        </>
      )}
      {(q?.more ?? 0) > 0 && <p className="px-qend">+{q!.more} more</p>}
      {inSession && !back && <p className="px-qend">{modes?.repeat === 'one' ? 'This song repeats' : modes?.repeat === 'all' ? 'Then the whole list again' : 'Then the music stops'}</p>}
    </div>
  );
}
