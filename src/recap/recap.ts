import { splitArtistCredit } from '@/library/titleParse';
import { infoFromKey } from '@/library/missing';
import { normKey } from '@/library/identity';
import type { Track } from '@/library/model';
import type { AppEvent } from '@/library/db';
import { localDay, type PlayRow, type SourceKind } from '@/player/playLog';

/**
 * "Your year": what the listening log says about one calendar year. Pure (the caller passes everything), so every number
 * on a card is unit-tested. Days and hours are the listener's own local ones, as they were at the time of the play.
 */
export type SongStat = { k: string; t: string; a: string; coverId: string | null; here: boolean; heard: number; plays: number; skips: number; /** The first day it was heard this year. */ first: string; bestDay: { day: string; plays: number } };
export type NameStat = { name: string; heard: number; plays: number; songs: number; coverId: string | null };
type Best = { day: string; heard: number };
export type Recap = {
  year: number;
  /** The year is not over yet. */
  soFar: boolean;
  /** The first day of listening in it, when that is not in January. */
  since: string | null;
  heard: number;
  plays: number;
  days: number;
  songs: SongStat[];
  artists: NameStat[];
  albums: NameStat[];
  genres: NameStat[];
  decades: { decade: number; heard: number }[];
  /** ms heard by [weekday, Monday first][hour], by hour, and by day. */
  week: number[][];
  hours: number[];
  byDay: Map<string, number>;
  bestDay: Best & { song: SongStat | null };
  streak: { days: number; from: string; to: string };
  sitting: { heard: number; songs: number; at: string };
  months: { heard: number; top: SongStat | null }[];
  /** The year's top artists' places month by month (1 = most heard), null = not heard that month. */
  race: { months: number[]; lines: { name: string; places: (number | null)[] }[] };
  skips: { n: number; share: number; most: SongStat | null };
  /** Against everything before this year; null when nothing was recorded before it. */
  fresh: { songs: number; artists: number; share: number; top: SongStat | null } | null;
  comebacks: { song: SongStat; gapDays: number }[];
  how: { sources: { kind: SourceKind; heard: number }[]; shuffle: number; background: number; phone: number; together: number };
  likes: { added: number; top: SongStat | null; silent: number };
  library: { size: number; played: number; never: number };
  /** null with too few plays to say. */
  type: { name: string; line: string; axes: { left: string; right: string; at: number }[] } | null;
  last: { year: number; heard: number; plays: number; songs: number; days: number } | null;
};

const DAY = 86_400_000;
export const dayOf = (r: Pick<PlayRow, 't0' | 'tz'>) => localDay(r.t0, r.tz).day;
export const yearOf = (r: Pick<PlayRow, 't0' | 'tz'>) => +dayOf(r).slice(0, 4);
const num = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY;

/** The years with something to show, newest first. */
export function recapYears(plays: readonly PlayRow[]): number[] {
  const heard = new Map<number, number>();
  for (const r of plays) heard.set(yearOf(r), (heard.get(yearOf(r)) ?? 0) + r.heard);
  return [...heard].filter(([, ms]) => ms >= 60_000).map(([y]) => y).sort((a, b) => b - a);
}

const most = <T extends { heard: number; plays: number }>(a: T, b: T) => b.plays - a.plays || b.heard - a.heard;
const longest = <T extends { heard: number }>(a: T, b: T) => b.heard - a.heard;

type Song = { t: string; a: string; artists: string[]; coverId: string | null; here: boolean; album: string | null; albumOf: string; genres: readonly string[]; year: number | null };
export type RecapInput = {
  year: number;
  /** Today, as "YYYY-MM-DD" in local time. */
  today: string;
  plays: readonly PlayRow[];
  events: readonly AppEvent[];
  likes: ReadonlySet<string>;
  tracks: readonly Track[];
};

/** One artist, however their name is written (a song that left the library has only the plain spelling of its key). */
const artistKey = (name: string) => normKey(name) || name.toLowerCase();

