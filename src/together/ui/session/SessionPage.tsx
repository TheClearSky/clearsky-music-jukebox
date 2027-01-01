import { PAGE, useBack } from '@/lib/back';
import { place } from '@/lib/place';
import { whereNow } from './shell';
import { ByTag } from '../GuestTag';
import { useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { memberCover, sessionCover } from '@/library/sessionCovers';
import { groupArtists } from '@/library/ui/groups';
import { localKey } from '@/library/localKey';
import { useLibrary } from '@/library/store';
import { VirtualList } from '@/library/ui/VirtualList';
import { useTrack } from '@/player/player';
import { viewTrack } from '@/player/sessionTrack';
import { ArtistBar } from '@/proto/filters/ArtistBar';
import { PlayAll, SongRow, toast, type Track } from '@/proto/kit';
import type { FoundMsg, WholeRow, WholeState } from '../../library/protocol';
import { sessionTrackOf } from '../../library/remotePlay';
import { arrivedWords, matchRows, PLAY_MAX, viewOf, type RowView } from '../../library/sessionRows';
import type { SessionLibrary } from '../../library/attach';
import { useLight } from '../../light/store';
import { SEE_MAX } from '../../library/timeline';
import { sessionLib, useNoOwnSongs, useSessionLib, useSessionQuery } from '../../sessionLib';
import { enqueueSession, openShare, playSessionNow, soonProps } from './menu';
import { mb, useMixSeed } from './seed';
import { openImport, useImportDim, useOwnSongs } from './ImportQueue';
import { QuickKeys } from '@/proto/quick';
import { allows, leastPower } from '../../powers';
import { guestNotices, useRemote } from '../../remote';
import { useRefusal } from '../../may';
import { askToAdd, wholeTrack } from './whole';
import './session.css';

/**
 * The remote mix (M13 WP-H; 2026-12-20: "why doesnt the remote temp playlist look exactly like a normal temp playlist ...
 * with extra progress bars for data exchange"): the one temporary playlist everyone in the session shares, host included
 * ("It will just show most songs are by you"). The shell (ProtoA3) draws the same title card and search field as for any
 * playlist; this is the list under them: Play, Shuffle, the artist bar, the same rows and menu. A row adds who owns the
 * song and who added it, and a thin line with how much of it is on this device.
 * "Maya's library" in the bar looks through that member's whole library instead (Q10 B), which Maya allows first.
 */
export default function SessionPage({ onArtist }: { onArtist?: (name: string) => void }) {
  const lib = useSessionLib();
  const q = useDeferredValue(useSessionQuery());
  // null = the mix, else a member id (in sessionLib, so the title card's title and search say whose library it is)
  const where = useSyncExternalStore(sessionLib.subscribe, whereNow);
  const setWhere = sessionLib.setWhere;
  useBack(!!where, () => setWhere(null), PAGE); // (a member's library: back to the mix)
  useEffect(() => void (sessionLib.where() === undefined && sessionLib.setWhere(whereNow())), []); // (a reload: the same library)
  // (a reload comes back to the same library and search words)
  const typed = useRef(place.get().mixQ ?? '');
  useEffect(() => {
    if (!lib) return;
    if (typed.current && !q) return void (sessionLib.setQuery(typed.current), (typed.current = ''));
    typed.current = '';
    place.set({ where, mixQ: q });
  }, [lib, where, q]);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const own = useLibrary();
  const seed = useMixSeed();
  const playing = useTrack();
  const local = useOwnSongs();
  const noOwn = useNoOwnSongs();
  const noImport = useImportDim();
  const lighter = useLight().playing > 0;
  const powers = useRemote().rules?.powers;
  const refused = useRefusal(true);
  const dim = { now: !!refused('now'), next: !!refused('next'), end: !!refused('add') };
  const [, beat] = useState('');
  useEffect(() => {
    if (!lib) return;
    void lib.loadAll();
    // Once a second: what plays, how much of each song is here, and any page of the list still missing.
    const look = () => {
      const n = lib.nowNext();
      const l = lib.list();
      const d = lib.traffic();
      beat(`${n.now}|${n.next}|${mb(d.in)}|${mb(d.out)}|${lib.loading()}|${l.rows.map((r) => Math.floor(100 * (hereOf(lib, r) ?? -0.01))).join()}`);
      if (l.rows.length < l.total) void lib.loadAll();
    };
    const t = setInterval(look, 1000);
    return () => clearInterval(t);
  }, [lib]);
  const covers = useMemo(() => new Map(own.tracks.map((t) => [t.trackKey, t.coverId])), [own.tracks]);


  if (!lib) return <p className="p-6 text-sm text-lilac">Opening the remote mix…</p>;
  const people = lib.people();
  const target = people.find((p) => p.id === where && !p.me) ?? null; // (it left: back to the mix)
  const { now, next } = lib.nowNext();
  const deps = { me: lib.me(), host: people.find((p) => p.host)?.id, nameOf: lib.nameOf, now, blocked: lib.play.blocked };
  const list = lib.list();
  // The mix is the remote queue, so it is listed in the order it plays: what has played, the song playing, what comes.
  const queue = lib.queue();
  const spots = new Map((queue?.ord ?? []).map((sid, i) => [sid, i]));
  const placeOf = (row: { src: readonly { sid: string }[] }) => row.src.reduce((m, s) => Math.min(m, spots.get(s.sid) ?? Infinity), Infinity);
  const all = list.rows
    .map((row, i) => ({ row, at: Math.min(placeOf(row), 1e6 + i) }))
    .sort((a, b) => a.at - b.at)
    .map(({ row }) => {
      const v = viewOf(row, deps);
      const src = row.src.find((s) => spots.has(s.sid)); // (the copy the queue plays)
      return src && src.sid !== v.src.sid && !src.away ? viewOf({ ...row, src: [src, ...row.src.filter((s) => s !== src)] }, deps) : v;
    });
  const trackOf = (v: RowView): Track => ({ ...viewTrack(sessionTrackOf(v.row, v.src, v.owners)), coverId: covers.get(v.row.key) ?? sessionCover(v.src.sid) });
  const artists = groupArtists(all.map(trackOf));
  const on = picked.filter((k) => artists.some((a) => a.key === k));
  const shown = matchRows(all, target ? '' : q).filter((v) => !on.length || [v.row.artist, ...(v.row.ft ?? [])].some((a) => on.includes(a.toLowerCase())));
  const narrowed = on.length > 0 || !!q.trim();
  const playable = shown.filter((v) => v.state !== 'away');
  const play = (v: RowView) => {
    if (v.state === 'away') return toast(`“${v.row.title}” can’t play now: the device that has it is away`);
    if (v.state === 'cant') toast('This device can’t play this kind of file; the others can');
    if (!lib.editQueue('go', [v.src.sid])) toast('That did not go through');
  };
  const playAll = (shuffle: boolean) => {
    const sids = playable.map((v) => v.src.sid);
    if (!shuffle && !narrowed) return void (sids[0] && lib.editQueue('go', [sids[0]]));
    if (shuffle)
      for (let i = sids.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [sids[i], sids[j]] = [sids[j], sids[i]];
      }
    // (all of it: the host mixes its own queue, however long it is)
    const some = narrowed ? sids.slice(0, PLAY_MAX) : sids.slice(0, 1);
    // (one song found: it plays, there is nothing to mix; one name alone means the whole mix)
    if (narrowed && some.length === 1) return void lib.editQueue('now', some);
    if (some.length) playSessionNow(some, 0, shuffle);
  };
  // The host's own playlist, streamed: its song is marked too when it is in the mix.
  const isOn = (v: RowView) => (!now && lib.isHost && playing?.trackKey === v.row.key) || undefined;
  const part = (v: RowView) => hereOf(lib, v.row);
  const words = (v: RowView) =>
    (v.state === 'away' ? ' · away' : v.state === 'cant' ? ' · can’t play here' : v.src.sid === next && next !== now ? ' · plays next' : '') + (v.state === 'away' ? '' : part(v) === 1 ? (lightOf(lib, v.row) ? ' · lighter copy here' : ' · on this device') : v.src.sid === now || v.src.sid === next ? arrivedWords(part(v)) : '') + (v.state !== 'away' && v.src.away && v.src.held && v.src.held.share < 1 ? ` · only the first ${Math.floor(v.src.held.share * 100)} %` : '');
  // The two ways to add without stopping anything, always in sight (a narrow row asks them when it is tapped; "..." has them).
  const keys = (v: RowView) => {
    const p = part(v);
    return (
      <>
        {p !== null && p < 1 && (v.src.sid === now || v.src.sid === next) && (
          <span className="ss-data" role="progressbar" aria-label={`${v.row.title}: here on this device`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(p * 100)}>
            <i style={{ transform: `scaleX(${p})` }} />
          </span>
        )}
        {v.state !== 'away' && v.src.sid !== now && (
          <QuickKeys dim={dim} title={v.row.title} now={() => void lib.editQueue('now', [v.src.sid])} next={() => enqueueSession([v.src.sid], v.row.title, 'next')} end={() => enqueueSession([v.src.sid], v.row.title, 'end')} />
        )}
      </>
    );
  };
  const mayMove = lib.isHost || allows(powers ?? new Set(), 'move');
  const drag = {
    no: narrowed ? () => toast('Show all songs to move one') : mayMove ? undefined : () => guestNotices.push(`${people.find((p) => p.host)?.name || 'The host'} hasn’t allowed moving songs`, { power: leastPower('move'), what: 'move songs in the queue' }),
    onMove(from: number, to: number) {
      const i = queue?.i ?? -1;
      const waits = (v: RowView | undefined) => !!v && placeOf(v.row) > i && placeOf(v.row) < Infinity;
      if (!waits(shown[from])) return toast('It has played already: use Play next or Add to end');
      const rest = shown.filter((_, k) => k !== from);
      const after = rest[to - 1];
      lib.editQueue('move', [shown[from].src.sid], { after: waits(after) ? after.src.sid : null, next: false });
    },
  };
  const d = lib.traffic();
  const others = people.filter((p) => !p.me);
  const waits = lib.loading().map((id) => (id === lib.me() ? 'you' : lib.nameOf(id) || 'someone'));
  const dead = all.filter((v) => v.state === 'away').length;

  return (
    <>
      <ArtistBar
        artists={artists}
        selected={on}
        onToggle={(k) => (setWhere(null), setPicked(on.includes(k) ? on.filter((x) => x !== k) : [...on, k]))}
        onClear={() => (setWhere(null), setPicked([]))}
        lead={
          <>
            <PlayAll tracks={playable.map(trackOf)} source="playlist" run={playAll} />
            <button type="button" className={`px-pill shrink-0${noOwn ? ' is-dim' : ''}`} onClick={(e) => openShare(null, e.currentTarget)}>
              Add songs…
            </button>
            {local.n > 0 && (
              <button type="button" className={`px-pill shrink-0${noImport ? ' is-dim' : ''}`} onClick={openImport}>
                Import local queue
              </button>
            )}
            {dead > 0 && (
              <button type="button" className="px-pill shrink-0" onClick={() => void removeUnavailable()} title="Songs whose device is gone and that nobody here can play">
                Remove {dead} unavailable
              </button>
            )}
            {others.map((p) => (
              <button key={p.id} type="button" className={`px-pill shrink-0${where === p.id ? ' is-in' : ''}`} aria-pressed={where === p.id} onClick={() => setWhere(where === p.id ? null : p.id)}>
                {p.name}’s library
              </button>
            ))}
            <span className="mx-1 h-5 w-px shrink-0 bg-violet-300/30" aria-hidden />
          </>
        }
      />
      {/* (always there: a line that came later pushed the list down under the hand) */}
      {(
        <p className={`pl-basis${waits.length ? ' ss-wait' : ''}`} role={seed ? 'status' : undefined}>
          {seed ? `Adding your songs · ${seed.done} of ${seed.total}` : `Song data this session: ${mb(d.in)} received · ${mb(d.out)} sent${lighter ? ' · Lighter sound' : ''}`}
          {waits.length > 0 && (
            <>
              {' · '}
              <span className="ss-wait-w">
                being downloaded by <b>{waits.length > 2 ? `${waits.slice(0, 2).join(', ')} and ${waits.length - 2} more` : waits.join(' and ')}</b>
              </span>
              <i className="ss-wait-b" aria-hidden />
            </>
          )}
        </p>
      )}
      {target ? (
        <WholeList key={target.id} member={target.id} name={target.name} q={q} rows={all} trackOf={trackOf} onPlay={play} keys={keys} onArtist={onArtist} covers={covers} />
      ) : shown.length === 0 ? (
        list.total > list.rows.length || (!lib.isHost && (list.rev < 0 || !lib.head())) ? (
          <p className="p-6 text-sm text-lilac">Loading the remote mix…</p>
        ) : all.length ? (
          <p className="p-6 text-sm text-lilac">No song in the remote mix matches.</p>
        ) : (
          <EmptyMix />
        )
      ) : (
        <VirtualList
          items={shown}
          rowHeight={56}
          className="min-h-0 flex-1"
          itemKey={(v) => v.row.key}
          drag={drag}
          onRest={(first, last) => {
            // The top of the list (or of what a search found), else the middle of the screen: the likeliest songs first.
            const rows = shown.slice(first, last).filter((v) => v.state === 'ok').map((v) => v.src.sid);
            const mid = first === 0 ? 0 : Math.max(0, (rows.length - SEE_MAX) >> 1);
            if (rows.length) lib.see(rows.slice(mid, mid + SEE_MAX));
          }}
          render={(v, i) => (
            <div className="contents" {...soonProps(v.src.sid)}>
              <SongRow grip t={trackOf(v)} index={i} onPlay={() => play(v)} onArtist={onArtist} extra={keys(v)} current={isOn(v)} lead={<ByTag parts={v.parts} />} tail={words(v)} />
            </div>
          )}
        />
      )}
    </>
  );
}
/** How much of a song is on this device (0..1): the best of its sources; null = nothing yet, or this device's own. */
const hereOf = (lib: SessionLibrary, row: { src: readonly { sid: string }[] }) => row.src.reduce<number | null>((m, s) => { const a = lib.arriving(s.sid); return a === null ? m : Math.max(m ?? 0, a.share); }, null);
/** ... and that is a lighter copy: the song as it is is not here. */
const lightOf = (lib: SessionLibrary, row: { src: readonly { sid: string }[] }) => row.src.some((s) => lib.arriving(s.sid)?.light) && !row.src.some((s) => lib.arrived(s.sid) === 1);

async function removeUnavailable() {
  const n = await sessionLib.get()?.tidy();
  if (n) toast(n === 1 ? '1 unavailable song is out of the remote mix' : `${n} unavailable songs are out of the remote mix`);
  else if (n === null) toast('Only the host, or somebody the host allows to clear, can remove songs of others');
}

/** Nothing in the mix yet: this device's own queue is one tap away (the host's usual start). */
function EmptyMix() {
  const { n } = useOwnSongs();
  const dim = useImportDim();
  return (
    <div className="grid justify-items-start gap-3 p-6 text-sm text-lilac">
      <p>Nothing is in the remote mix yet. Everyone in the session can play, queue and add songs here.</p>
      {n > 0 && (
        <button type="button" className={`px-pill is-gold${dim ? ' is-dim' : ''}`} onClick={openImport}>
          Import local queue · {n === 1 ? '1 song' : `${n} songs`}
        </button>
      )}
      <p>Songs and playlists have an “Add to remote” key too.</p>
    </div>
  );
}

const WHOLE_LINE: Record<NonNullable<FoundMsg['err']>, (n: string) => string> = {
  asking: (n) => `Asked ${n}. Searching starts when they allow it.`,
  denied: (n) => `${n} said not now. They can still allow it under Listen together.`,
  off: (n) => `${n} has not allowed it yet.`,
  timeout: (n) => `${n}’s device did not answer. Try again in a moment.`,
  gone: (n) => `${n} left the session.`,
};

/** A member's whole library (Q10 B): asked for once, then searched on that member's device. */
function WholeList({ member, name, q, rows, trackOf, onPlay, keys, onArtist, covers }: { member: string; name: string; q: string; rows: readonly RowView[]; trackOf: (v: RowView) => Track; onPlay: (v: RowView) => void; keys: (v: RowView) => ReactNode; onArtist?: (name: string) => void; covers: ReadonlyMap<string, string | null> }) {
  const lib = useSessionLib();
  const [asked, setAsked] = useState<ReadonlySet<string>>(new Set());
  const [got, setGot] = useState<{ q: string; m: FoundMsg | null } | null>(null);
  const state: WholeState = lib?.wholeState(member) ?? 'off';
  useEffect(() => {
    if (lib && lib.wholeState(member) !== 'on') void lib.wantWhole(member, true);
  }, [lib, member]);
  const text = q.trim();
  useEffect(() => {
    if (!lib || state !== 'on' || !text) return;
    let off = false;
    const t = setTimeout(() => void lib.find(text, 'whole', member).then((m) => !off && setGot({ q: text, m })), 280);
    return () => ((off = true), clearTimeout(t));
  }, [lib, member, state, text]);
  const line = (s: string) => (
    <p className="p-6 text-sm text-lilac" role="status">
      {s}
    </p>
  );
  if (state !== 'on') return line(state === 'off' ? `Asking ${name}…` : WHOLE_LINE[state](name));
  if (!text) return line(`Type in the search field to look through ${name}’s whole library.`);
  if (!got || got.q !== text) return line('Searching…');
  if (!got.m) return line(WHOLE_LINE.timeout(name));
  if (got.m.err) return line(WHOLE_LINE[got.m.err](name));
  if (!got.m.songs.length) return line(`Nothing in ${name}’s library matches “${text}”.`);
  const add = (s: WholeRow) => (askToAdd(member, name, s), setAsked(new Set([...asked, s.key])));
  const byKey = new Map(rows.map((v) => [v.row.key, v]));
  return (
    <VirtualList
      items={got.m.songs}
      rowHeight={56}
      className="min-h-0 flex-1"
      itemKey={(s) => s.key}
      render={(s, i) => {
        const v = byKey.get(localKey(s.key));
        if (v) return <SongRow t={trackOf(v)} index={i} onPlay={() => onPlay(v)} onArtist={onArtist} extra={keys(v)} lead={<ByTag parts={v.parts} />} tail=" · in the remote mix" />;
        return <SongRow t={{ ...wholeTrack(member, name, s), coverId: covers.get(localKey(s.key)) ?? memberCover(member, s.key) }} index={i} onPlay={() => add(s)} lead={<span className="px-qtag">{asked.has(s.key) ? 'Asked' : 'Tap to ask'} ·</span>} />;
      }}
    />
  );
}
