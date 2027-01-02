import { HEARD_MS, SLOT_S, type Note, type NoteGame, type NotePerson } from './note';

export const MAX = { people: 50, songs: 500, moments: 400, games: 50, name: 40, title: 200 };
/** A look counts for at most this long: a page that slept does not make up time. */
const STEP = 2000;
/** The session's song arrives a moment after the person. */
const FIRST_MS = 5000;
/** s: another device takes over the song at about the place where it was. */
const AWAY_S = 8;

export type Seen = {
  people: readonly { id: string; name: string }[];
  line: { sid: string; k: string; t: string; a: string; ms: number; by: string; byName: string; playing: boolean; pos: number; /** s where it gives way, in Catchy mode. */ out?: number; /** Its place in the session's queue. */ at?: number } | null;
};
export const newNote = (code: string, role: Note['role'], me: string, now: number): Note => ({ v: 1, id: `${code}:${now.toString(36)}`, code, role, me, from: now, until: now, together: 0, gaps: 0, people: [], songs: [], more: 0, talk: 0, voice: 0, moments: [], games: [] });

/** Back with a new id: this person is still the same one. */
export function sameMe(n: Note, me: string): Note {
  const id = (x: string) => (x === n.me ? me : x);
  return { ...n, me, people: n.people.map((p) => ({ ...p, id: id(p.id) })), songs: n.songs.map((s) => ({ ...s, by: id(s.by) })) };
}

function personOf(n: Note, id: string, name: string, now: number): NotePerson | undefined {
  let p = n.people.find((x) => x.id === id);
  if (!p && n.people.length < MAX.people) n.people.push((p = { id, name: '', here: 0, at: now, to: now }));
  if (p && name) p.name = name.trim().slice(0, MAX.name);
  return p;
}

/** Writes into the note: one look about every second. */
export function createWriter(n: Note) {
  let before: number | null = null, start = 0, end = Infinity;
  /** Where the running play is not counted: there was no more room. */
  let over: string | null = null;
  /** Came when the music was under way? Open until the first song is seen; one that begins later began with this person. */
  let asked: number | null = n.role === 'guest' && !n.songs.length ? n.from : null;
  /** The same song from another device that has it too: its id changes, the play does not. */
  const names = new Map<string, string>();
  const windows = new Map<string, Set<string>>();
  return {
    note: n,
    look(s: Seen, now: number) {
      const first = before === null, gone = first ? 0 : Math.max(0, now - before!), dt = Math.min(STEP, gone);
      if (gone > STEP * 2) n.gaps += gone - STEP;
      const since = (now - n.until) / 1000;
      if (first && asked !== null) asked = now;
      if (asked !== null && (s.line || now - asked > FIRST_MS)) {
        if (s.line && now - asked <= FIRST_MS && (s.line.pos > 30 || (s.line.at ?? 0) > 0)) n.late = true;
        asked = null;
      }
      before = now;
      n.until = Math.max(n.until, now);
      if (s.people.some((p) => p.id !== n.me)) n.together += dt;
      for (const x of s.people) {
        const p = personOf(n, x.id, x.name, now);
        if (p) (p.here += dt), (p.to = now);
      }
      let l = s.line;
      if (!l) return;
      let p = n.songs.at(-1);
      const k = l.k.slice(0, 500);
      if (!over && p && p.sid !== l.sid && p.k === k && l.pos > p.last - AWAY_S && l.pos < p.last + since + AWAY_S) names.set(l.sid, p.sid);
      if (p && p.k === k && names.get(l.sid) === p.sid) l = { ...l, sid: p.sid };
      const same = over === l.sid || (!over && p?.sid === l.sid);
      // (the same song again: back at its start after more than half of it)
      const again = same && !over && p!.last > Math.min(end, l.ms / 1000) / 2 && l.pos < p!.last - 8 && l.pos < start + 5;
      if (!same || again) {
        // (after a hole nobody knows how it ended)
        if (p && !first && !again && !over && gone <= STEP * 2 && p.played >= HEARD_MS && p.last < end - 8) p.cut = true;
        start = l.pos;
        over = null;
        personOf(n, l.by, l.byName, now);
        if (n.songs.length < MAX.songs) n.songs.push((p = { sid: l.sid, k, t: l.t.slice(0, MAX.title), a: l.a.slice(0, MAX.title), ms: l.ms, by: l.by, at: now, played: 0, last: l.pos }));
        else (n.more++), (over = l.sid);
      }
      end = l.out ?? (l.ms > 0 ? l.ms / 1000 : Infinity);
      if (over || !p) return;
      if (l.playing && !(!same || again)) p.played += dt;
      p.last = l.pos;
    },
    react(x: { sid: string; sec: number; from: string; what: string; n: number }) {
      const f = { ...x, sid: names.get(x.sid) ?? x.sid };
      const slot = Math.floor(f.sec / SLOT_S), key = `${f.sid} ${slot}`, by = n.songs.find((x) => x.sid === f.sid)?.by;
      let who = windows.get(key);
      if (!who) {
        windows.set(key, (who = new Set()));
        if (windows.size > 20) windows.delete(windows.keys().next().value!);
      }
      who.add(f.from);
      let m = n.moments.find((x) => x.sid === f.sid && x.slot === slot);
      if (!m) {
        // (full: the weakest goes)
        if (n.moments.length >= MAX.moments) n.moments.splice(n.moments.reduce((b, x, i, a) => (x.people * 1000 + x.n < a[b].people * 1000 + a[b].n ? i : b), 0), 1);
        n.moments.push((m = { sid: f.sid, slot, n: 0, people: 0, others: 0, kinds: {} }));
      }
      m.n += f.n;
      m.people = Math.max(m.people, who.size);
      m.others = Math.max(m.others, [...who].filter((x) => x !== by).length);
      m.kinds[f.what] = (m.kinds[f.what] ?? 0) + f.n;
    },
    voice: (secs: number) => void (n.voice = Math.max(n.voice, secs)),
    game: (g: NoteGame) => void (n.games.length < MAX.games && n.games.push(g)),
  };
}