export function buildRecap(q: RecapInput): Recap | null {
  const all = [...q.plays].sort((a, b) => a.t0 - b.t0);
  const rows = all.filter((r) => yearOf(r) === q.year);
  const heard = rows.reduce((n, r) => n + r.heard, 0);
  if (heard < 60_000) return null;

  const have = new Map<string, Track>();
  for (const t of q.tracks) if (!have.has(t.trackKey)) have.set(t.trackKey, t);
  const known = new Map<string, Song>();
  const songOf = (k: string): Song => {
    let s = known.get(k);
    if (!s) {
      const t = have.get(k), i = t ? null : infoFromKey(k);
      const a = t?.artist ?? i!.a;
      s = { t: t?.title ?? i!.t, a, artists: /^unknown artist$/i.test(a) ? [] : splitArtistCredit(a, 'tag'), coverId: t?.coverId ?? null, here: !!t && !t.unplayable, album: t?.album ?? null, albumOf: t?.albumArtist ?? a, genres: t?.genres ?? [], year: t?.year ?? null };
      known.set(k, s);
    }
    return s;
  };

  /* ---- songs ---- */
  const songMap = new Map<string, SongStat & { perDay: Map<string, number> }>();
  for (const r of rows) {
    let s = songMap.get(r.trackKey);
    if (!s) {
      const i = songOf(r.trackKey);
      songMap.set(r.trackKey, (s = { k: r.trackKey, t: i.t, a: i.a, coverId: i.coverId, here: i.here, heard: 0, plays: 0, skips: 0, first: dayOf(r), bestDay: { day: dayOf(r), plays: 0 }, perDay: new Map() }));
    }
    s.heard += r.heard;
    s.skips += r.skip ? 1 : 0;
    if (!r.counted) continue;
    s.plays++;
    const d = dayOf(r), n = (s.perDay.get(d) ?? 0) + 1;
    s.perDay.set(d, n);
    if (n > s.bestDay.plays) s.bestDay = { day: d, plays: n };
  }
  const songs = [...songMap.values()].sort(most);

  /* ---- artists, albums, genres, decades ---- */
  const names = (of: (s: Song) => { key: string; name: string }[]) => {
    const m = new Map<string, NameStat>(), spelled = new Set<string>();
    for (const s of songs)
      for (const { key, name } of of(songOf(s.k))) {
        const x = m.get(key) ?? { name, heard: 0, plays: 0, songs: 0, coverId: null };
        m.set(key, { ...x, heard: x.heard + s.heard, plays: x.plays + s.plays, songs: x.songs + 1, coverId: x.coverId ?? s.coverId, name: s.here && !spelled.has(key) ? name : x.name });
        if (s.here) spelled.add(key);
      }
    return [...m.values()].sort(longest);
  };
  const artists = names((s) => [...new Map(s.artists.map((name) => [artistKey(name), name]))].map(([key, name]) => ({ key, name })));
  const albums = names((s) => (s.album ? [{ key: `${s.albumOf}|${s.album}`.toLowerCase(), name: s.album }] : [])).filter((a) => a.songs > 1);
  const genres = names((s) => [...new Set(s.genres)].map((name) => ({ key: name.toLowerCase(), name })));
  const dec = new Map<number, number>();
  for (const s of songs) {
    const y = songOf(s.k).year;
    if (y && y > 1900 && y <= q.year) dec.set(Math.floor(y / 10) * 10, (dec.get(Math.floor(y / 10) * 10) ?? 0) + s.heard);
  }

  /* ---- time ---- */
  const byDay = new Map<string, number>(), hours = Array<number>(24).fill(0), week = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  const monthRows: PlayRow[][] = Array.from({ length: 12 }, () => []);
  for (const r of rows) {
    const { day, hour } = localDay(r.t0, r.tz);
    byDay.set(day, (byDay.get(day) ?? 0) + r.heard);
    hours[hour] += r.heard;
    week[(num(day) + 3) % 7][hour] += r.heard; // (1 January 1970 was a Thursday)
    monthRows[+day.slice(5, 7) - 1].push(r);
  }
  const days = [...byDay].filter(([, ms]) => ms >= 60_000).map(([d]) => d).sort();
  const topIn = (list: readonly PlayRow[]): SongStat | null => {
    const m = new Map<string, { heard: number; plays: number; k: string }>();
    for (const r of list) {
      const x = m.get(r.trackKey) ?? { heard: 0, plays: 0, k: r.trackKey };
      m.set(r.trackKey, { ...x, heard: x.heard + r.heard, plays: x.plays + (r.counted ? 1 : 0) });
    }
    const b = [...m.values()].sort(most)[0];
    return b?.heard ? songMap.get(b.k)! : null;
  };
  const [bd, bh] = [...byDay].sort((a, b) => b[1] - a[1])[0];
  let streak = { days: 0, from: bd, to: bd };
  for (let i = 0, from = 0; i < days.length; i++) {
    if (i && num(days[i]) - num(days[i - 1]) !== 1) from = i;
    if (i - from + 1 > streak.days) streak = { days: i - from + 1, from: days[from], to: days[i] };
  }
  // One sitting: songs with less than 10 minutes of silence between and inside them.
  let sitting = { heard: 0, songs: 0, at: bd }, run = { heard: 0, songs: 0, at: bd }, until = -Infinity;
  for (const r of rows) {
    if (r.t0 - until > 600_000) run = { heard: 0, songs: 0, at: dayOf(r) };
    run = { ...run, heard: run.heard + r.heard, songs: run.songs + (r.counted ? 1 : 0) };
    if (run.heard > sitting.heard) sitting = run;
    until = r.wall - r.heard > 600_000 ? -Infinity : r.t0 + r.wall;
  }

  /* ---- the race of the top five ---- */
  const inMonth = monthRows.map((list) => {
    const m = new Map<string, number>();
    for (const r of list) for (const a of new Set(songOf(r.trackKey).artists.map(artistKey))) m.set(a, (m.get(a) ?? 0) + r.heard);
    return m;
  });
  const five = artists.slice(0, 5).map((a) => a.name);
  const raceMonths = inMonth.flatMap((m, i) => (five.some((n) => m.get(artistKey(n))) ? [i] : []));
  const race = {
    months: raceMonths,
    lines: five.map((name) => ({
      name,
      places: raceMonths.map((i) => {
        const mine = inMonth[i].get(artistKey(name));
        return mine ? 1 + five.filter((o) => o !== name && (inMonth[i].get(artistKey(o)) ?? 0) > mine).length : null;
      }),
    })),
  };

  /* ---- before this year ---- */
  const before = all.filter((r) => yearOf(r) < q.year && r.heard > 0);
  const oldSongs = new Set(before.map((r) => r.trackKey)), oldArtists = new Set([...oldSongs].flatMap((k) => songOf(k).artists.map(artistKey)));
  const isNew = songs.filter((s) => s.plays && !oldSongs.has(s.k));
  const fresh = before.length ? { songs: isNew.length, artists: artists.filter((a) => a.plays && !oldArtists.has(artistKey(a.name))).length, share: isNew.reduce((n, s) => n + s.heard, 0) / heard, top: isNew[0] ?? null } : null;
  const lastHeard = new Map<string, number>(), gap = new Map<string, number>();
  for (const r of all) {
    if (!r.counted) continue;
    const was = lastHeard.get(r.trackKey);
    if (was !== undefined && yearOf(r) === q.year) gap.set(r.trackKey, Math.max(gap.get(r.trackKey) ?? 0, Math.floor((r.t0 - was) / DAY)));
    lastHeard.set(r.trackKey, r.t0);
  }
  const comebacks = [...gap].filter(([, d]) => d >= 60).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, gapDays]) => ({ song: songMap.get(k)!, gapDays }));

  /* ---- habits ---- */
  const share = (f: (r: PlayRow) => number) => rows.reduce((n, r) => n + f(r), 0) / heard;
  const src = new Map<SourceKind, number>();
  for (const r of rows) src.set(r.src, (src.get(r.src) ?? 0) + r.heard);
  const plays = rows.filter((r) => r.counted).length, skipped = rows.filter((r) => r.skip).length;
  const how = { sources: [...src].map(([kind, h]) => ({ kind, heard: h })).sort(longest), shuffle: share((r) => (r.shuffle ? r.heard : 0)), background: share((r) => r.bg), phone: share((r) => (r.device === 'desktop' ? 0 : r.heard)), together: rows.reduce((n, r) => n + (r.inSession ? r.heard : 0), 0) };
  const skipShare = skipped / rows.length;

  const liked = new Set(q.events.filter((e) => e.type === 'like' && e.a && new Date(e.t).getFullYear() === q.year && q.likes.has(e.a)).map((e) => e.a!));
  const everPlayed = new Set(all.filter((r) => r.counted).map((r) => r.trackKey)), size = have.size;
  const prev = all.filter((r) => yearOf(r) === q.year - 1), prevHeard = prev.reduce((n, r) => n + r.heard, 0);

  const axes = [
    { left: 'Old friends', right: 'New songs', at: Math.min(1, songs.filter((s) => s.plays).length / Math.max(1, plays)) },
    { left: 'A few artists', right: 'Many artists', at: artists.length ? 1 - artists.slice(0, 5).reduce((n, a) => n + a.heard, 0) / Math.max(1, artists.reduce((n, a) => n + a.heard, 0)) : 0.5 },
    { left: 'Lets it play', right: 'Skips', at: Math.min(1, skipShare * 2) },
    { left: 'In order', right: 'Shuffled', at: how.shuffle },
  ];
  return {
    year: q.year,
    soFar: +q.today.slice(0, 4) === q.year && q.today.slice(5) !== '12-31',
    since: !before.length && days[0] && days[0].slice(5, 7) !== '01' ? days[0] : null,
    heard, plays, days: days.length, songs, artists, albums, genres,
    decades: [...dec].map(([decade, h]) => ({ decade, heard: h })).sort((a, b) => a.decade - b.decade),
    week, hours, byDay,
    bestDay: { day: bd, heard: bh, song: topIn(rows.filter((r) => dayOf(r) === bd)) },
    streak, sitting,
    months: monthRows.map((list) => ({ heard: list.reduce((n, r) => n + r.heard, 0), top: topIn(list) })),
    race,
    skips: { n: skipped, share: skipShare, most: [...songs].filter((s) => s.skips > 1).sort((a, b) => b.skips - a.skips)[0] ?? null },
    fresh, comebacks, how,
    likes: { added: liked.size, top: songs.find((s) => s.plays && q.likes.has(s.k)) ?? null, silent: [...q.likes].filter((k) => have.has(k) && !songMap.has(k)).length },
    library: { size, played: [...have.keys()].filter((k) => songMap.get(k)?.plays).length, never: [...have.keys()].filter((k) => !everPlayed.has(k)).length },
    type: plays >= 20 ? listenerType(axes) : null,
    last: prevHeard >= 60_000 ? { year: q.year - 1, heard: prevHeard, plays: prev.filter((r) => r.counted).length, songs: new Set(prev.filter((r) => r.counted).map((r) => r.trackKey)).size, days: new Set(prev.map(dayOf)).size } : null,
  };
}

