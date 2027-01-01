import { EFFECTS, type Effect, type EffectId } from '@/player/graph/effects';
import { READY } from '@/player/graph/ready';
import { AUTO_PAN_SECONDS, EQ_MAX_DB, FLAT, fmtHz, HIGHCUT, LOWCUT, PITCH_MAX, PRESETS, presetValues } from '@/player/sound';
import { COMMANDS, GROUPS } from './commands';
import { ALIAS_WORDS, EFFECT_PRESETS } from './effects';
import { changes, FEEL_NAMES, KNOB_NAMES, tune, type Knob } from './tune';
import { ADD_IDS, SCENE_NAMES, SCENES } from './wire';

/**
 * What the chat can do, told by the chat, without the model: "what can you do", "tell me all effect options", "what does a
 * phaser do", "how do I make a playlist". Everything about sounds is read from the lists the app itself uses, so an answer
 * cannot be out of date. A row with `say` is sent when it is pressed (all of them work without the model: chat-help.test.ts);
 * one with `fill` goes into the text box, to be finished.
 */
export type GuideRow = { name: string; what: string; say?: string; fill?: string };
export type GuideSection = { title: string; note?: string; rows: GuideRow[] };
export type Guide = { text: string; sections: GuideSection[]; more?: { label: string; say: string }[] };

/* ---------------- the sound ---------------- */

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const list = (xs: readonly string[]) => (xs.length ? xs.join(', ') : 'everything neutral, the original sound');

const presetRow = (id: string): GuideRow => {
  const name = EFFECT_PRESETS.find((p) => p.id === id)!.name;
  return { name, what: cap(list(changes(FLAT, presetValues(id)))), say: `/effect ${name}` };
};
const presets = (): GuideSection => ({ title: 'Presets', note: 'The tiles on the Sound card. Each replaces the sound before it.', rows: PRESETS.map((p) => presetRow(p.id)) });

const db = `−${EQ_MAX_DB} to +${EQ_MAX_DB} dB`;
const KNOB_HELP: Record<Knob, { what: string; range: string; say: string }> = {
  bass: { what: 'The low end', range: db, say: 'more bass' },
  mids: { what: 'The middle: most instruments', range: db, say: 'more mids' },
  vocals: { what: 'The band where voices are', range: db, say: 'more vocals' },
  treble: { what: 'The high end: cymbals, air', range: db, say: 'less treble' },
  reverb: { what: 'A room around the music', range: '0 to 100 %', say: 'reverb 40' },
  room: { what: 'How big that room is', range: '0 to 100 %', say: 'room size 80' },
  echo: { what: 'Repeats that fade', range: '0 to 100 %', say: 'echo 30' },
  grit: { what: 'Distortion, from warm to rough', range: '0 to 100 %', say: 'grit 30' },
  width: { what: '0 is mono, 100 as recorded', range: '0 to 200 %', say: 'width 150' },
  pan: { what: 'To one ear', range: 'left 100 to right 100', say: 'pan left 40' },
  speed: { what: 'Slower or faster', range: '50 to 150 %', say: 'speed 90%' },
  pitch: { what: 'Lower or higher at the same speed', range: `−${PITCH_MAX} to +${PITCH_MAX} semitones`, say: 'pitch +2' },
};
const knobName: Partial<Record<Knob, string>> = { room: 'Room size' };
const knobRow = (k: Knob): GuideRow => ({ name: knobName[k] ?? cap(k), what: `${KNOB_HELP[k].what}. ${cap(KNOB_HELP[k].range)}. Say “${KNOB_HELP[k].say}”`, say: KNOB_HELP[k].say });
const OTHER_KNOBS: GuideRow[] = [
  { name: 'Auto pan', what: `The sound travels from ear to ear, ${AUTO_PAN_SECONDS} seconds a round. Say “auto pan on”`, say: 'auto pan on' },
  { name: 'Low cut', what: `Takes the lows away below a point. ${fmtHz(LOWCUT.min)} (off) to ${fmtHz(LOWCUT.max)}. Say “low cut 200”`, say: 'low cut 200' },
  { name: 'High cut', what: `Takes the highs away above a point. ${fmtHz(HIGHCUT.min)} to ${fmtHz(HIGHCUT.max)} (off). Say “high cut 5k”`, say: 'high cut 5k' },
  { name: 'Echo time', what: 'Between two echoes. 50 to 1000 ms. Say “echo time 300 ms”', say: 'echo time 300 ms' },
];
const sliders = (): GuideSection => ({ title: 'Sliders', note: '“more” and “less” move one a step; “a bit” is half a step, “a lot” two; or say a number.', rows: [...KNOB_NAMES.map(knobRow), ...OTHER_KNOBS] });

