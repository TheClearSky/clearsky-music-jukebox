import { KICK, sheet, TITLE, UI } from '../picture';
import { many, time } from '../words';
import { dateOf, titleOf, type SessionRecap } from './build';

/** The session on one picture. `names`: of the others; they never agreed to be in it, so they are left out until asked for. */
export async function sessionPicture(r: SessionRecap, names: boolean, coverOf: (k: string) => string | null): Promise<Blob> {
  const p = await sheet(), { say } = p;
  // (whoever gets the picture would read "You" as being about them: here its maker has a name too)
  const own = r.people.find((x) => x.id === r.note.me)?.name || 'Someone', nameOf = (id: string) => (id === r.note.me ? own : r.nameOf(id));
  const heads = r.others.length + 1, title = titleOf(names && r.others.length ? { note: r.note, others: [own, ...r.others] } : r, names);
  say('LISTENED TOGETHER', 130, 190, `800 38px ${KICK}`);
  // (two lines at most, cut where a word ends)
  const words = title.split(' ');
  let one = '';
  while (words.length && `${one} ${words[0]}`.length <= 21) one = `${one} ${words.shift()}`.trim();
  if (!one) one = words.shift()!;
  say(one, 126, 290, `800 68px ${TITLE}`);
  if (words.length) say(words.join(' '), 126, 375, `800 68px ${TITLE}`);
  say(dateOf(r.note.from), 130, words.length || one !== title ? 450 : 370, `600 36px ${UI}`);
  p.rule(490, 4);
  p.rule(500);
  say(time(r.note.together), 130, 620, `800 88px ${TITLE}`, 520);
  say('of music together', 130, 675, `600 34px ${UI}`, 520);
  say(many(r.songs.length, 'song'), 700, 600, `700 42px ${UI}`, 250);
  say(many(heads, 'person', 'people'), 700, 660, `700 42px ${UI}`, 250);
  const seen = new Set<string>(), songs = r.songs.filter((s) => !seen.has(s.k) && seen.add(s.k));
  const line = (s: (typeof songs)[number]) => [s.t, s.a, names ? nameOf(s.by) : ''].filter(Boolean).join(' · ');
  const art = [...new Set(songs.map((s) => coverOf(s.k)).filter((c) => c))].slice(0, 4);
  for (const [i, c] of art.entries()) await p.cover(c, 130 + i * 210, 720, 190);
  const top = art.length ? 990 : 790, room = art.length ? 7 : 10;
  p.list(songs.length > room ? `THE FIRST ${room} SONGS` : 'THE SONGS', songs.slice(0, room).map(line), top);
  p.rule(1510);
  let y = 1570;
  const loved = r.moments[0];
  if (loved) say(`Most loved: “${loved.song.t}”`, 130, y, `700 38px ${UI}`), (y += 60);
  if (r.artist) say(`Most of all: ${r.artist.name}`, 130, y, `600 36px ${UI}`), (y += 58);
  if (names) for (const a of r.awards.slice(0, loved ? 2 : 3)) say(`${a.name}: ${nameOf(a.who)}`, 130, y, `600 36px ${UI}`), (y += 56);
  return p.done();
}
