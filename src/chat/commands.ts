import { EFFECT_PRESETS } from './effects';
import { SECTIONS } from './schema';
import { FEEL_NAMES } from './tune';
import { ADD_IDS, SCENE_NAMES } from './wire';
import { EFFECTS } from '@/player/graph/effects';

/**
 * The typed commands, in one list: the menu that opens with "/", /help and the tests read it (parseCommand in quick.ts
 * runs them). `needs`: nothing happens without a word after it. `values`: what can be suggested there.
 */
export const GROUPS = ['Play', 'In the song', 'Sound', 'Look and find', 'Playlists', 'Screen', 'Chat'] as const;
export type ValueKind = 'music' | 'song' | 'playlist' | 'seek' | 'panel' | 'effect' | 'filters' | 'topic';
export type Command = { cmd: string; group: (typeof GROUPS)[number]; arg?: string; does: string; needs?: boolean; values?: ValueKind; also?: string[] };
export const COMMANDS: Command[] = [
  { cmd: 'play', group: 'Play', arg: '<song, artist, playlist or mood>', does: 'Play now', needs: true, values: 'music', also: ['p'] },
  { cmd: 'next', group: 'Play', arg: '<…>', does: 'Play after this song', needs: true, values: 'music', also: ['n'] },
  { cmd: 'queue', group: 'Play', arg: '<…>', does: 'Add to the end of the queue', needs: true, values: 'music', also: ['add'] },
  { cmd: 'replace', group: 'Play', arg: '<…>', does: 'Replace what is coming up', needs: true, values: 'music' },
  { cmd: 'radio', group: 'Play', arg: '[song]', does: 'Endless songs like this one, or like the song you name', values: 'song' },
  { cmd: 'skip', group: 'Play', does: 'The next song' },
  { cmd: 'prev', group: 'Play', does: 'The song before', also: ['back'] },
  { cmd: 'pause', group: 'Play', does: 'Pause', also: ['stop'] },
  { cmd: 'resume', group: 'Play', does: 'Play on' },
  { cmd: 'seek', group: 'In the song', arg: '<1:30, +30, -10, chorus, next>', does: 'Jump to a time or a part', needs: true, values: 'seek', also: ['go'] },
  { cmd: 'effect', group: 'Sound', arg: '<preset, feel, place or effect>', does: 'Change the sound (Undo for 10 s)', needs: true, values: 'effect', also: ['fx', 'sound'] },
  { cmd: 'mute', group: 'Sound', does: 'Silence' },
  { cmd: 'unmute', group: 'Sound', does: 'Sound again' },
  { cmd: 'now', group: 'Look and find', does: 'What is playing, and what is next' },
  { cmd: 'find', group: 'Look and find', arg: '<words>', does: 'Search your songs', needs: true, also: ['search'] },
  { cmd: 'like', group: 'Look and find', arg: '[song]', does: 'Songs that sound like this one, or like the song you name', values: 'song', also: ['similar'] },
  { cmd: 'filters', group: 'Look and find', arg: '[name]', does: 'Your saved filters: list them, or apply one', values: 'filters', also: ['preset'] },
  { cmd: 'playlists', group: 'Playlists', does: 'List your playlists' },
  { cmd: 'open', group: 'Playlists', arg: '<playlist>', does: 'Open one on screen', needs: true, values: 'playlist' },
  { cmd: 'make', group: 'Playlists', arg: '<…>', does: 'A temporary playlist', needs: true, values: 'music', also: ['temp'] },
  { cmd: 'save', group: 'Playlists', arg: '[name]', does: 'Keep the temporary playlist' },
  { cmd: 'show', group: 'Screen', arg: '<lyrics, queue, sound…>', does: 'Open a part of the screen', needs: true, values: 'panel' },
  { cmd: 'hide', group: 'Screen', arg: '<lyrics, queue, sound…>', does: 'Close it', needs: true, values: 'panel' },
  { cmd: 'close', group: 'Screen', does: 'Close everything that is open' },
  { cmd: 'help', group: 'Chat', arg: '[topic]', does: 'What you can ask, and every option', values: 'topic', also: ['h'] },
  { cmd: 'undo', group: 'Chat', does: 'Take the last change back (within 10 s)' },
  { cmd: 'clear', group: 'Chat', does: 'Empty this conversation' },
];
export const findCommand = (word: string) => COMMANDS.find((c) => c.cmd === word || c.also?.includes(word));

/** One line of the menu. `text` goes into the box; `run`: it is complete, Enter sends it. */
export type Suggestion = { id: string; label: string; hint: string; text: string; run: boolean };
/** `lead`: the first line is chosen already, so Enter takes it (not where any words may follow: there Enter sends them). */
export type Suggestions = { items: Suggestion[]; lead: boolean; head: string };
export type SuggestSource = { playlists: () => string[]; filters: () => string[]; songs: (q: string) => { title: string; artist: string }[]; topics: () => [string, string][] };

