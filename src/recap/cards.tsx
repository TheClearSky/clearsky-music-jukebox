import { useState, type ReactNode } from 'react';
import { Cover } from '@/library/ui/Cover';
import type { NameStat, Recap, SongStat } from './recap';
import { count, dayName, hourSpan, many, minutes, monthName, partOf, partOfDay, percent, SOURCE, time, WEEKDAYS, weekdayOf } from './words';

/** One card of "Your year". `ground` = its paper (recap.css); `wait` = it stays until it is answered. */
export type Card = { id: string; ground: 'night' | 'paper' | 'velvet' | 'gold' | 'wax'; wait?: boolean; body: (p: { r: Recap; next: () => void }) => ReactNode };

export const H = ({ k, children }: { k: string; children: ReactNode }) => (
  <header className="rc-h">
    <p className="rc-k">{k}</p>
    <h3>{children}</h3>
  </header>
);
const Song = ({ s, n, right }: { s: SongStat; n?: number; right?: string }) => (
  <li className="rc-row">
    {n !== undefined && <b className="rc-n">{n}</b>}
    <Cover coverId={s.coverId} size={44} label="" className="rounded-sm" />
    <span className="rc-t"><strong>{s.t}</strong><small>{s.a}</small></span>
    {right && <span className="rc-r">{right}</span>}
  </li>
);
export const Bars = ({ list, of = time }: { list: readonly NameStat[]; of?: (ms: number) => string }) => {
  const max = Math.max(...list.map((x) => x.heard));
  return (
    <ol className="rc-bars">
      {list.map((x) => (
        <li key={x.name}>
          <span className="rc-t"><strong>{x.name}</strong><small>{of(x.heard)}</small></span>
          <i style={{ width: `${Math.max(2, (x.heard / max) * 100)}%` }} />
        </li>
      ))}
    </ol>
  );
};

function Quiz({ r, next }: { r: Recap; next: () => void }) {
  const [said, setSaid] = useState<string | null>(null);
  // (songs played equally often are all right)
  const top = r.songs[0], best = (k: string) => r.songs.find((s) => s.k === k)!.plays === top.plays;
  // (the four best, in an order that says nothing: by name)
  const four = r.songs.slice(0, 4).sort((a, b) => a.t.localeCompare(b.t));
  return (
    <>
      <H k="A question first">Which song did you play the most?</H>
      <div className="rc-quiz">
        {four.map((s) => (
          <button key={s.k} type="button" disabled={!!said} data-is={said ? (best(s.k) ? 'right' : s.k === said ? 'wrong' : 'rest') : undefined} onClick={() => setSaid(s.k)}>
            <Cover coverId={s.coverId} size={120} label="" fill />
            <strong>{s.t}</strong>
          </button>
        ))}
      </div>
      <p className="rc-say" role="status">{said ? (best(said) ? 'You know yourself.' : `Close. It was “${top.t}”.`) : ' '}</p>
      {said && <button type="button" className="rc-key" onClick={next}>Go on</button>}
    </>
  );
}

