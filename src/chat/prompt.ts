import { FEEL_NAMES, KNOB_NAMES, type Feel } from './tune';
import { ADD_IDS, SCENE_NAMES, SCENES } from './wire';
import { MODEL_TOOLS, validateCall, type ToolCall } from './schema';

/**
 * M8: what the chat model sees, and how its answer is read. The model never sees the library itself (too long for a
 * small model): it picks a tool and copies the user's words into the arguments; the tool layer resolves those words
 * against the library (resolve.ts). Measured in WP1 (the benchmark builds its prompts with THIS code).
 */
export type PromptContext = {
  now: { title: string; artist: string; position: number; duration: number } | null;
  /** Titles of the next few songs. */
  upNext: string[];
  playlists: string[];
  /** The temporary playlist made in this chat, if any. */
  temp: string | null;
};
export type ChatTurn = { role: 'system' | 'user' | 'assistant'; content: string };

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** A few worked examples (written for the prompt; none is a benchmark request). The panel / setEffect ones were added
 * with the UI actions (2026-12-12, prompt v3; the model table was measured with v2); mute, section steps and closing
 * Now Playing on 2026-12-13 (prompt v4, not re-measured; the app answers those by rules before the model anyway). */
const EXAMPLES = [
  ['put on something upbeat', 'playNow {"mood":"upbeat"}'],
  ['Meera ke gaane chalao', 'playNow {"artist":"Meera"}'],
  ['after this play some Meera', 'queueNext {"artist":"Meera","at":"next"}'],
  ['next mein kuch romantic daalo', 'queueNext {"mood":"romantic","at":"next"}'],
  ['add Floating to the end of the queue', 'queueNext {"song":"Floating","at":"end"}'],
  ['party wali playlist chalao', 'playNow {"playlist":"party"}'],
  ['play my favourites', 'playNow {"playlist":"Liked songs"}'],
  ['empty the queue and put my party playlist instead', 'replaceQueue {"playlist":"party"}'],
  ['kya chal raha hai', 'nowPlaying {}'],
  ["who's the singer", 'nowPlaying {}'],
  ['thoda aage karo 20 second', 'seek {"by":20}'],
  ['go to 2:05', 'seek {"seconds":125}'],
  ['agla gaana', 'control {"action":"next"}'],
  ['skip it', 'control {"action":"next"}'],
  ['make a list of my sad songs', 'makePlaylist {"mood":"sad"}'],
  ['play this, then queue my road trip playlist', 'playNow {"song":"this"} + queueNext {"playlist":"road trip","at":"next"}'],
  ['lyrics dikhao', 'panel {"panel":"lyrics","action":"open"}'],
  ['hide the queue', 'panel {"panel":"queue","action":"close"}'],
  ['open the equalizer', 'panel {"panel":"sound","action":"open"}'],
  ['dismiss all of it', 'panel {"panel":"all","action":"close"}'],
  ['give it a concert hall sound', 'setEffect {"preset":"Big hall"}'],
  ['turn the effects off', 'setEffect {"on":false}'],
  ['exit the full-screen player', 'panel {"panel":"nowPlaying","action":"close"}'],
  ['awaaz mute kar do', 'mute {"muted":true}'],
  ['skip ahead one section', 'seek {"step":"next"}'],
  ['hi there', '(no tool) Hi! Tell me what you want to hear.'],
];

/**
 * The fixed instructions (the same for every request, so the worker computes them once and reuses the result: the
 * prompt prefix cache in llm.worker.ts). What changes per request goes in `contextNote`.
 */
