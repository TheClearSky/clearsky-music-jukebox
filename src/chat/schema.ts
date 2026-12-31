import { z } from 'zod';
import { FEEL_NAMES, feelsIn, KNOB_NAMES, knobsIn, slides, type Knob, type Tune } from './tune';
import { ADD_IDS, effectsIn, SCENE_NAMES, scenesIn, wires } from './wire';

/**
 * M8 WP2: the chat's tools. One zod schema per tool (what the model or a typed command must send) and one JSON schema
 * per tool (what the model is shown). Three kinds:
 *   read      run at once, never change playback (nowPlaying, searchLibrary, listPlaylists, similarTo, openPlaylist)
 *   data      run at once, add data but never change playback (makePlaylist = a temporary playlist, savePlaylist)
 *   playback  change what plays: they go through the approval gate (playNow, queueNext, replaceQueue, seek,
 *             startRadio, control next/previous). Pause and resume are `control` too but do not change the queue or
 *             the song, so they run at once.
 *   ui        the screen only (panel: lyrics, queue, sound, now playing, playlists tab, song sections; "close
 *             everything"): run at once, nothing in the music changes, nothing to undo
 *   sound     the Sound panel's effects (setEffect: a preset, effects on/off, reset to Flat) and mute/unmute (mute):
 *             run at once WITHOUT approval (the song and the queue stay), but undoable for 10 s like a playback change
 *
 * "What to play" is a Target: one of song / artist / playlist / mood / like (songs like a song). `query` is the loose
 * form typed commands use ("/next gym"): the resolver tries playlist, artist, song, then mood. Words like "this" or
 * "current" in `like`/`song` mean the playing song.
 */

const text = (max = 120) => z.string().trim().min(1).max(max);

export const TargetFields = {
  song: text().optional(),
  artist: text().optional(),
  playlist: text().optional(),
  mood: text().optional(),
  like: text().optional(),
  query: text().optional(),
};
const hasTarget = (t: Record<string, unknown>) => ['song', 'artist', 'playlist', 'mood', 'like', 'query'].some((k) => typeof t[k] === 'string' && t[k] !== '');
const target = <T extends z.ZodRawShape>(extra: T) =>
  z.object({ ...TargetFields, ...extra }).refine(hasTarget, { message: 'say what to play: a song, artist, playlist, mood or like' });

export const SECTIONS = ['intro', 'verse', 'prechorus', 'chorus', 'instrumental', 'bridge', 'build', 'drop', 'outro', 'hook'] as const;
/** Moving by song section (M9 sections): the start of the next one, of the one before, or of the one playing. */
export const SECTION_STEPS = ['next', 'previous', 'restart'] as const;

/** What `panel` opens or closes. `all` (close only) = every popover; `sections` = song sections on the seek bar. */
export const PANELS = ['lyrics', 'queue', 'sound', 'nowPlaying', 'playlists', 'sections', 'all'] as const;
export type Panel = (typeof PANELS)[number];

/** Booleans the model may send as strings ("false") are accepted. */
const bool = () => z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean());

/** Numbers the model may send as strings ("90") are accepted. */
const num = (min: number, max: number) => z.preprocess((v) => (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v), z.number().finite().min(min).max(max));

/** Words, as a text or (from the model, or this app's own rules) a list. */
const words = (max: number) => z.preprocess((v) => (Array.isArray(v) ? v.join(', ') : v), text(max));

/** The model names feels and scenes in one list ("underwater, slow"); the scenes go their own way. */
function placesApart(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const { feel, scene, ...rest } = raw as Record<string, unknown>;
  const said = [feel, scene].flat().filter((x): x is string => typeof x === 'string').join(', ');
  const { found, rest: other } = scenesIn(said);
  return { ...rest, ...(found.length ? { scene: found.slice(0, 3) } : {}), ...(feelsIn(other).feels.length || (said && !found.length) ? { feel: other.trim() } : {}) };
}

