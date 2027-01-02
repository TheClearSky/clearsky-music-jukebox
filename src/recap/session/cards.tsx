import { Cover } from '@/library/ui/Cover';
import { formatDuration } from '@/lib/format';
import { stampSvg } from '@/together/react/stamps';
import { KINDS, WORDS, type Kind } from '@/together/react/protocol';
import { Bars, Fact, H } from '../cards';
import type { DeckCard } from '../Deck';
import { many, time } from '../words';
import type { Award } from './awards';
import { dateOf, titleOf, type Moment, type SessionRecap } from './build';

/** What this device has of a song: its cover, and a way to hear it. */
export type Here = { coverOf: (k: string) => string | null; hear: (k: string) => ((sec: number) => void) | null };
const clock = (t: number) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
/** More than this many do not stand on one screen: the card waits, and its list moves. */
const FIT = 6;

const Stamp = ({ k, n }: { k: string; n: number }) => {
  const known = (KINDS as readonly string[]).includes(k);
  return (
    <span className="rc-stamp" role="img" aria-label={`${known ? WORDS[k as Kind] : k}, ${many(n, 'time')}`}>
      {known ? <i dangerouslySetInnerHTML={{ __html: stampSvg(k as Kind) }} /> : <i>{k}</i>}
      <b aria-hidden>{n}</b>
    </span>
  );
};
const Loved = ({ m, here, by }: { m: Moment; here: Here; by: string }) => {
  const hear = here.hear(m.song.k);
  return (
    <li>
      <div className="rc-row">
        <Cover coverId={here.coverOf(m.song.k)} size={52} label="" className="rounded-sm" />
        <span className="rc-t"><strong>{m.song.t}</strong><small>at {formatDuration(m.sec * 1000)} · added by {by}</small></span>
      </div>
      <div className="rc-stamps">
        {m.kinds.slice(0, 3).map(([k, n]) => <Stamp key={k} k={k} n={n} />)}
        {hear && <button type="button" className="rc-key" aria-label={`Hear that moment of ${m.song.t}`} onClick={() => hear(m.sec)}>Hear it</button>}
      </div>
    </li>
  );
};

/** A small seal for each award, in the ink of the paper it stands on. */
const SEAL: Record<Award['id'], string> = {
  open: 'M8 5.500v13l11-6.500z',
  lit: 'M12 3c1 4-4 6-4 11a4.600 4.600 0 0 0 8.500 2.500C18 13 14.500 11.500 15 8c-1.500.8-2 2-2 3.500C11.500 9 13 6 12 3z',
  dig: 'M4 8h16v11H4zM6 8V5h12v3M9 12v4M12 12v4M15 12v4',
  long: 'M9 20 11 4M15 20 13 4M12 7v2M12 12v2M12 17v2',
  close: 'M19 14.500A8 8 0 0 1 9.500 5a7.500 7.500 0 1 0 9.500 9.500z',
  taste: 'M12 20C6 15.500 3.500 12.500 3.500 9 3.500 6.500 5.500 4.800 7.800 4.800c1.800 0 3.300 1 4.200 2.700.9-1.700 2.400-2.700 4.200-2.700 2.300 0 4.300 1.700 4.300 4.200 0 3.500-2.500 6.500-8.500 11z',
  ears: 'M5 14v-2a7 7 0 0 1 14 0v2M5 14h3v6H5zM16 14h3v6h-3z',
};