export function systemPrompt(): string {
  return [
    'You control a music player. Turn the user’s request into tool calls. Each user turn starts with the player’s state; the user’s own words come after "Request:". Users write English or Hinglish (Hindi in Latin letters): bajao/chalao/lagao = play, agla/next = next song, iske baad/baad mein = after this one, ruko/band karo = pause, pichla/wapas = previous, gaana = song, kuch = something.',
    'Rules:',
    '- Play words (play, put on, bajao, chalao, lagao) WITHOUT next/after/baad/queue = playNow. With "next", "after this", "iske baad", "baad mein", "next mein" = queueNext at "next"; "to the queue", "at the end", "last mein" = queueNext at "end". Never use playNow for those.',
    '- "Clear/empty/replace the queue and …" = replaceQueue. "X, then Y" = two calls: the first as asked, the second queueNext at "next".',
    '- Put a mood or style in "mood", a named playlist in "playlist", a singer in "artist", a title in "song". "Liked songs", likes, favourites = playlist "Liked songs". "like" is ONLY for "songs like X / X jaisa".',
    '- Questions about the song (what is playing, which song, who sings, how long, what is next) = nowPlaying. Which playlists = listPlaylists. Find/do I have = searchLibrary. "Show me songs like X" = similarTo. Questions never change playback.',
    '- Skip / next song / agla = control next. Previous / back / pichla = control previous. Stop / pause / roko = control pause. Resume / continue / chalu = control resume.',
    '- Times: "1:30" = seek seconds 90; "30 seconds ahead" = seek by 30; "10 seconds back/peeche" = seek by -10. Use section only when the user names one (intro, verse, chorus, drop, bridge, outro). Next / previous section = seek step "next" / "previous"; "this section again" = step "restart".',
    '- Showing or hiding a part of the screen = panel: lyrics, queue, sound (the effects / equalizer panel), nowPlaying (Now Playing, full screen), playlists (the Playlists tab), sections (song sections on the seek bar). "Close" / "close everything" = panel all. "Close now playing" / "close the player" = panel nowPlaying close (the nowPlaying tool only answers questions). These change nothing in the music.',
    '- Mute / sound off / awaaz band = mute {"muted":true}; unmute / sound on = mute {"muted":false}. "Close the sound card" = panel sound close.',
    '- Sound effects = setEffect: a preset name ("bass boost", "nightcore", "slowed reverb", "make it sound like a hall"); "effects off" = on false, "effects on" = on true; "reset sound" / "remove effects" = preset "Flat". A play word with a song, mood or playlist ("play something like late night") is music, never an effect.',
    '- Copy the user’s words; do not invent songs. Thanks, greetings and anything that is not about music: one short sentence, no tool.',
    'Examples (request -> calls):',
    ...EXAMPLES.map(([q, a]) => `"${q}" -> ${a}`),
  ].join('\n');
}

/** What is true right now (at the top of the user turn, after the cached prefix: some chat templates allow only one
 * system message). */
export function contextNote(ctx: PromptContext): string {
  const now = ctx.now ? `"${ctx.now.title}" by ${ctx.now.artist} (${clock(ctx.now.position)} of ${clock(ctx.now.duration)})` : 'nothing';
  return [
    `Playing now: ${now}.${ctx.upNext.length ? ` Up next: ${ctx.upNext.slice(0, 3).map((t) => `"${t}"`).join(', ')}.` : ''}`,
    `Playlists: ${[...ctx.playlists, 'Liked songs'].join(', ')}.${ctx.temp ? ` Temporary playlist: ${ctx.temp}.` : ''}`,
  ].join('\n');
}

/** The conversation for one request (history = earlier turns of this chat, newest last; kept short). */
export function buildMessages(ctx: PromptContext, user: string, history: ChatTurn[] = []): ChatTurn[] {
  return [{ role: 'system', content: systemPrompt() }, ...history.slice(-4), { role: 'user', content: `${contextNote(ctx)}\nRequest: ${user}` }];
}

/**
 * "It should feel like a film in a giant hall": how the music should SOUND, in words the rules (tune.ts) do not know. One
 * small question instead of the whole player: pick from the ready-made pieces. The answer reads like any other call.
 */
const FEEL_HELP: Record<Feel, string> = {
  dreamy: 'floating, hazy', 'far away': 'from a distance', 'next room': 'through a wall, a neighbour, outside a club', close: 'right at the ear, intimate, no echo', warm: 'cosy, soft highs', dark: 'gloomy, night',
  bright: 'clear, sparkling', soft: 'gentle, for sleep', punchy: 'powerful, hard beat, gym', epic: 'film score, giant, cinematic', spacious: 'open, wide, big room', spinning: '8D, moves around the head', dirty: 'distorted, rough',
  telephone: 'phone line, megaphone', vintage: 'old times, old record', slow: 'slowed', fast: 'sped up',
};
// (pan, room and width are not offered: the small model reached for them when it was unsure)
export function soundPrompt(): string {
  return [
    'You set the sound of a music player. Read how the user wants the music to SOUND and answer with ONE line: tuneSound {"feel":"…","more":"…","less":"…"}. Leave out what is not needed.',
    `feel = one or two of: ${FEEL_NAMES.map((f) => `${f} (${FEEL_HELP[f]})`).join('; ')}.`,
    `feel can also be a place or a creature: ${SCENE_NAMES.map((s) => `${s} (${SCENES[s].help})`).join('; ')}. Take one of these when the user names something like it.`,
    `add / remove = one effect the user asks for by name: ${ADD_IDS.join(', ')}.`,
    `more / less = parts to turn up or down: ${KNOB_NAMES.filter((k) => !['pan', 'room', 'width'].includes(k)).join(', ')}. "Hard to hear" = more of it; "too much", "too loud", "hurts" = less of it.`,
    'Users write English or Hinglish: thoda = a little, zyada = more, kam = less, purana = old, door = far, awaaz = voice.',
    'If the request is not about how the music sounds, answer only: none',
    'Examples:',
    'like I am at a stadium -> tuneSound {"feel":"epic, spacious"}',
    'the drums hurt my ears -> tuneSound {"less":"treble"}',
    'I cannot make out the words -> tuneSound {"more":"vocals"}',
    'something for falling asleep, not so boomy -> tuneSound {"feel":"soft","less":"bass"}',
    'as if a whale sings it -> tuneSound {"feel":"underwater"}',
    'give it a slow swirling phaser -> tuneSound {"add":"phaser"}',
    'gaane ke bol samajh nahi aa rahe -> tuneSound {"more":"vocals"}',
    'lage ki koi purane radio pe baj raha hai -> tuneSound {"feel":"vintage"}',
    'who made this song -> none',
  ].join('\n');
}
export const buildSoundMessages = (user: string): ChatTurn[] => [{ role: 'system', content: soundPrompt() }, { role: 'user', content: user }];