const RACE = ['#c98500', '#8a6cf0', '#d55181', '#3987e5', '#d95926'];
function Race({ r }: { r: Recap }) {
  const { months, lines } = r.race, W = 400, L = 24, R = 120, x = (i: number) => L + (i * (W - L - R)) / Math.max(1, months.length - 1), y = (p: number) => 26 + (p - 1) * 58;
  // (each name stands at the end of its line; two that end on the same place would cover each other)
  const taken = new Set<number>();
  const ends = lines.map((l) => {
    const i = l.places.reduce<number>((k, p, j) => (p ? j : k), 0);
    let slot = l.places[i] ?? 5;
    while (taken.has(slot)) slot = slot === 5 ? 1 : slot + 1;
    taken.add(slot);
    return { i, slot };
  });
  return (
    <svg viewBox={`0 0 ${W} 310`} className="rc-svg" role="img" aria-label={`Places month by month. ${lines.map((l) => `${l.name}: ${l.places.map((p, i) => (p ? `${monthName(months[i])} ${p}` : '')).filter(Boolean).join(', ')}`).join('. ')}`}>
      {[1, 2, 3, 4, 5].slice(0, lines.length).map((p) => <text key={p} x={2} y={y(p) + 5} className="rc-axis">{p}</text>)}
      {months.map((m, i) => (months.length < 8 || (months.length - 1 - i) % 2 === 0 ? <text key={m} x={x(i)} y={304} textAnchor="middle" className="rc-axis">{monthName(m).slice(0, 3)}</text> : null))}
      {lines.map((l, n) => {
        const pts = l.places.flatMap((p, i) => (p ? [[x(i), y(p)] as const] : []));
        return (
          <g key={l.name}>
            <polyline points={pts.map((p) => p.join(',')).join(' ')} fill="none" stroke={RACE[n]} strokeWidth={n ? 2 : 4} strokeLinejoin="round" />
            {pts.map(([a, b]) => <circle key={a} cx={a} cy={b} r={n ? 5 : 7} fill={RACE[n]} stroke="#0a0826" strokeWidth={2} />)}
            <circle cx={W - R + 16} cy={y(ends[n].slot)} r={4} fill={RACE[n]} />
            <text x={W - R + 25} y={y(ends[n].slot) + 4} className="rc-name">{l.name.length > 15 ? `${l.name.slice(0, 14)}…` : l.name}</text>
          </g>
        );
      })}
    </svg>
  );
}

/** The day as a clock: midnight on top, one ray for each hour. */
function Clock({ hours }: { hours: readonly number[] }) {
  const max = Math.max(...hours), best = hours.indexOf(max);
  return (
    <svg viewBox="-150 -150 300 300" className="rc-svg rc-clock" role="img" aria-label={`Most music from ${hourSpan(best)}`}>
      <circle r={52} className="rc-ring" />
      {hours.map((ms, h) => {
        const a = ((h + 0.5) / 24) * 2 * Math.PI - Math.PI / 2, len = 4 + (ms / max) * 62;
        return <line key={h} x1={Math.cos(a) * 58} y1={Math.sin(a) * 58} x2={Math.cos(a) * (58 + len)} y2={Math.sin(a) * (58 + len)} strokeWidth={9} className={h === best ? 'is-best' : undefined}><title>{`${hourSpan(h)}: ${ms ? time(ms) : 'nothing'}`}</title></line>;
      })}
      {([[0, '12 am'], [6, '6 am'], [12, '12 pm'], [18, '6 pm']] as const).map(([h, t]) => {
        const a = (h / 24) * 2 * Math.PI - Math.PI / 2;
        return <text key={h} x={Math.cos(a) * 36} y={Math.sin(a) * 38 + 4} textAnchor="middle" className="rc-axis">{t}</text>;
      })}
    </svg>
  );
}

const shade = (ms: number, max: number) => (ms ? 0.16 + 0.84 * Math.sqrt(ms / max) : 0);
function Week({ week }: { week: readonly number[][] }) {
  const max = Math.max(...week.flat());
  return (
    <div className="rc-week">
      {week.map((row, d) => (
        <div key={d}>
          <span>{WEEKDAYS[d]}</span>
          {row.map((ms, h) => <i key={h} title={`${WEEKDAYS[d]}, ${hourSpan(h)}: ${ms ? time(ms) : 'nothing'}`} style={{ '--on': shade(ms, max) } as React.CSSProperties} />)}
        </div>
      ))}
      <div className="rc-week-x"><span /><b>12 am</b><b>6 am</b><b>12 pm</b><b>6 pm</b></div>
    </div>
  );
}
/** Every day of the year, a month to a row. */
function Days({ r }: { r: Recap }) {
  const max = r.bestDay.heard;
  return (
    <div className="rc-days">
      {Array.from({ length: 12 }, (_, m) => (
        <div key={m}>
          <span>{monthName(m).slice(0, 3)}</span>
          {Array.from({ length: new Date(Date.UTC(r.year, m + 1, 0)).getUTCDate() }, (_, d) => {
            const day = `${r.year}-${String(m + 1).padStart(2, '0')}-${String(d + 1).padStart(2, '0')}`, ms = r.byDay.get(day) ?? 0;
            return <i key={d} data-best={day === r.bestDay.day || undefined} title={`${dayName(day)}: ${ms ? time(ms) : 'nothing'}`} style={{ '--on': shade(ms, max) } as React.CSSProperties} />;
          })}
        </div>
      ))}
    </div>
  );
}