const feelRow = (f: (typeof FEEL_NAMES)[number]): GuideRow => ({ name: cap(f), what: cap(list(changes(FLAT, tune(FLAT, { feel: [f] })))), say: `make it sound ${f}` });
const feels = (): GuideSection => ({ title: 'Feels', note: 'They mix: “make it dreamy and far away”.', rows: FEEL_NAMES.map(feelRow) });

const sceneRow = (s: (typeof SCENE_NAMES)[number]): GuideRow => {
  const names = [...new Set(SCENES[s].parts.map(([t]) => EFFECTS[t].name))];
  return { name: cap(s), what: `${cap(SCENES[s].help)}${names.length ? ` (${names.join(', ')})` : ''}`, say: `make it sound like ${s}` };
};
const scenes = (): GuideSection => ({ title: 'Places and characters', note: 'Built from wired effects, up to three together: “robot in a cathedral”.', rows: SCENE_NAMES.map(sceneRow) });

const KIND = { tone: 'tone', dirt: 'dirt', move: 'movement', space: 'space', pitch: 'pitch and width' } as const;
/** How to say it in the chat: some have a slider or live only on the page. */
const SLIDER_FOR: Partial<Record<EffectId, string>> = { reverb: 'reverb 40', delay: 'echo 30', distortion: 'grit 30', pan: 'pan left 40', autoPanner: 'auto pan on', pitchShift: 'pitch +2', widener: 'width 150' };
const sayFx = (id: EffectId) => (ADD_IDS.includes(id) ? `add a ${EFFECTS[id].name.toLowerCase()}` : SLIDER_FOR[id]);
const fxRow = (id: EffectId): GuideRow => {
  const say = ADD_IDS.includes(id) ? sayFx(id) : undefined;
  return { name: EFFECTS[id].name, what: `${EFFECTS[id].hint} (${KIND[EFFECTS[id].kind]})${say ? '' : SLIDER_FOR[id] ? ` In the chat: “${SLIDER_FOR[id]}” does it with a slider.` : ' Only on the Advanced Effects page.'}`, say };
};
const wired = (): GuideSection => ({
  title: `Advanced Effects: all ${Object.keys(EFFECTS).length}`,
  note: 'Say “add a phaser”, “less chorus”, “remove the tremolo”. To wire them yourself: Sound card, Advanced Effects, Open the editor.',
  rows: (Object.keys(EFFECTS) as EffectId[]).map(fxRow),
});
const ready = (): GuideSection => ({ title: 'Ready-made on the Advanced Effects page', rows: READY.map((r) => ({ name: r.graph.name!, what: r.hint })) });
const soundSwitches = (): GuideSection => ({
  title: 'On, off, back',
  rows: [
    { name: 'Effects off / on', what: 'The original sound, and back to yours', say: 'effects off' },
    { name: 'Reset', what: 'Everything to Flat', say: 'reset the effects' },
    { name: 'Undo', what: 'Every change has an Undo button for 10 seconds', say: '/undo' },
  ],
});

/* ---------------- the rest ---------------- */