export const TOOLS_FOR_MODEL = MODEL_TOOLS;

/* ---------------- reading the answer ---------------- */

export type Parsed = { calls: ToolCall[]; text: string; errors: string[] };

/** Objects in a string, by brace matching (the model may wrap them in prose or code fences). */
function jsonObjects(s: string): string[] {
  const out: string[] = [];
  let depth = 0, start = -1, inStr = false, esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') (depth++ === 0 && (start = i));
    else if (c === '}' && depth > 0 && --depth === 0) out.push(s.slice(start, i + 1));
  }
  return out;
}

/** "playNow {"mood":"x"}" (the example style) as a call. */
const SHORT = /\b([a-zA-Z]+)\s*(\{[^{}]*\})/g;

/**
 * Read the model's answer: Qwen's <tool_call>{"name","arguments"}</tool_call> blocks (any number), or bare JSON calls,
 * or the example style `playNow {...}`. Text outside the calls is the reply. Every call is validated; `errors` lists
 * what was wrong (the engine retries once when it is not empty).
 */
export function parseAnswer(raw: string): Parsed {
  let s = raw.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/<\|im_end\|>|<\|endoftext\|>/g, '');
  const blocks: string[] = [];
  s = s.replace(/<tool_call>([\s\S]*?)(<\/tool_call>|$)/g, (_m, body: string) => (blocks.push(body), ' '));
  const candidates: unknown[] = [];
  const errors: string[] = [];
  const take = (txt: string) => {
    for (const o of jsonObjects(txt)) {
      try {
        candidates.push(JSON.parse(o));
      } catch {
        errors.push('a tool call is not valid JSON');
      }
    }
  };
  for (const b of blocks) {
    const before = candidates.length + errors.length;
    // Qwen3.5's XML style: <function=name><parameter=key>value</parameter>...</function>
    const fn = /<function=([^>\s]+)>([\s\S]*?)(<\/function>|$)/.exec(b);
    if (fn) {
      const args: Record<string, unknown> = {};
      for (const m of fn[2].matchAll(/<parameter=([^>\s]+)>\s*([\s\S]*?)\s*<\/parameter>/g)) args[m[1]] = m[2];
      candidates.push({ name: fn[1], arguments: args });
      continue;
    }
    take(b);
    if (candidates.length + errors.length === before) errors.push('an empty tool call');
  }
  let text = s;
  if (!blocks.length) {
    // Bare JSON calls (no tags).
    const objs = jsonObjects(s).filter((o) => /"(name|tool)"\s*:/.test(o));
    for (const o of objs) {
      try {
        candidates.push(JSON.parse(o));
        text = text.replace(o, ' ');
      } catch {
        errors.push('a tool call is not valid JSON');
      }
    }
    // The example style.
    if (!objs.length)
      for (const m of s.matchAll(SHORT)) {
        try {
          candidates.push({ name: m[1], arguments: JSON.parse(m[2]) });
          text = text.replace(m[0], ' ');
        } catch {
          // not a call
        }
      }
  }
  const calls: ToolCall[] = [];
  for (const c of candidates) {
    const o = (c ?? {}) as Record<string, unknown>;
    const v = validateCall({ name: o.name ?? o.tool ?? o.function, arguments: o.arguments ?? o.args ?? o.parameters });
    if (v.ok) calls.push(v.call);
    else errors.push(v.error);
  }
  text = text.replace(/^\s*\(no tool\)\s*/i, '').replace(/```(json)?/g, '').replace(/\s+/g, ' ').replace(/^\s*[+,]\s*|\s*[+,]\s*$/g, '').trim();
  if (!calls.length && !errors.length && /^\{[\s\S]*\}$/.test(text)) errors.push('a tool call without a tool name');
  if (!calls.length && !errors.length && !text) errors.push('no answer');
  return { calls, text: calls.length ? '' : text, errors };
}

export const retryNote = (errors: string[]) =>
  `That answer could not be used (${errors.slice(0, 3).join('; ')}). Answer again with only valid tool calls, using the tools and argument names given.`;