const PANEL_VALUES: [string, string][] = [['lyrics', 'The words'], ['queue', 'What comes next'], ['sound', 'Presets, equalizer, sliders'], ['now playing', 'The full-screen player'], ['playlists', 'The Playlists tab'], ['sections', 'Song parts on the seek bar']];
const SEEK_VALUES: [string, string][] = [['next', 'The next section'], ['previous', 'The section before'], ['restart', 'This section again'], ...SECTIONS.map((s): [string, string] => [s, 'That part of the song']), ['+30', '30 seconds ahead'], ['-10', '10 seconds back'], ['0:00', 'The start']];
const MOOD_VALUES = ['chill', 'party', 'romantic', 'sad', 'gym', 'anime', 'acoustic'];
const MAX = 120;

function effectValues(): [string, string][] {
  return [
    ...EFFECT_PRESETS.map((p): [string, string] => [p.name.toLowerCase(), 'Preset']),
    ...FEEL_NAMES.map((f): [string, string] => [f, 'Feel']),
    ...SCENE_NAMES.map((s): [string, string] => [s, 'Place or character']),
    ...ADD_IDS.map((id): [string, string] => [`add ${EFFECTS[id].name.toLowerCase()}`, 'Single effect']),
    ...['more bass', 'less bass', 'more vocals', 'less treble', 'reverb 40', 'echo 30', 'pan left', 'speed 90%', 'pitch +2', 'auto pan on'].map((x): [string, string] => [x, 'Slider']),
    ['off', 'The original sound'], ['on', 'Your effects again'], ['reset', 'Everything to Flat'],
  ];
}
const score = (name: string, q: string) => (!q ? 1 : name === q ? 4 : name.startsWith(q) ? 3 : name.split(/[\s+-]/).some((w) => w.startsWith(q)) ? 2 : name.includes(q) ? 1 : 0);
/** Best first, the list's own order between equals; a name comes once. */
function pick(values: [string, string][], q: string): [string, string][] {
  const seen = new Set<string>();
  return values
    .map((v, i) => ({ v, i, s: score(v[0].toLowerCase(), q) }))
    .filter((x) => x.s && !seen.has(x.v[0].toLowerCase()) && seen.add(x.v[0].toLowerCase()))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.v)
    .slice(0, MAX);
}

/** What the menu shows for this text; null = no menu. */
export function suggest(text: string, src: SuggestSource): Suggestions | null {
  const m = /^\/(\S*)(\s+)?(.*)$/s.exec(text);
  if (!m) return null;
  const word = m[1].toLowerCase(), rest = m[3];
  if (m[2] === undefined) {
    // (by name first, then by what it does: "/lyr" finds /show)
    const rank = (c: Command) => (score(c.cmd, word) >= 3 ? 4 : c.also?.some((a) => a.startsWith(word)) ? 3 : word.length > 2 && `${c.does} ${c.arg ?? ''}`.toLowerCase().includes(word) ? 1 : 0);
    const items = (word ? COMMANDS.map((c, i) => ({ c, i, r: rank(c) })).filter((x) => x.r).sort((a, b) => b.r - a.r || a.i - b.i).map((x) => x.c) : COMMANDS).map((c): Suggestion => ({ id: c.cmd, label: `/${c.cmd}${c.arg ? ` ${c.arg}` : ''}`, hint: c.does, text: `/${c.cmd}${c.arg ? ' ' : ''}`, run: !c.needs && !c.arg }));
    return items.length ? { items, lead: true, head: word ? 'Commands' : 'Commands: type to narrow, or choose one' } : null;
  }
  const c = findCommand(word);
  if (!c?.values) return null;
  const q = rest.trim().toLowerCase();
  const own = (xs: string[], hint: string) => xs.map((x): [string, string] => [x, hint]);
  const songs = (): [string, string][] => (q.length < 2 ? [] : src.songs(q).slice(0, 8).map((s) => [`${s.title} by ${s.artist}`, 'Song']));
  const values: Record<ValueKind, () => [string, string][]> = {
    music: () => [...pick([...own(src.playlists(), 'Playlist'), ['liked songs', 'Playlist'], ...own(MOOD_VALUES, 'Mood')], q), ...songs()],
    song: () => [...pick([['this', 'The song that is playing']], q), ...songs()],
    playlist: () => pick([...own(src.playlists(), 'Playlist'), ['liked songs', 'Playlist']], q),
    seek: () => pick(SEEK_VALUES, q),
    panel: () => pick(PANEL_VALUES, q),
    effect: () => pick(effectValues(), q),
    filters: () => pick(own(src.filters(), 'Saved filters'), q),
    topic: () => pick(src.topics(), q),
  };
  const got = values[c.values]().slice(0, MAX);
  // Everything is typed out already: nothing to choose.
  if (!got.length || (got.length === 1 && got[0][0].toLowerCase() === q)) return null;
  const free = c.values === 'music' || c.values === 'song' || !c.needs;
  return { items: got.map(([v, hint]) => ({ id: `${c.cmd} ${v}`, label: v, hint, text: `/${c.cmd} ${v}`, run: true })), lead: !free && !!q && !/^[\d+-]/.test(q), head: `/${c.cmd}: ${c.does.toLowerCase()}` };
}