const PLAY: GuideSection = {
  title: 'Play music',
  note: 'By song, artist, playlist, mood, or “like” another song. It asks you before the music changes (Settings can switch that off).',
  rows: [
    { name: 'play <song>', what: 'Also “play <song> by <artist>”', fill: 'play ' },
    { name: 'play my <name> playlist', what: 'Your playlists, linked folders, and “liked”', fill: 'play my ' },
    { name: 'play something chill', what: 'Any mood: say “what moods are there”', say: 'play something chill' },
    { name: 'play songs like this', what: 'Songs that sound like the one playing', say: 'play songs like this' },
    { name: 'kuch romantic bajao', what: 'Hinglish works too', say: 'kuch romantic bajao' },
  ],
};
const QUEUE: GuideSection = {
  title: 'The queue',
  rows: [
    { name: 'play <…> next', what: 'After the song that is playing', fill: '/next ' },
    { name: 'add <…> to the queue', what: 'At the end', fill: '/queue ' },
    { name: 'replace the queue with <…>', what: 'The playing song stays', fill: '/replace ' },
    { name: 'what’s next', what: 'Opens the queue', say: 'what’s next' },
    { name: 'save the queue as <name>', what: 'As a playlist; “save everything this session” takes what was played too', fill: 'save the queue as ' },
  ],
};
const JUMP: GuideSection = {
  title: 'Move inside a song',
  rows: [
    { name: 'skip to the chorus', what: 'Also intro, verse, bridge, build, drop, outro, hook', say: 'skip to the chorus' },
    { name: 'next section', what: 'Also “previous section”, “restart this section”', say: 'next section' },
    { name: 'jump to 1:30', what: 'A time', fill: '/seek ' },
    { name: 'skip ahead 30 seconds', what: 'Also “back 10 seconds”', say: 'skip ahead 30 seconds' },
  ],
};
const CONTROL: GuideSection = {
  title: 'Controls',
  rows: [
    { name: 'skip', what: 'The next song', say: 'skip' },
    { name: 'previous', what: 'The song before', say: 'previous' },
    { name: 'pause', what: 'Also “resume”', say: 'pause' },
    { name: 'mute', what: 'Also “unmute”. For a volume in between use the slider in the player', say: 'mute' },
    { name: 'what’s playing?', what: 'The song, where it is, what comes next', say: 'what’s playing?' },
  ],
};
const LISTS: GuideSection = {
  title: 'Playlists',
  rows: [
    { name: 'make a <mood or artist> playlist', what: 'A temporary one, to look at first', fill: '/make ' },
    { name: 'save it as <name>', what: 'Keeps the temporary one', fill: '/save ' },
    { name: 'show my playlists', what: 'All of them', say: '/playlists' },
    { name: 'open <name>', what: 'On screen, without playing', fill: '/open ' },
  ],
};
const FIND: GuideSection = {
  title: 'Find songs',
  rows: [
    { name: 'find <words>', what: 'Title, artist or album', fill: '/find ' },
    { name: 'show songs like this', what: 'Songs that sound like the one playing', say: '/like' },
    { name: 'start a radio', what: 'Endless songs like the one playing; or “radio from <song>”', say: 'start a radio' },
    { name: 'show my saved filters', what: '“apply my gym filters” uses one', say: 'show my saved filters' },
  ],
};
const SCREEN: GuideSection = {
  title: 'The screen',
  rows: [
    { name: 'show lyrics', what: 'Also “hide lyrics”', say: 'show lyrics' },
    { name: 'show the queue', what: 'What comes next', say: 'show the queue' },
    { name: 'open the sound panel', what: 'Presets, equalizer, sliders', say: 'open the sound panel' },
    { name: 'full screen player', what: 'Now Playing', say: 'full screen player' },
    { name: 'hide song sections', what: 'The parts on the seek bar', say: 'hide song sections' },
    { name: 'close everything', what: 'Whatever is open', say: 'close everything' },
  ],
};
const MOODS: GuideSection = {
  title: 'Moods',
  note: 'A mood finds songs by genre, title and what was measured in them. With “Search by description” on in Settings, any description works, by sound.',
  rows: [
    { name: 'Chill', what: 'chill, calm, relax, lofi, sleep, study, focus, soft, sukoon', say: 'play something chill' },
    { name: 'Party', what: 'party, dance, gym, workout, hype, energetic, upbeat, masti', say: 'play something for the gym' },
    { name: 'Love', what: 'love, romantic, pyaar, ishq', say: 'play something romantic' },
    { name: 'Sad', what: 'sad, heartbreak, udaas, emotional, lonely', say: 'play something sad' },
    { name: 'Anime', what: 'anime, ost, soundtrack', say: '/play anime' },
    { name: 'Live', what: 'live, acoustic, unplugged', say: '/play acoustic' },
  ],
};
const KEYS: GuideSection = {
  title: 'Keys',
  rows: [
    { name: 'Space', what: 'Play or pause' },
    { name: 'Left / Right', what: 'Previous or next song' },
    { name: 'Shift + Left / Right', what: '5 seconds back or ahead' },
    { name: 'A', what: 'This chat' },
    { name: 'L', what: 'Lyrics' },
    { name: '/ in the chat', what: 'All commands: arrows choose, Tab completes, Enter runs, Esc closes the list' },
    { name: 'Up in the chat', what: 'Your last message again' },
  ],
};
/** Not done by the chat: where it is. */
const APP: (GuideRow & { words: string })[] = [
  { name: 'Catchy mode', words: 'catchy mode|drop mode|catchy part', what: 'Plays just the best part of each song and blends into the next one. The switch is on the Queue card, with when to move on (the whole part, or 8, 16 or 32 bars) and how the part is found, and its strongest or first time in the song. In a session the Remote side has its own switch, for everyone.' },
  { name: 'Listen together', words: 'listen together|listening together|sessions?|remote|listen with (?:a )?friends?', what: 'Start a session and send the link: everyone hears the same moment. “Listen together” is at the top (on a phone: in the menu).' },
  { name: 'Download with effects', words: 'download(?: with effects)?(?: songs?)?|export', what: 'A song as a file, with the sound you hear. In a song’s ⋯ menu.' },
  { name: 'Your year', words: 'your year|my year|year in music|recap|wrapped|stats', what: 'Minutes, top songs, streaks. A card on the Playlists page.' },
  { name: 'Shuffle and repeat', words: 'shuffle|repeat|loop', what: 'The two buttons in the player. Shuffle only mixes what is still to come.' },
  { name: 'Volume', words: 'volume', what: 'The slider in the player. The chat can only mute and unmute.' },
  { name: 'Online lyrics', words: 'online lyrics', what: 'For songs without timed lyrics. A switch in Settings, off until you turn it on.' },
  { name: 'Advanced Effects', words: 'advanced effects?(?: page| editor)?|effects? editor', what: 'Wire effects together yourself. Sound card, Advanced Effects, Open the editor.' },
  { name: 'The chat model', words: 'chat model|the model|ai model|language model', what: 'Optional. It understands freer sentences; everything listed here works without it. Settings, Ask the jukebox.' },
];
const app = (): GuideSection => ({ title: 'Not by chat: where to find it', rows: APP.map(({ words: _w, ...r }) => r) });