export const ToolArgs = {
  nowPlaying: z.object({}).passthrough(),
  searchLibrary: z.object({ query: text() }),
  listPlaylists: z.object({}).passthrough(),
  similarTo: z.object({ song: text().optional() }),
  openPlaylist: z.object({ playlist: text() }),
  makePlaylist: z.object({ name: text(60).optional(), ...TargetFields }).refine(hasTarget, { message: 'say which songs go in the playlist' }),
  /** M11 WP1: `from` = save the queue instead of the last temporary playlist: 'queue' (the rest of it: the playing song
   * and everything after it) or 'session' (everything played this listening session, then the rest of the queue). */
  savePlaylist: z.object({ name: text(60).optional(), from: z.enum(['queue', 'session']).optional() }),
  playNow: target({}),
  queueNext: target({ at: z.enum(['next', 'end']).default('next') }),
  replaceQueue: target({}),
  seek: z
    .object({ seconds: num(0, 24 * 3600).optional(), by: num(-3600, 3600).optional(), section: z.enum(SECTIONS).optional(), step: z.enum(SECTION_STEPS).optional() })
    .refine((a) => a.seconds !== undefined || a.by !== undefined || a.section !== undefined || a.step !== undefined, { message: 'say where to seek: seconds, by, section or step' }),
  startRadio: z.object({ song: text().optional() }),
  control: z.object({ action: z.enum(['next', 'previous', 'pause', 'resume']) }),
  panel: z
    .object({ panel: z.enum(PANELS), action: z.enum(['open', 'close', 'toggle']).default('open') })
    // "all" only closes (a model that says open/toggle for it still means "close everything").
    .transform((a) => (a.panel === 'all' ? { ...a, action: 'close' as const } : a)),
  setEffect: z
    .object({ preset: text(40).optional(), on: bool().optional() })
    .refine((a) => a.preset !== undefined || a.on !== undefined, { message: 'say which preset, or on: true/false' }),
  /** The Sound sliders (tune.ts): ready-made feels, one slider to a value, or a step more / less. */
  tuneSound: z.preprocess(placesApart, z
    .object({
      /** Advanced Effects (wire.ts): whole scenes, and single effects added, removed or made weaker. */
      scene: z.array(z.enum(SCENE_NAMES)).max(3).optional(),
      add: words(80).transform((v) => effectsIn(v).found).optional(),
      remove: words(80).transform((v) => effectsIn(v).found).optional(),
      ease: words(80).transform((v) => effectsIn(v).found).optional(),
      feel: words(120).transform((v) => feelsIn(v).feels).optional(),
      more: words(80).transform(knobsIn).optional(),
      less: words(80).transform(knobsIn).optional(),
      amount: num(0.1, 8).optional(),
      autoPan: bool().optional(),
      lowcut: num(20, 2000).optional(),
      highcut: num(200, 20000).optional(),
      echoTime: num(0.05, 1).optional(),
      ...Object.fromEntries(KNOB_NAMES.map((k) => [k, num(-200, 200).optional()])) as Record<Knob, z.ZodOptional<z.ZodPreprocess<z.ZodNumber>>>,
    })
    .refine((a) => wires(a) || slides(a as Tune), { message: `say a feel (${FEEL_NAMES.join(', ')}), a place (${SCENE_NAMES.join(', ')}), an effect to add (${ADD_IDS.join(', ')}) or a slider (${KNOB_NAMES.join(', ')})` })),
  /** Mute (muted: true) or unmute the playback volume; the volume setting is kept. */
  mute: z.object({ muted: bool().default(true) }),
  /** M11 WP3: apply the user's saved filters (a filter preset) on the Songs screen; no `preset` = list them. */
  applyFilters: z.object({ preset: text(80).optional() }),
} as const;

export type ToolName = keyof typeof ToolArgs;
export const TOOL_NAMES = Object.keys(ToolArgs) as ToolName[];
export type ArgsOf<N extends ToolName> = z.infer<(typeof ToolArgs)[N]>;
export type ToolCall = { [N in ToolName]: { name: N; args: ArgsOf<N> } }[ToolName];

export type ToolKind = 'read' | 'data' | 'playback' | 'ui' | 'sound';
export const TOOL_KIND: Record<ToolName, ToolKind> = {
  nowPlaying: 'read', searchLibrary: 'read', listPlaylists: 'read', similarTo: 'read', openPlaylist: 'read',
  makePlaylist: 'data', savePlaylist: 'data',
  playNow: 'playback', queueNext: 'playback', replaceQueue: 'playback', seek: 'playback', startRadio: 'playback', control: 'playback',
  panel: 'ui', setEffect: 'sound', tuneSound: 'sound', mute: 'sound', applyFilters: 'ui',
};
/** Does this call change the song or the live queue (and so need approval while set to "ask")? */
export function changesPlayback(c: { name: string; args?: unknown }): boolean {
  if (!(c.name in TOOL_KIND)) return false;
  if (c.name === 'control') {
    const a = (c.args as { action?: string } | undefined)?.action;
    return a === 'next' || a === 'previous';
  }
  return TOOL_KIND[c.name as ToolName] === 'playback';
}

/** Validate one raw call (from the model or a command). Unknown tools and bad arguments come back as an error text. */
export function validateCall(raw: { name?: unknown; arguments?: unknown; args?: unknown }): { ok: true; call: ToolCall } | { ok: false; error: string } {
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!(name in ToolArgs)) return { ok: false, error: `unknown tool "${name || '?'}"` };
  let args = raw.arguments ?? raw.args ?? {};
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      return { ok: false, error: `arguments of ${name} are not JSON` };
    }
  }
  // Small models send empty strings and nulls for "not given": drop them before validating.
  if (args && typeof args === 'object') args = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== null && v !== ''));
  const r = ToolArgs[name as ToolName].safeParse(args);
  if (!r.success) return { ok: false, error: `${name}: ${r.error.issues.map((i) => `${i.path.join('.') || 'arguments'} ${i.message}`).join('; ')}` };
  return { ok: true, call: { name, args: r.data } as ToolCall };
}

