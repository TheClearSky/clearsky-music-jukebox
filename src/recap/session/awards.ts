import type { NoteMoment, NotePerson, NotePlay } from '@/together/recap/note';

/**
 * One award for everybody who was there for a third of the time: nobody is left out, nobody is last (M24). Each says
 * something good; nothing is ever said about skips, silence, few songs or leaving early.
 */
export type Award = { id: 'open' | 'lit' | 'dig' | 'long' | 'close' | 'taste' | 'ears'; name: string; who: string; why: string };
const LIT = 3, DIG = 3;

export function awardsOf(people: readonly NotePerson[], songs: readonly NotePlay[], moments: readonly NoteMoment[], all: number, late = false): Award[] {
  const left = new Set(people.filter((p) => p.here >= all / 3).map((p) => p.id)), out: Award[] = [];
  const of = (id: string) => songs.filter((s) => s.by === id);
  // (a tie goes to whoever added a song first)
  const first = (id: string) => { const i = songs.findIndex((s) => s.by === id); return i < 0 ? Infinity : i; };
  const give = (id: Award['id'], name: string, why: (n: number, who: string) => string, worth: (who: string) => number, least = 1) => {
    const [best] = [...left].map((who) => ({ who, n: worth(who) })).filter((x) => x.n >= least).sort((a, b) => b.n - a.n || first(a.who) - first(b.who));
    if (best) left.delete(best.who), out.push({ id, name, who: best.who, why: why(best.n, best.who) });
  };
  const longest = [...songs].sort((a, b) => b.ms - a.ms)[0];
  const love = (who: string) => moments.filter((m) => songs.find((s) => s.sid === m.sid)?.by === who).reduce((n, m) => n + m.others, 0);
  give('open', 'Opening act', () => (late ? `“${songs[0].t}” was the first song you heard together` : `“${songs[0].t}” started it all`), (who) => +(songs[0]?.by === who));
  give('lit', 'Lit up the room', () => 'Their songs got the most reactions', love, LIT);
  give('dig', 'Crate digger', (n) => `Songs by ${n} different artists`, (who) => new Set(of(who).map((s) => s.a.toLowerCase()).filter((a) => a)).size, DIG);
  give('long', 'The long road', () => `Brought the longest song, “${longest.t}”`, (who) => +(longest?.by === who));
  give('close', 'Last dance', () => `“${songs.at(-1)!.t}” was the last song`, (who) => +(songs.at(-1)?.by === who));
  for (const who of [...left]) {
    const all = of(who), mine = all[0], more = new Set(all.map((s) => s.k)).size > 1;
    out.push(mine ? { id: 'taste', name: 'Good taste', who, why: `For “${mine.t}”${more ? ', and more' : ''}` } : { id: 'ears', name: 'Best audience', who, why: 'Every song needs someone who listens' });
  }
  return out;
}