const commands = (): GuideSection[] =>
  GROUPS.map((g) => ({
    title: g,
    rows: COMMANDS.filter((c) => c.group === g).map((c) => ({ name: `/${c.cmd}${c.arg ? ` ${c.arg}` : ''}`, what: c.does, ...(c.needs || c.values ? { fill: `/${c.cmd} ` } : { say: `/${c.cmd}` }) })),
  }));

/* ---------------- topics ---------------- */

type Topic = {
  id: string;
  label: string;
  /** What it is called in a question. */
  words: string;
  /** Only for "how do I …", "what can I …": the words alone are a request for music. */
  how?: boolean;
  guide: () => Guide;
};
const link = (id: string) => {
  const t = TOPICS.find((x) => x.id === id)!;
  return { label: t.label, say: `/help ${t.id}` };
};
const one = (text: string, sections: GuideSection[], ...more: string[]): Guide => ({ text, sections, more: more.map(link) });

const TOPICS: Topic[] = [
  { id: 'presets', label: 'Presets', words: '(?:sound |effect |eq )?presets?', guide: () => one('The presets. Press one to hear it; Undo takes it back.', [presets()], 'effects') },
  { id: 'sliders', label: 'Sliders', words: 'sliders?|knobs?|equali[sz]er|eq|bands?', guide: () => one('Every slider you can move by asking.', [sliders(), soundSwitches()], 'effects') },
  { id: 'feels', label: 'Feels', words: 'feels?|feelings?|vibes? of sound', guide: () => one('Feels: a few sliders moved at once.', [feels()], 'effects') },
  { id: 'places', label: 'Places', words: 'places?|scenes?|characters?|voices?', guide: () => one('Say “make it sound like …”.', [scenes()], 'effects') },
  { id: 'advanced', label: 'Advanced Effects', words: '(?:advanced|wired|single) effects?|nodes?', guide: () => one('The effects that can be wired together.', [wired(), ready()], 'effects') },
  {
    id: 'effects', label: 'All effects', words: '(?:sound |audio |song )?effects?|fx|filters? of sound|sound (?:options?|settings?|changes?)|sounds?|audio',
    guide: () => one(`${PRESETS.length} presets, ${KNOB_NAMES.length + OTHER_KNOBS.length} sliders, ${FEEL_NAMES.length} feels, ${SCENE_NAMES.length} places and ${Object.keys(EFFECTS).length} single effects. Press one to hear it; Undo takes it back. Ask “what does a phaser do” for more on any of them.`, [presets(), sliders(), feels(), scenes(), wired(), soundSwitches()]),
  },
  { id: 'moods', label: 'Moods', words: 'moods?|vibes?|styles?|genres?', guide: () => one('The moods I know.', [MOODS], 'play') },
  { id: 'commands', label: 'All commands', words: '(?:slash |chat |typed )?commands?|slash', guide: () => ({ text: 'Commands. Type / to pick one from a list.', sections: commands() }) },
  { id: 'keys', label: 'Keys', words: '(?:keyboard |key ?board )?(?:shortcuts?|keys?|hotkeys?)|keyboard', guide: () => one('Keys.', [KEYS], 'commands') },
  { id: 'app', label: 'The rest of the app', words: '(?:app |other |the rest of the )?features?|(?:rest of )?the app|the player|jukebox', guide: () => one('These have their own buttons.', [app()], 'commands') },
  { id: 'jump', label: 'Move inside a song', how: true, words: 'seek|jump|skip (?:ahead|back|to)|rewind|forward|chorus|verse|intro|outro|bridge|(?:song )?sections?|parts? of (?:a |the )?song|skip parts?', guide: () => one('Moving inside a song.', [JUMP], 'commands') },
  { id: 'queue', label: 'The queue', how: true, words: 'queue|play next|up next|line up|queueing', guide: () => one('The queue.', [QUEUE], 'play') },
  { id: 'playlists', label: 'Playlists', how: true, words: 'playlists?', guide: () => one('Playlists.', [LISTS], 'play') },
  { id: 'find', label: 'Find songs', how: true, words: 'find|search(?: for)?|look for|similar|radio|saved filters?|filters?', guide: () => one('Finding songs.', [FIND], 'play', 'moods') },
  { id: 'screen', label: 'The screen', how: true, words: 'screen|panels?|lyrics|open (?:things|panels?)|close', guide: () => one('What I can open and close.', [SCREEN], 'commands') },
  { id: 'controls', label: 'Controls', how: true, words: 'controls?|control (?:the )?(?:music|player|playback)|pause|resume|skip|mute|unmute|next song|previous song|playback', guide: () => one('Controls.', [CONTROL, JUMP], 'commands') },
  { id: 'play', label: 'Play music', how: true, words: 'play(?: music| songs?)?|start (?:music|songs?)|listen(?: to music)?|music|bajao', guide: () => one('Playing music.', [PLAY, QUEUE], 'moods') },
];
export const TOPIC_IDS = TOPICS.map((t) => t.id);
export const topicHints = (): [string, string][] => TOPICS.map((t) => [t.id, t.label]);

