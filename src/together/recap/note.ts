/**
 * The notebook of one session on this device (M24): what the recap is made of. Every device writes its own from what it
 * sees anyway; nothing of it is sent. Numbers, names and song titles only: no word of the chat, no voice, no cover.
 */
export type NotePerson = { id: string; name: string; /** ms here together with this device. */ here: number; at: number; to: number };
export type NotePlay = { sid: string; k: string; t: string; a: string; ms: number; by: string; at: number; /** ms it played. */ played: number; /** s in the song, last seen. */ last: number; /** It made way for the next one. */ cut?: true };
/** Reactions in five seconds of a song, added up. Who sent them is never written down. */
export type NoteMoment = { sid: string; slot: number; n: number; /** different people */ people: number; /** of those, without the one who added the song */ others: number; kinds: Record<string, number> };
export type NoteGame = { game: string; name: string; at: number; table: { who: string; name: string; points: string }[]; line?: string };
export type Note = {
  v: 1;
  id: string;
  code: string;
  role: 'host' | 'guest';
  me: string;
  from: number;
  until: number;
  /** ms with somebody else here. */
  together: number;
  /** ms this page was asleep. */
  gaps: number;
  /** It came when the music was under way. */
  late?: true;
  people: NotePerson[];
  songs: NotePlay[];
  /** Plays that no longer fitted. */
  more: number;
  talk: number;
  /** s */
  voice: number;
  moments: NoteMoment[];
  games: NoteGame[];
};

export const SLOT_S = 5;
/** Under this a song was only passed by. */
export const HEARD_MS = 5000;

/** Is there something to tell? Three songs of half a minute, ten minutes together, and somebody else. */
export const worth = (n: Note) => n.songs.filter((s) => s.played >= 30_000).length >= 3 && n.together >= 600_000 && n.people.some((p) => p.id !== n.me && p.here > 0);