/* ---------------- what the model is shown ---------------- */

const s = (description: string) => ({ type: 'string', description });
const TARGET_PROPS = {
  song: s('A song title (optionally "title by artist"). "this" = the playing song'),
  artist: s('An artist name'),
  playlist: s('A playlist name (also "liked" for liked songs)'),
  mood: s('A mood or style in the user’s words, e.g. "chill", "sad", "gym", "romantic", "lofi"'),
  like: s('Songs that sound like this song ("this" = the playing song)'),
};
const fn = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

/** JSON schemas in the OpenAI/Qwen tool format (the chat template prints them inside <tools>). */
export const MODEL_TOOLS = [
  fn('nowPlaying', 'Tell the user which song is playing and what comes next. Changes nothing.'),
  fn('searchLibrary', 'Find songs in the library and show them. Changes nothing.', { query: s('Words to search: title, artist or album') }, ['query']),
  fn('listPlaylists', 'Show the user’s playlists. Changes nothing.'),
  fn('similarTo', 'Show songs that sound like a song. Changes nothing.', { song: s('The song; leave out for the playing song') }),
  fn('openPlaylist', 'Open a playlist on screen (does not play it).', { playlist: s('Playlist name') }, ['playlist']),
  fn('makePlaylist', 'Make a temporary playlist (not played, not saved yet).', { name: s('A short name'), ...TARGET_PROPS }),
  fn('savePlaylist', 'Save the last temporary playlist as a real playlist, or (from) save the queue as a playlist.', {
    name: s('Name to save it under'),
    from: { type: 'string', enum: ['queue', 'session'], description: '"queue" = the playing song and everything after it; "session" = everything played this listening session plus the rest of the queue. Leave out for the temporary playlist' },
  }),
  fn('playNow', 'Play something now, replacing the current song.', TARGET_PROPS),
  fn('queueNext', 'Queue songs after the current song without stopping it. at "end" = add to the end of the queue.', {
    ...TARGET_PROPS,
    at: { type: 'string', enum: ['next', 'end'], description: '"next" (default) or "end"' },
  }),
  fn('replaceQueue', 'Replace everything that is coming up with these songs; the current song keeps playing.', TARGET_PROPS),
  fn('seek', 'Jump within the playing song.', {
    seconds: { type: 'number', description: 'Go to this time in seconds (1:30 = 90)' },
    by: { type: 'number', description: 'Move by this many seconds (negative = back)' },
    section: { type: 'string', enum: [...SECTIONS], description: 'Go to a part of the song' },
    step: { type: 'string', enum: [...SECTION_STEPS], description: 'By section: "next" = the next section, "previous" = the one before, "restart" = the start of this one' },
  }),
  fn('startRadio', 'Start an endless radio of songs like a song.', { song: s('The seed song; leave out for the playing song') }),
  fn('control', 'Skip to the next song, go back, pause or resume.', { action: { type: 'string', enum: ['next', 'previous', 'pause', 'resume'] } }, ['action']),
  fn('panel', 'Open or close a part of the screen. Changes nothing in the music.', {
    panel: {
      type: 'string',
      enum: [...PANELS],
      description: 'lyrics; queue (what plays next); sound (the effects / equalizer panel); nowPlaying (the full-screen player); playlists (the Playlists tab); sections (song sections on the seek bar); all (close everything that is open)',
    },
    action: { type: 'string', enum: ['open', 'close', 'toggle'], description: '"open" (default; for sections = show), "close" (sections = hide), or "toggle"' },
  }, ['panel']),
  fn('setEffect', 'Change the sound: pick an effect preset, turn effects off or on, or reset to Flat. Applies at once (the user can undo).', {
    preset: s('Preset name in the user’s words: Flat (= reset / no effect), Bass boost, Bright, Vocals, Late night, Lo-fi radio, Underwater, Big hall, Space echo, Slow+reverb, Nightcore, Chipmunk, Deep voice, Mono'),
    on: { type: 'boolean', description: 'false = effects off (the original sound), true = effects back on' },
  }),
  // (tuneSound is not here: a request about the sound gets a small prompt of its own, prompt.ts soundPrompt. With it in this
  // list the 2B model got worse at everything else, measured 2026-12-27.)
  fn('mute', 'Mute or unmute the music (the volume setting is kept). Applies at once (the user can undo).', {
    muted: { type: 'boolean', description: 'true = mute ("mute", "sound off"), false = unmute ("unmute", "sound on")' },
  }, ['muted']),
  fn('applyFilters', 'Apply the user’s saved filters (a filter preset they named) on the Songs screen. Changes nothing in the music. Leave out preset to list them.', {
    preset: s('The saved filters’ name, e.g. "gym" for “apply my gym filters”'),
  }),
];