export function overview(): Guide {
  const short = (s: GuideSection, n: number): GuideSection => ({ ...s, note: undefined, rows: s.rows.slice(0, n) });
  return {
    text: 'I play music, move the queue, change how it sounds and open things. English or Hinglish, no download needed. Ask “how do I …” or “what does … do” about any of it, or type / for all commands.',
    sections: [
      short(PLAY, 4),
      short(QUEUE, 3),
      short(JUMP, 3),
      { title: 'Change the sound', rows: [presetRow('bass'), { name: 'Make it dreamy', what: 'A feel, a place, or an effect', say: 'make it sound dreamy' }, { name: 'Robot in a cathedral', what: 'Wired for you', say: 'make it sound like a robot in a cathedral' }, { name: 'less treble', what: 'One slider', say: 'less treble' }] },
      short(LISTS, 3),
    ],
    more: ['effects', 'moods', 'find', 'screen', 'commands', 'keys', 'app'].map(link),
  };
}

/* ---------------- one thing: "what does a phaser do" ---------------- */

type Item = { words: RegExp; section: () => GuideSection };
const exact = (words: string) => new RegExp(`^(?:${words})$`);
const esc = (s: string) => s.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const knobs = (id: EffectId): GuideRow[] =>
  (EFFECTS[id] as Effect).knobs.map((k) => ({ name: k.name, what: k.options ? `${k.options.join(', ')}. ${k.hint}` : `${k.min} to ${k.max}. ${k.hint}` }));