export function cardsOf(r: SessionRecap, here: Here, end: DeckCard['body']): DeckCard[] {
  const { note: n } = r, longer = r.longest?.ms ? r.longest : null, artists = new Set(r.songs.map((s) => s.a).filter((a) => a)).size;
  const list: (DeckCard | false)[] = [
    {
      id: 'start', ground: 'velvet',
      body: () => (
        <div className="rc-mid">
          <p className="rc-k">{n.late ? 'While you were here' : 'You listened together'}</p>
          <div className="rc-fan" aria-hidden>{[...new Set(r.songs.map((s) => here.coverOf(s.k)).filter((c) => c))].slice(0, 3).map((c) => <Cover key={c} coverId={c} size={110} label="" className="rounded-sm" />)}</div>
          <h3 className="rc-big rc-name2">{titleOf(r)}</h3>
          <p>{dateOf(n.from)}, {clock(n.from)} to {clock(n.until)}</p>
          <p className="rc-two"><span><b>{time(n.together)}</b>together</span><span><b>{many(r.songs.length, 'song')}</b>played</span></p>
          <p className="rc-small">{n.gaps > 60_000 ? 'As this device saw it: it was asleep for a part. ' : ''}Counted on this device. Nothing was sent.</p>
        </div>
      ),
    },
    {
      id: 'songs', ground: 'night', wait: r.songs.length > FIT,
      body: () => (
        <>
          <H k="The songs">{many(r.songs.length, 'song')}, in the order they played</H>
          <ol className="rc-list rc-scroll">
            {r.songs.map((s, i) => (
              <li key={i} className="rc-row">
                <b className="rc-n">{i + 1}</b>
                <Cover coverId={here.coverOf(s.k)} size={40} label="" className="rounded-sm" />
                <span className="rc-t"><strong>{s.t}</strong><small>{r.nameOf(s.by) === 'You' ? 'added by you' : `added by ${r.nameOf(s.by)}`}{s.a && ` · ${s.a}`}</small></span>
              </li>
            ))}
            {n.more > 0 && <li className="rc-say">and {many(n.more, 'more song')}</li>}
          </ol>
        </>
      ),
    },
    r.brought.length > 0 && {
      id: 'brought', ground: 'paper', wait: r.brought.length > FIT + 2,
      body: () => <><H k="Who brought what">{r.brought.length > 1 ? 'Everybody had a hand in it' : `${r.brought[0].name} brought the music`}</H><div className="rc-scroll"><Bars list={r.brought.map((b) => ({ name: b.name, heard: b.n, plays: 0, songs: 0, coverId: null }))} of={(x) => many(x, 'song')} /></div></>,
    },
    (!!r.artist || !!longer) && {
      id: 'sound', ground: 'gold',
      body: () => (
        <>
          <H k="The sound of it">{r.artist ? `Most of all, ${r.artist.name}` : `“${longer!.t}” went on the longest`}</H>
          <div className="rc-facts">
            {r.artist && <Fact big={time(r.artist.ms)}>of {r.artist.name}</Fact>}
            {longer && <Fact big={formatDuration(longer.ms)}>{r.artist ? `was the longest song, “${longer.t}”` : 'from its first note to its last'}</Fact>}
            {artists > 0 && <Fact big={many(artists, 'artist')}>took a turn</Fact>}
            {r.again > 0 && <Fact big={many(r.again, 'song')}>came round again</Fact>}
          </div>
        </>
      ),
    },
    r.cut > 0 && { id: 'cut', ground: 'wax', body: () => <><H k="Cut short">So much to hear</H><p className="rc-huge">{r.cut}<small>{r.cut === 1 ? 'song' : 'songs'} made way for the next one</small></p></> },
    (n.talk > 0 || n.voice >= 60) && {
      id: 'talk', ground: 'paper',
      body: () => (
        <>
          <H k="Talk">{n.voice >= 60 ? 'Music, and voices over it' : 'Music, and words between it'}</H>
          <p className="rc-huge">{n.talk || time(n.voice * 1000)}<small>{n.talk ? (n.talk === 1 ? 'message' : 'messages') : 'of voice'}</small></p>
          {n.talk > 0 && n.voice >= 60 && <div className="rc-facts"><Fact big={time(n.voice * 1000)}>of voice</Fact></div>}
          <p className="rc-say">All of you together. What was said is not kept.</p>
        </>
      ),
    },
    r.moments.length > 0 && {
      id: 'loved', ground: 'velvet',
      body: () => <><H k="Most loved moments">{r.moments.length > 1 ? 'Here the room lit up' : 'Here the room lit up, all at once'}</H><ol className="rc-loved">{r.moments.map((m, i) => <Loved key={i} m={m} here={here} by={r.nameOf(m.song.by) === 'You' ? 'you' : r.nameOf(m.song.by)} />)}</ol></>,
    },
    ...r.games.slice(0, 6).map((g, i): DeckCard => ({
      id: `game-${i}`, ground: 'night', wait: g.table.length > FIT,
      body: () => (
        <>
          <H k="You played">{g.name}</H>
          <ol className="rc-list rc-scroll">{g.table.map((t, j) => <li key={j} className="rc-row"><span className="rc-t"><strong>{t.who === n.me ? 'You' : t.name}</strong></span><span className="rc-r">{t.points}</span></li>)}</ol>
          {g.line && <p className="rc-say">{g.line}</p>}
        </>
      ),
    })),
    r.awards.length > 0 && {
      id: 'awards', ground: 'wax', wait: r.awards.length > FIT - 1,
      body: () => (
        <>
          <H k="Awards">One for everybody</H>
          <ul className="rc-awards rc-scroll">
            {r.awards.map((a) => (
              <li key={a.who}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.700" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={SEAL[a.id]} /></svg>
                <span className="rc-t"><em>{a.name}</em><strong>{r.nameOf(a.who)}</strong><small>{a.why}</small></span>
              </li>
            ))}
          </ul>
        </>
      ),
    },
    { id: 'end', ground: 'velvet', wait: true, body: end },
  ];
  return list.filter((c): c is DeckCard => !!c);
}
