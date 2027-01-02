import { HEARD_MS, SLOT_S, type Note, type NoteGame, type NotePerson, type NotePlay } from '@/together/recap/note';
import { awardsOf, type Award } from './awards';

/** What the cards say, worked out from the notebook (pure). */
export type Moment = { song: NotePlay; sec: number; kinds: [string, number][]; n: number };
export type SessionRecap = {
  note: Note;
  /** In order of arrival, each person once; this device's own is "You". */
  people: NotePerson[];
  others: string[];
  songs: NotePlay[];
  brought: { name: string; n: number }[];
  /** Most heard. Null: nobody knows who sings any of it. */
  artist: { name: string; ms: number } | null;
  longest: NotePlay | null;
  again: number;
  cut: number;
  moments: Moment[];
  games: NoteGame[];
  awards: Award[];
  nameOf: (id: string) => string;
};

/** Somebody who came back got a new id: the same name, never there at the same time. */
function onePerson(n: Note): { people: NotePerson[]; id: (id: string) => string } {
  const people: NotePerson[] = [], to = new Map<string, string>();
  for (const p of [...n.people].sort((a, b) => a.at - b.at)) {
    const was = p.id !== n.me && p.name && people.find((x) => x.id !== n.me && x.name === p.name && (x.to <= p.at || !x.here || !p.here));
    if (was) (was.here += p.here), (was.to = Math.max(was.to, p.to)), to.set(p.id, was.id);
    else people.push({ ...p });
  }
  return { people, id: (id) => to.get(id) ?? id };
}

/** What the library calls a song without a tag (library/tagsToTrack.ts): no artist at all. */
const UNKNOWN = /^\s*unknown artist\s*$/i;

export function buildSession(note: Note): SessionRecap {
  const { people, id } = onePerson(note);
  const songs = note.songs.filter((s) => s.played >= HEARD_MS).map((s) => ({ ...s, a: UNKNOWN.test(s.a) ? '' : s.a, by: id(s.by) }));
  const nameOf = (who: string) => (who === note.me ? 'You' : people.find((p) => p.id === id(who))?.name || 'Someone');
  const all = Math.max(...people.map((p) => p.here), 1);
  const ms = new Map<string, number>(), plays = new Map<string, number>();
  for (const s of songs) ms.set(s.a, (ms.get(s.a) ?? 0) + s.played), plays.set(s.k, (plays.get(s.k) ?? 0) + 1);
  const [artist] = [...ms].filter(([a]) => a).sort((a, b) => b[1] - a[1]);
  // (two people in the room can never be two different people on a song that one of them brought)
  const pair = people.filter((p) => p.here > 0).length <= 2;
  const loved = note.moments.filter((m) => m.people >= 2 || (pair && m.n >= 3)).sort((a, b) => b.people - a.people || b.n - a.n);
  const moments: Moment[] = [];
  for (const m of loved) {
    const song = songs.find((s) => s.sid === m.sid);
    // (the five seconds next to it are the same moment)
    if (!song || moments.some((x) => x.song.sid === m.sid && Math.abs(x.sec - m.slot * SLOT_S) <= SLOT_S * 2)) continue;
    moments.push({ song, sec: m.slot * SLOT_S, kinds: Object.entries(m.kinds).sort((a, b) => b[1] - a[1]), n: m.n });
    if (moments.length === 3) break;
  }
  return {
    note, people, songs, moments, nameOf,
    others: people.filter((p) => p.id !== note.me && p.here > 0).map((p) => p.name || 'Someone'),
    brought: people.map((p) => ({ name: nameOf(p.id), n: new Set(songs.filter((s) => s.by === p.id).map((s) => s.k)).size })).filter((x) => x.n),
    artist: artist ? { name: artist[0], ms: artist[1] } : null,
    longest: [...songs].sort((a, b) => b.ms - a.ms)[0] ?? null,
    again: [...plays.values()].filter((n) => n > 1).length,
    cut: note.songs.filter((s) => s.cut).length,
    games: note.games,
    awards: awardsOf(people, songs, note.moments, all, note.late),
  };
}

const PARTS = [[5, 'A night'], [12, 'A morning'], [17, 'An afternoon'], [22, 'An evening'], [24, 'A night']] as const;
export const listed = (names: readonly string[], most = 3) => {
  const n = names.length > most ? [...names.slice(0, most - 1), `${names.length - most + 1} others`] : [...names];
  return n.length < 2 ? (n[0] ?? '') : `${n.slice(0, -1).join(', ')} and ${n.at(-1)}`;
};
/** "An evening with Mia and Jo", by the hour in the middle of it. */
export function titleOf(r: Pick<SessionRecap, 'note' | 'others'>, names = true): string {
  const h = new Date((r.note.from + r.note.until) / 2).getHours(), part = PARTS.find(([to]) => h < to)![1];
  return names && r.others.length ? `${part} with ${listed(r.others)}` : `${part} together`;
}
export const dateOf = (t: number) => new Date(t).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