const FX_WORDS: Partial<Record<EffectId, string>> = { bitCrusher: 'bit ?crusher|bit ?crush', phaser: 'phasers?|flangers?', autoWah: 'auto ?wah|wah|wah ?-?wah', pingPong: 'ping ?-?pong(?: delay)?', freqShift: 'freq(?:uency)? ?shift(?:er)?|ring ?mod(?:ulator)?', autoFilter: 'auto ?filter', autoPanner: 'auto ?pann?(?:er|ing)?', widener: '(?:stereo )?widener', compressor: 'compress(?:or|ion)', pitchShift: 'pitch ?shift(?:er|ing)?', eq3: '(?:3 ?-?band )?eq(?:uali[sz]er)?' };
const KNOB_WORDS: Partial<Record<Knob, string>> = { room: 'room(?: size)?', grit: 'grit|drive|distortion', width: '(?:stereo )?width', pan: 'pan(?:ning)?', bass: 'bass|low end', vocals: 'vocals?', mids: 'mids?|middle', speed: 'speed|tempo', echo: 'echo(?:es)?' };
const ITEMS: Item[] = [
  ...PRESETS.map((p): Item => ({ words: exact(ALIAS_WORDS(p.id).map(esc).join('|')), section: () => ({ title: 'Preset', rows: [presetRow(p.id)] }) })),
  ...KNOB_NAMES.map((k): Item => ({ words: exact(KNOB_WORDS[k] ?? k), section: () => ({ title: 'Slider on the Sound card', rows: [knobRow(k)] }) })),
  ...OTHER_KNOBS.map((r): Item => ({ words: exact(r.name.toLowerCase().replace(' ', ' ?') + (r.name === 'Low cut' ? '|high ?pass' : r.name === 'High cut' ? '|low ?pass' : r.name === 'Auto pan' ? '|auto ?panning' : '|delay time')), section: () => ({ title: 'On the Sound card', rows: [r] }) })),
  ...FEEL_NAMES.map((f): Item => ({ words: exact(f), section: () => ({ title: 'Feel', rows: [feelRow(f)] }) })),
  ...SCENE_NAMES.map((s): Item => ({ words: exact(esc(s)), section: () => ({ title: 'Place or character', rows: [sceneRow(s)] }) })),
  ...(Object.keys(EFFECTS) as EffectId[]).map((id): Item => ({ words: exact(FX_WORDS[id] ?? `${EFFECTS[id].name.toLowerCase()}s?`), section: () => ({ title: 'Advanced effect, and its knobs', rows: [fxRow(id), ...knobs(id)] }) })),
  ...APP.map((a): Item => ({ words: exact(a.words), section: () => ({ title: 'In the app', rows: [{ name: a.name, what: a.what }] }) })),
];