export const Fact = ({ big, children }: { big: string; children: ReactNode }) => (
  <div className="rc-fact"><b>{big}</b><p>{children}</p></div>
);
const more = (now: number, was: number) => (was ? (now >= was ? `${percent(now / was - 1)} more` : `${percent(1 - now / was)} less`) : '');

export function cardsOf(r: Recap): Card[] {
  const [top] = r.songs, part = partOfDay(r.hours), best = r.hours.indexOf(Math.max(...r.hours)), played = r.songs.filter((s) => s.plays), artists = r.artists.filter((a) => a.plays).length;
  const again = [...r.songs].sort((a, b) => b.bestDay.plays - a.bestDay.plays)[0];
  const list: (Card | false | null | undefined)[] = [
    {
      id: 'start', ground: 'velvet',
      body: () => (
        <div className="rc-mid">
          <p className="rc-k">ClearSky Music Jukebox</p>
          <p className="rc-year">{r.year}</p>
          <h3 className="rc-big">Your year in music{r.soFar ? ', so far' : ''}</h3>
          <p>{r.since ? `Counted on this device since ${dayName(r.since)}. ` : 'Counted on this device. '}Nobody else has seen it.</p>
        </div>
      ),
    },
    {
      id: 'minutes', ground: 'paper',
      body: () => (
        <>
          <H k="Time">You listened for</H>
          <p className="rc-huge">{count(minutes(r.heard))}<small>{minutes(r.heard) === 1 ? 'minute' : 'minutes'}</small></p>
          <div className="rc-facts">
            <Fact big={many(r.plays, 'play')}>of {many(played.length, 'song')}{artists > 0 && ` by ${many(artists, 'artist')}`}</Fact>
            <Fact big={many(r.days, 'day')}>with music, about {time(r.heard / Math.max(1, r.days))} on each of them</Fact>
            {r.last && <Fact big={more(r.heard, r.last.heard)}>than in {r.last.year}, when it was {time(r.last.heard)}</Fact>}
          </div>
        </>
      ),
    },
    played.length >= 4 && r.songs[0].plays > r.songs[3].plays && { id: 'quiz', ground: 'night', wait: true, body: (p) => <Quiz {...p} /> },
    !!top?.plays && {
      id: 'song', ground: 'gold',
      body: () => (
        <>
          <H k="Song of the year">{top.t}</H>
          <div className="rc-cover"><Cover coverId={top.coverId} size={220} label="" fill /></div>
          <p className="rc-by">{top.a}</p>
          <div className="rc-facts">
            <Fact big={many(top.plays, 'play')}>{time(top.heard)} of it</Fact>
            <Fact big={dayName(top.first)}>was the first time you heard it this year</Fact>
          </div>
        </>
      ),
    },
    played.length >= 3 && { id: 'songs', ground: 'night', body: () => (<><H k="Top songs">The ones you kept coming back to</H><ol className="rc-list">{played.slice(0, 7).map((s, i) => <Song key={s.k} s={s} n={i + 1} right={many(s.plays, 'play')} />)}</ol></>) },
    r.artists.length >= 2 && { id: 'artists', ground: 'paper', body: () => (<><H k="Top artists">{r.artists[0].name} kept you company the longest</H><Bars list={r.artists.slice(0, 6)} /></>) },
    r.race.months.length >= 3 && r.race.lines.length >= 3 && { id: 'race', ground: 'night', body: () => (<><H k="The race">How your top artists changed places</H><Race r={r} /></>) },
    { id: 'clock', ground: 'velvet', body: () => (<><H k="Around the clock">{part.name}</H><Clock hours={r.hours} /><p className="rc-say">{part.line} Your fullest hour is {hourSpan(best)}.</p></>) },
    r.days >= 7 && { id: 'week', ground: 'paper', body: () => {
      const sums = r.week.map((d) => d.reduce((a, b) => a + b, 0)), day = sums.indexOf(Math.max(...sums)), weekend = (sums[5] + sums[6]) / r.heard;
      return (<><H k="Your week">{['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'][day]} are the loudest</H><Week week={r.week} /><div className="rc-facts"><Fact big={percent(weekend)}>of your listening was at the weekend</Fact><Fact big={time(sums[day])}>on that day of the week alone</Fact></div></>);
    } },
    r.days >= 5 && { id: 'days', ground: 'night', body: () => (
      <>
        <H k="Every single day">{weekdayOf(r.bestDay.day)}, {dayName(r.bestDay.day)} was the big one</H>
        <Days r={r} />
        <div className="rc-facts"><Fact big={time(r.bestDay.heard)}>of music that day{r.bestDay.song && <>, most of all “{r.bestDay.song.t}”</>}</Fact></div>
      </>
    ) },
    (r.streak.days >= 3 || r.sitting.songs >= 5) && { id: 'streak', ground: 'wax', body: () => (
      <>
        <H k="Without stopping">You could not let go</H>
        <p className="rc-huge">{r.streak.days}<small>{r.streak.days === 1 ? 'day' : 'days in a row'}</small></p>
        <div className="rc-facts">
          {r.streak.days > 1 && <Fact big={`${dayName(r.streak.from)} to ${dayName(r.streak.to)}`}>music every day</Fact>}
          <Fact big={time(r.sitting.heard)}>was the longest you went without a break: {many(r.sitting.songs, 'song')} on {dayName(r.sitting.at)}</Fact>
        </div>
      </>
    ) },
    r.months.filter((m) => m.top).length >= 2 && { id: 'months', ground: 'paper', body: () => (
      <>
        <H k="Month by month">The song of each month</H>
        <ol className="rc-months">
          {r.months.map((m, i) => (
            <li key={i} data-none={!m.top || undefined}>
              <span>{monthName(i).slice(0, 3)}</span>
              {m.top ? <><Cover coverId={m.top.coverId} size={90} label="" fill /><strong>{m.top.t}</strong></> : <em>–</em>}
            </li>
          ))}
        </ol>
      </>
    ) },
    r.type && { id: 'type', ground: 'velvet', body: () => (
      <>
        <H k="What kind of listener">{r.type!.name}</H>
        <p className="rc-say">{r.type!.line}</p>
        <ul className="rc-axes">
          {r.type!.axes.map((a) => (
            <li key={a.left}><span>{a.left}</span><i><b style={{ left: `${Math.min(96, Math.max(4, a.at * 100))}%` }} /></i><span>{a.right}</span></li>
          ))}
        </ul>
      </>
    ) },
    again?.bestDay.plays >= 3 && { id: 'repeat', ground: 'gold', body: () => (<><H k="On repeat">Again. And again.</H><p className="rc-huge">{again.bestDay.plays}<small>times in one day</small></p><ul className="rc-list"><Song s={again} right={dayName(again.bestDay.day)} /></ul></>) },
    r.genres.length >= 2 && { id: 'genres', ground: 'night', body: () => (<><H k="Genres">Most of all, {r.genres[0].name}</H><Bars list={r.genres.slice(0, 6)} of={(ms) => percent(ms / r.heard)} /></>) },
    r.albums.length >= 2 && { id: 'albums', ground: 'paper', body: () => (<><H k="Albums">Records you lived in</H><Bars list={r.albums.slice(0, 6)} /></>) },
    r.decades.length >= 2 && { id: 'decades', ground: 'gold', body: () => {
      const max = Math.max(...r.decades.map((d) => d.heard)), top = r.decades.find((d) => d.heard === max)!, sum = r.decades.reduce((n, d) => n + d.heard, 0);
      return (
        <>
          <H k="Time travel">Your ears live in the {top.decade}s</H>
          <div className="rc-cols">{r.decades.map((d) => <div key={d.decade}><small>{percent(d.heard / sum)}</small><i style={{ height: `${Math.max(2, (d.heard / max) * 100)}%` }} /><span>{String(d.decade).slice(2)}s</span></div>)}</div>
          <p className="rc-say">From the songs that say which year they are from.</p>
        </>
      );
    } },
    r.fresh && r.fresh.songs > 0 && { id: 'fresh', ground: 'velvet', body: () => (
      <>
        <H k="Discoveries">New to your ears</H>
        <p className="rc-huge">{count(r.fresh!.songs)}<small>{r.fresh!.songs === 1 ? 'new song' : 'new songs'}</small></p>
        <div className="rc-facts"><Fact big={many(r.fresh!.artists, 'new artist')}>{percent(r.fresh!.share)} of your time went to songs you had not played here before</Fact></div>
        {r.fresh!.top && <ul className="rc-list"><Song s={r.fresh!.top} right="the best find" /></ul>}
      </>
    ) },
    r.comebacks.length > 0 && { id: 'comebacks', ground: 'paper', body: () => (<><H k="Comebacks">Gone for a while, then back</H><ul className="rc-list">{r.comebacks.map((c) => <Song key={c.song.k} s={c.song} right={`after ${many(c.gapDays, 'day')}`} />)}</ul></>) },
    r.skips.n >= 5 && { id: 'skips', ground: 'wax', body: () => (
      <>
        <H k="Not today">You pressed next</H>
        <p className="rc-huge">{count(r.skips.n)}<small>skips</small></p>
        <div className="rc-facts"><Fact big={percent(r.skips.share)}>of the songs that started did not get their half minute</Fact></div>
        {r.skips.most && <ul className="rc-list"><Song s={r.skips.most} right={`skipped ${many(r.skips.most.skips, 'time')}`} /></ul>}
      </>
    ) },
    { id: 'how', ground: 'night', body: () => (
      <>
        <H k="How you listen">Mostly from {SOURCE[r.how.sources[0].kind].toLowerCase()}</H>
        <Bars list={r.how.sources.slice(0, 4).map((s) => ({ name: SOURCE[s.kind], heard: s.heard, plays: 0, songs: 0, coverId: null }))} of={(ms) => percent(ms / r.heard)} />
        <div className="rc-facts">
          {r.how.shuffle >= 0.01 && <Fact big={percent(r.how.shuffle)}>shuffled</Fact>}
          {r.how.background >= 0.01 && <Fact big={percent(r.how.background)}>or more with the page out of sight</Fact>}
          {r.how.phone >= 0.01 && <Fact big={percent(r.how.phone)}>on a phone or tablet</Fact>}
          {r.how.together >= 60_000 && <Fact big={time(r.how.together)}>of songs from someone else’s device, in Listen together</Fact>}
        </div>
      </>
    ) },
    r.library.size >= 10 && { id: 'library', ground: 'paper', body: () => (
      <>
        <H k="Your library">You played {partOf(r.library.played, r.library.size)} of what you have</H>
        <div className="rc-gauge" role="img" aria-label={`${count(r.library.played)} of ${count(r.library.size)} songs`}><i style={{ width: `${(r.library.played / r.library.size) * 100}%` }} /></div>
        <div className="rc-facts">
          <Fact big={`${count(r.library.played)} of ${count(r.library.size)}`}>songs had their turn this year</Fact>
          {r.library.never > 0 && <Fact big={many(r.library.never, 'song')}>{r.library.never === 1 ? 'is' : 'are'} still waiting for a first play</Fact>}
          {r.likes.added > 0 && <Fact big={many(r.likes.added, 'song')}>got your heart this year{r.likes.top && <>. The liked song you played the most: “{r.likes.top.t}”</>}</Fact>}
          {r.likes.silent > 0 && <Fact big={many(r.likes.silent, 'liked song')}>you did not play once</Fact>}
        </div>
      </>
    ) },
    { id: 'end', ground: 'velvet', wait: true, body: () => null },
  ];
  return list.filter((c): c is Card => !!c);
}