const FIRST = { '00': 'Devoted', '01': 'Easygoing', '10': 'Curious', '11': 'Wandering' } as const;
const SECOND = { '00': 'Storyteller', '01': 'Daydreamer', '10': 'Director', '11': 'Treasure Hunter' } as const;
const FIRST_LINE = { '00': 'You found your people and you stay with them.', '01': 'Known songs, from all over the place.', '10': 'A few artists, and you want to hear all of it.', '11': 'Always the next song, from anyone at all.' } as const;
const SECOND_LINE = { '00': 'You let a record tell its story from start to end.', '01': 'You let the next song surprise you, and you let it finish.', '10': 'You know what comes next, and you cut to the good part.', '11': 'You shuffle, you dig, you keep the gold.' } as const;
export function listenerType(axes: { left: string; right: string; at: number }[]): NonNullable<Recap['type']> {
  const [fresh, wide, skip, shuffle] = axes.map((a) => (a.at > 0.5 ? '1' : '0'));
  const one = `${fresh}${wide}` as keyof typeof FIRST, two = `${skip}${shuffle}` as keyof typeof SECOND;
  return { name: `The ${FIRST[one]} ${SECOND[two]}`, line: `${FIRST_LINE[one]} ${SECOND_LINE[two]}`, axes };
}