/* ---------------- questions ---------------- */

const OVERVIEW = /^(?:help(?: me)?|(?:so )?what (?:all |else |things |stuff )?(?:can|could|do) (?:you|i|this|the chat|the jukebox)(?: all)?(?: (?:do|ask|say|type|request|tell you|ask you))?(?: (?:you|for|here|with (?:you|this|it)|to do|you to do|about|this|to you))*|what are (?:you|your (?:features|abilities|skills|options|capabilities))|what (?:options|features|things) (?:do i|are there|exist|do you) ?(?:have|for me)?|how (?:do|does|can|to) (?:i |you |this |it )?(?:use|work)(?: this| you| it| the chat)?|(?:tell|show) me (?:what|everything|all) (?:you can do|i can (?:ask|do|say)(?: you)?(?: to do)?)|(?:all )?(?:options|capabilities)|(?:tum |tu |aap )?kya (?:kya )?kar (?:sakte|sakta|sakti) (?:ho|hai|hain)|kya (?:kya )?(?:bol|puch|pooch) (?:sakta|sakte|sakti) (?:hu|hoon|hun|hai|hain)|madad)$/;
/** "How do I …": about doing it, never the order to do it. */
const HOW = /^(?:how (?:do|can|could|to|would|should|does)\b|what (?:can|could|all can|else can)\b|(?:can|could) i\b|help\b|what are the ways|ways to|(?:tell|show|teach) me how\b|kaise\b|.* kaise (?:karu|karun|karoon|kare|karte|karna|chalau|use))/;
const LISTS_RE = /\b(all|every|lists?|options?|choices?|available|exist|which|what|whats|what's|kinds?|types?|tell me|explain|describe|name|names|how many|kaun\w*|konse|kya|batao|bata)\b/;
const EXPLAIN = /^(?:what (?:is|are|does|do)|what's|whats|explain|describe|define|tell me (?:about|what)|how (?:do|does|can|to|would|should)|meaning of|help(?: me)? with|(?:can|could) i|where (?:is|are|do|can)|.* (?:kya (?:hai|hota|karta)|kaise|matlab)\b)/;
const FILL = /\b(?:tell me|show me|give me|help me|how many|do you have|do you know|you have|you know|there is|there are|are there|is there|what's|whats|what|which|how|where|tell|list of|lists?|show|give|names?|explain|describe|define|help|can|could|would|should|do|does|did|is|are|be|i|you|u|we|me|my|to|the|a|an|of|for|in|on|with|and|or|all|every|each|full|complete|entire|possible|available|supported|exist|exists|existing|different|options?|choices?|settings?|kinds?|types?|sorts?|ways?|about|mean|means|meaning|work|works|use|using|used|change|set|add|apply|try|ask|say|type|get|make|made|put|turn|build|create|start|find|it|this|that|song|songs|music|more|less|new|have|got|please|plz|pls|kaun|kaunse|kaunsa|konse|konsa|kya|kaise|batao|bata|do|hai|hain|ho|ki|ke|ka|ko|se|saare|sab|mujhe|matlab|karu|karun|karoon|kare|karte|karna|effects?|preset|mode|slider)\b/g;
const ABOUT_ME = /\b(?:can|could|do) (?:i|you|u|we) (?:\w+)/g;
const strip = (t: string, ...rs: RegExp[]) => rs.reduce((x, r) => x.replace(r, ' '), t).replace(/[,/&+-]/g, ' ').replace(/\s+/g, ' ').trim();
const tidy = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/[?!.;:"“”]+/g, ' ').replace(/^(?:hey|hi|hello|ok|okay|so|and|please|plz)\b[ ,]*/, '').replace(/\b(?:please|plz|pls|yaar|bhai)\b/g, ' ').replace(/\s+/g, ' ').trim();

function item(t: string): Guide | null {
  // (the words of the question, off from the ends only: "low cut" keeps its own)
  const lead = /^(?:what (?:is|are|does|do)|what's|whats|explain|describe|define|tell me (?:about|what)|how (?:do|does|can|would|should|to)|meaning of|help(?: me)? with|(?:can|could) i|where (?:is|are|do|can))(?: (?:i|you|we))?(?: (?:use|get|add|apply|change|set|turn on|turn off|turn|make|put|find|start|open|see|more|less|adjust|control|have|do|play with))*(?: (?:the|a|an|my|some))*(?: (?:more|less))? /;
  const tail = /(?: (?:effects?|presets?|mode|sliders?|knobs?|sound|settings?|feel|filter|for|do|does|mean|means|work|works|on|off|up|down|to|this|the|a|my|songs?|music|it|in the chat|here|used|kya|hai|hain|hota|karta|matlab|kaise|kare|karu|karun|karte|use|ka))$/;
  // (one word at a time: "auto filter do" is the Auto Filter)
  for (let w = t.replace(lead, ''), was = ''; w !== was; was = w, w = w.replace(tail, '')) {
    const hit = ITEMS.filter((i) => i.words.test(w));
    if (hit.length) {
      const sections = hit.map((h) => h.section());
      const sound = sections.some((s) => s.title !== 'In the app');
      return { text: `${cap(w)}:`, sections, ...(sound ? { more: [link('effects')] } : {}) };
    }
  }
  return null;
}
const topicOf = (t: string, how: boolean) => TOPICS.find((x) => (!x.how || how) && new RegExp(`\\b(?:${x.words})\\b`).test(t));

/**
 * The answer to a question about the chat or the app, or null. `sure`: nothing else is in the sentence (asked before the
 * model and the other rules); else any question that names a topic (when nothing else understood it).
 */
export function helpFor(text: string, sure = true): Guide | null {
  const t = tidy(text);
  if (!t || t.startsWith('/')) return null;
  if (OVERVIEW.test(t)) return overview();
  const how = HOW.test(t);
  if (EXPLAIN.test(t)) {
    const it = item(t);
    if (it) return it;
  }
  if (!how && !LISTS_RE.test(t)) return null;
  // ("what playlists do I have", "which song is playing": about the music here, not about the chat)
  const topic = topicOf(t, how);
  if (!topic) return null;
  if (sure && strip(t, new RegExp(`\\b(?:${topic.words})\\b`, 'g'), ABOUT_ME, FILL)) return null;
  return topic.guide();
}

/** "/help", "/help effects", "/help phaser". Null: no such topic. */
export function helpAbout(words: string): Guide | null {
  const t = tidy(words);
  if (!t) return overview();
  const topic = TOPICS.find((x) => x.id === t) ?? TOPICS.find((x) => exact(x.words).test(t));
  return topic?.guide() ?? item(`what is ${t}`) ?? helpFor(`help with ${t}`, false);
}
