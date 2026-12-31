import { feelsIn, SOUND_ASK, SOUND_WISH, tuneIn } from './tune';
import { effectsIn, scenesIn } from './wire';
import type { ScreenPanel } from './deps';
import { EFFECT_PRESETS, presetIn } from './effects';
import { SECTIONS, validateCall, type ToolCall } from './schema';

/**
 * M8 WP2: the chat without the model. Two layers:
 *   commands   "/play gym", "/next arijit", "/seek 1:30" ... exact, always available (and how tests drive the tools)
 *   quickParse plain English / Hinglish phrases for the common requests ("skip", "kuch chill bajao", "play X next"),
 *              by rules. Used when the model is off or not downloaded; the WP1 benchmark scores it as the baseline.
 * Both give the same validated ToolCalls the model gives, so everything after this (approval, undo, logging) is shared.
 */
/** `help`: a question about the chat (`about` = the topic, '' = all of it). `own`: something the chat does to itself. */
export type QuickResult = { calls: ToolCall[]; help?: boolean; about?: string; own?: 'undo' | 'clear' };

const call = (name: string, args: Record<string, unknown> = {}): ToolCall | null => {
  const v = validateCall({ name, arguments: args });
  return v.ok ? v.call : null;
};
const calls = (...cs: (ToolCall | null)[]): QuickResult | null => {
  const ok = cs.filter((c): c is ToolCall => !!c);
  return ok.length ? { calls: ok } : null;
};

/** "1:30" -> 90, "90" -> 90, "2 min" -> 120. */
export function parseTime(s: string): number | null {
  const t = s.trim().toLowerCase();
  const mm = /^(\d+):(\d{1,2})$/.exec(t);
  if (mm) return Number(mm[1]) * 60 + Number(mm[2]);
  const n = /^(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes)?$/.exec(t);
  if (!n) return null;
  return Number(n[1]) * (n[2] && n[2].startsWith('m') ? 60 : 1);
}

function seekArgs(s: string): Record<string, unknown> | null {
  const t = s.trim().toLowerCase();
  const step = /^(next|previous|prev|back|restart)(?: section)?$/.exec(t);
  if (step) return { step: step[1] === 'next' ? 'next' : step[1] === 'restart' ? 'restart' : 'previous' };
  const sec = SECTIONS.find((x) => t.replace(/pre[- ]chorus/, 'prechorus').includes(x));
  if (sec) return { section: sec };
  const rel = /^([+-])\s*(.+)$/.exec(t);
  if (rel) {
    const v = parseTime(rel[2]);
    return v === null ? null : { by: rel[1] === '-' ? -v : v };
  }
  const v = parseTime(t);
  return v === null ? null : { seconds: v };
}

/** "/effect …": a preset by its name, else whatever the sound rules know ("dreamy", "robot", "add phaser", "less bass"). */
function effectNamed(rest: string): QuickResult | null {
  if (/^(reset|none|clear)$/i.test(rest)) return calls(call('setEffect', { preset: 'flat' }));
  const p = presetIn(rest, true);
  if (EFFECT_PRESETS.some((x) => x.id === rest.toLowerCase()) || (p && !p.rest.replace(/\b(effects?|presets?|mode|filter|sound|the)\b/g, '').trim())) return calls(call('setEffect', { preset: rest }));
  const t = tuneIn(rest) ?? tuneIn(`make it sound like ${rest}`) ?? tuneIn(`more ${rest}`) ?? tuneIn(`add ${rest}`);
  return calls(t ? call('tuneSound', t as Record<string, unknown>) : call('setEffect', { preset: rest }));
}

/** The exact typed commands. Null when `text` is not a command. */
export function parseCommand(text: string): QuickResult | null {
  const m = /^\/(\w+)\s*(.*)$/s.exec(text.trim());
  if (!m) return null;
  const [, cmd, rest0] = m;
  const rest = rest0.trim();
  const q = rest ? { query: rest } : null;
  switch (cmd.toLowerCase()) {
    case 'help':
    case 'h':
      return { calls: [], help: true, about: rest };
    case 'undo':
    case 'clear':
      return { calls: [], own: cmd.toLowerCase() as 'undo' | 'clear' };
    case 'play':
    case 'p':
      return q ? calls(call('playNow', q)) : calls(call('control', { action: 'resume' }));
    case 'next':
    case 'n':
      return q ? calls(call('queueNext', { ...q, at: 'next' })) : calls(call('control', { action: 'next' }));
    case 'queue':
    case 'add':
      return q && calls(call('queueNext', { ...q, at: 'end' }));
    case 'replace':
      return q && calls(call('replaceQueue', q));
    case 'seek':
    case 'go': {
      const a = seekArgs(rest);
      return a && calls(call('seek', a));
    }
    case 'radio':
      return calls(call('startRadio', rest ? { song: rest } : {}));
    case 'now':
      return calls(call('nowPlaying'));
    case 'find':
    case 'search':
      return q && calls(call('searchLibrary', { query: rest }));
    case 'playlists':
      return calls(call('listPlaylists'));
    case 'open':
      return rest ? calls(call('openPlaylist', { playlist: rest })) : null;
    case 'like':
    case 'similar':
      return calls(call('similarTo', rest ? { song: rest } : {}));
    case 'make':
    case 'temp':
      return q && calls(call('makePlaylist', q));
    case 'save':
      return calls(call('savePlaylist', rest ? { name: rest } : {}));
    case 'skip':
      return calls(call('control', { action: 'next' }));
    case 'prev':
    case 'back':
      return calls(call('control', { action: 'previous' }));
    case 'pause':
    case 'stop':
      return calls(call('control', { action: 'pause' }));
    case 'resume':
      return calls(call('control', { action: 'resume' }));
    case 'show':
    case 'hide':
    case 'toggle': {
      const ps = panelsIn(rest).panels;
      return ps.length ? calls(...ps.map((x) => call('panel', { panel: x, action: cmd.toLowerCase() === 'show' ? 'open' : cmd.toLowerCase() === 'hide' ? 'close' : 'toggle' }))) : null;
    }
    case 'lyrics':
      return calls(call('panel', { panel: 'lyrics', action: /^(off|close|hide)$/i.test(rest) ? 'close' : rest ? 'open' : 'toggle' }));
    case 'close':
      return calls(...(rest ? panelsIn(rest).panels : (['all'] as const)).map((x) => call('panel', { panel: x, action: 'close' })));
    case 'mute':
      return calls(call('mute', { muted: !/^(off|no)$/i.test(rest) }));
    case 'unmute':
      return calls(call('mute', { muted: false }));
    case 'filters':
    case 'preset':
      return calls(call('applyFilters', rest ? { preset: rest } : {}));
    case 'effect':
    case 'fx':
    case 'sound':
      if (!rest) return calls(call('panel', { panel: 'sound', action: 'open' }));
      if (/^(off|on)$/i.test(rest)) return calls(call('setEffect', { on: rest.toLowerCase() === 'on' }));
      return effectNamed(rest);
    default:
      return { calls: [], help: true };
  }
}

/* ---------------- plain phrases, by rules ---------------- */

const MOODS = ['chill', 'calm', 'relax', 'relaxing', 'lofi', 'lo-fi', 'sad', 'happy', 'romantic', 'love', 'party', 'dance', 'energetic', 'upbeat', 'hype', 'workout', 'gym', 'sleep', 'study', 'focus', 'sukoon', 'masti', 'udaas', 'pyaar'];
const VERBS = '(play|put on|put|start|bajao|baja do|chalao|chala do|lagao|laga do|sunao|suna do|queue|add|daalo|daal do)';
const VERB = new RegExp(`\\b${VERBS}\\b`, 'gi');
/** Not global: `.test` on a /g regex keeps its position between calls. */
const HAS_VERB = new RegExp(`\\b${VERBS}\\b`, 'i');
const FILLER = /\b(please|plz|pls|some|something|kuch|koi|me|my|mere|meri|mera|the|a|an|songs?|gaane|gaana|gaano|music|wala|wali|wale|ke|ka|ki|liye|for|to|ek|bhi|and|also|now|abhi)\b/gi;
const clean = (s: string) => s.replace(VERB, ' ').replace(FILLER, ' ').replace(/[?!.,]/g, ' ').replace(/\s+/g, ' ').trim();

/** What to play, from the words left after the verbs: a playlist, a mood, "like X", "by X", or a loose query. */
function targetOf(s: string): Record<string, string> | null {
  const t = s.toLowerCase();
  const like = /\b(?:like|jaisa|jaise|jaisi)\b\s*(.*)$/.exec(t) ?? /^(.*?)\s*\b(?:jaisa|jaise|jaisi)\b/.exec(t);
  if (like) return { like: clean(like[1]) || 'this' };
  const pl = /(.*)\bplaylist\b(.*)/.exec(t);
  if (pl) {
    const name = clean(`${pl[1]} ${pl[2]}`);
    return name ? { playlist: name } : null;
  }
  if (/\bliked\b/.test(t)) return { playlist: 'liked' };
  const by = /\bby\s+(.+)$/.exec(t);
  const rest = clean(t);
  if (by && !rest.startsWith('by')) {
    const song = clean(t.slice(0, by.index));
    if (song) return { song, artist: clean(by[1]) };
    return { artist: clean(by[1]) };
  }
  const mood = MOODS.find((m) => new RegExp(`\\b${m}\\b`).test(t));
  if (mood && rest.split(' ').length <= 3) return { mood };
  return rest ? { query: rest.replace(/^by\s+/, '') } : null;
}

const has = (t: string, re: RegExp) => re.test(t);

/* ---------------- the screen and the sound, by rules ---------------- */
/*
 * Panels match only when NOTHING but the panel's name, open/close words and small words is left ("queue dikhao",
 * "hide the lyrics", "close lyrics and queue"), so "add Starcall to the queue" or "what's playing now" never open
 * anything. Effects match a preset name the same way ("bass badhao", "make it sound like a big hall"); a play word
 * wins unless an effect word is there too or the name can only be an effect (effects.ts `strong`).
 */
const PANEL_TERMS: [ScreenPanel, RegExp][] = [
  ['lyrics', /\b(lyrics?|lyric sheet)\b/],
  ['queue', /\b(play queue|queue|up next)\b/],
  ['nowPlaying', /\b(now[ -]?playing(?: screen| view| page)?|full[ -]?screen(?: player)?|big screen|player screen|player)\b/],
  ['playlists', /\b(playlists(?: tab| page)?|playlist tab)\b/],
  ['sections', /\b(song sections|sections?)\b/],
  ['sound', /\b(sound panel|sound settings|sound effects|sound|effects? panel|effects?|fx|equali[sz]er|eq|audio settings)\b/],
];
const SEEK_BAR = /\b(on|in) (the )?(seek ?bar|progress bar|bar)\b|\b(seek ?bar|progress bar)\b/g;
const TOGGLE_W = /\b(toggle|flip)\b/;
const CLOSE_W = /\b(close|hide|dismiss|exit|leave|turn off|switch off|disable|off|band|bandh|hatao|hata do|get rid of|minimi[sz]e|collapse|no)\b/;
const UI_FILLER =
  /\b(toggle|flip|close|hide|dismiss|exit|leave|turn off|switch off|disable|off|band|bandh|hatao|hata do|get rid of|minimi[sz]e|collapse|no|open|show|display|bring up|pull up|view|see|go to|take me to|switch to|dikhao|dikha do|dikhaao|dikhana|kholo|khol do|enable|turn on|switch on|on|chalu|the|my|meri|mera|mere|a|an|please|plz|pls|panel|card|tab|page|screen|window|popup|karo|kar do|kardo|do|de|ko|it|now|abhi|again|me|and|aur|can you|could you|i want to|i wanna|let me|wala|wali|full)\b/g;
const leftover = (s: string, re: RegExp) => s.replace(re, ' ').replace(/[,&+]/g, ' ').replace(/\s+/g, ' ').trim();

/** Every panel named in `s`, in order, and what is left once they are taken out. */
function panelsIn(s: string): { panels: ScreenPanel[]; rest: string } {
  let rest = ` ${s.toLowerCase()} `.replace(SEEK_BAR, ' ');
  const found: { p: ScreenPanel; at: number }[] = [];
  for (const [p, re] of PANEL_TERMS) {
    const m = re.exec(rest);
    if (!m) continue;
    found.push({ p, at: m.index });
    rest = rest.replace(new RegExp(re.source, 'g'), ' ');
  }
  return { panels: found.sort((a, b) => a.at - b.at).map((f) => f.p), rest };
}

const FX = '(?:sound effects?|effects?|fx|eq|equali[sz]er)';
const FX_OFF = new RegExp(`^(?:(?:turn|switch|put) off (?:the |all |my )?${FX}|(?:disable|bypass) (?:the |all )?${FX}|(?:the |all )?${FX} (?:off|band(?: karo| kar do)?|bandh karo|disable|bypass)|no ${FX}|without ${FX}|original sound|bypass)$`);
const FX_ON = new RegExp(`^(?:(?:turn|switch|put) on (?:the |my )?${FX}|enable (?:the )?${FX}|(?:the )?${FX} (?:on|back on|chalu(?: karo| kar do)?|enable)|${FX} wapas (?:on|chalu)(?: karo)?)$`);
const FX_RESET = new RegExp(
  `^(?:(?:reset|clear|remove|undo all)(?: all)?(?: the| my)? (?:sound|${FX}|presets?|sound settings)(?: to flat)?|(?:sound|${FX}) (?:reset|hatao|hata do|clear|remove)(?: karo| kar do)?|reset|back to normal(?: sound)?|normal sound|flat sound|set (?:it |the sound |sound )?(?:to |back to )?flat)$`,
);
const FX_CUE = /\b(effects?|preset|filter|mode|eq|make it sound|sound like|sounds like|turn on|switch to|apply|set)\b/;
const FX_STRONG_CUE = /\b(effects?|preset|filter|mode|eq|make it sound)\b/;
const FX_FILLER =
  /\b(turn on|switch on|switch to|switch|set|apply|use|add|give me|give|make it sound like|make it sound|make it|make|sound like|sounds like|like|in|inside|a|an|the|effects?|presets?|mode|filter|sound|please|plz|pls|karo|kar do|kardo|do|lagao|laga do|chalao|chala do|daalo|daal do|put on|put|play|on|it|it's|its|it is|to|with|thoda|more|zyada|jyada|badhao|badha do|increase|boost|up|wala|wali|vala|ka|ki|ke|now|abhi|eq|off|band|bandh|hatao|hata do|remove|disable|turn off|turn|we're|were|are|is|i'm|im|me|my|audio|voice)\b/g;

/*
 * Mute (2026-12-13, "sound off closes the Sound card, users mean mute"): "sound off", "mute", "awaaz band karo" mute the
 * player; "sound on", "unmute" bring it back. "Close the sound card", "hide sound", "close effects" still close the card,
 * and "effects off" still turns the effects off. "Music band karo" / "band karo" stay pause.
 */
const POLITE = /^(?:please |plz |pls |can you |could you )?(.*?)(?: please| plz| pls)?$/;
const AWAAZ = '(?:awaaz|awaz|aawaz|avaaz|avaz|aavaz)';
const MUTE_RE = new RegExp(
  `^(?:mute(?: it| this| that| everything| the (?:sound|music|song|audio|player|volume|app))?(?: karo| kar do)?|(?:the )?(?:sound|audio|volume) (?:off|mute|band|bandh)(?: karo| kar do)?|(?:turn|switch|put) off (?:the )?(?:sound|audio|volume)|(?:turn|switch) (?:the )?(?:sound|audio|volume) off|no sound|silence(?: it| the music)?|silent(?: karo| kar do)?|${AWAAZ} (?:band|bandh|off|mute)(?: karo| kar do)?|volume (?:to )?(?:zero|0))$`,
);
const UNMUTE_RE = new RegExp(
  `^(?:unmute(?: it| this| that| everything| the (?:sound|music|song|audio|player|volume|app))?(?: karo| kar do)?|(?:the )?(?:sound|audio|volume) (?:on|back|back on|wapas|wapas on|wapas chalu|chalu)(?: karo| kar do)?|(?:turn|switch|put) on (?:the )?(?:sound|audio|volume)|(?:turn|switch) (?:the )?(?:sound|audio|volume) (?:back )?on|bring (?:the )?sound back|${AWAAZ} (?:wapas )?(?:on|chalu|lao|do)(?: karo| kar do)?)$`,
);

/*
 * Moving by song section (2026-12-13, "go to the next section" was misparsed as a queue request): a section word, a
 * direction, and nothing else but small words. "Go to the chorus" / "drop pe le chalo" stay seek-to-a-named-section.
 */
const SEC_WORD = /\b(sections?|parts?|hissa|hisse|hisso)\b/;
const SEC_FILLER =
  /\b(go|jump|skip|move|take me|bring me|to|the|this|that|current|a|one|please|plz|pls|pe|par|chalo|le chalo|jao|karo|kar do|can you|could you|let's|lets|of the song|in the song|song's|song|me|sections?|parts?|hissa|hisse|hisso|next|agla|agle|ahead|forward|aage|previous|prev|pichla|pichhla|pichle|back|peeche|restart|again|replay|start of|beginning of|shuru|from|se|wala|wali|ko)\b/g;
function sectionStep(t: string): 'next' | 'previous' | 'restart' | null {
  if (!SEC_WORD.test(t) || leftover(t, SEC_FILLER)) return null;
  if (/\b(restart|again|replay|start of|beginning of|shuru)\b/.test(t)) return 'restart';
  if (/\b(previous|prev|pichla|pichhla|pichle|back|peeche)\b/.test(t)) return 'previous';
  if (/\b(next|agla|agle|skip|ahead|forward|aage)\b/.test(t)) return 'next';
  return null;
}

/**
 * The screen, sound effects, mute and section steps from plain words, or null. The app runs these BEFORE the model too
 * (engine.ts): they match only when nothing else is in the sentence, and the model mixed up "close now playing" (the
 * screen) with its nowPlaying question tool.
 */
export function uiQuick(text: string): QuickResult | null {
  const t = text.trim().toLowerCase().replace(/[’']/g, "'");
  return t && !t.startsWith('/') ? uiParse(t) : null;
}

/** UI actions (the screen, sound effects) from plain words, or null. Runs before the music rules. */
function uiParse(t0: string): QuickResult | null {
  const t = t0.replace(/[?!]+|\.(?!\d)/g, ' ').replace(/\s+/g, ' ').trim();
  // M11 WP3 saved filters: "apply my gym filters", "use the focus filters", "gym filters lagao", "show my saved filters".
  // Plural "filters" (or "filter preset") only: "apply the lo-fi filter" stays a sound effect.
  const pf = /^(?:please |can you |could you )?(?:apply|use|load|switch to|put on|set|turn on)\s+(?:my\s+|the\s+)?(?:saved\s+)?(.+?)\s+(?:filters|filter preset|preset filters)$/.exec(t) ?? /^(?:my\s+)?(.+?)\s+filters\s+(?:lagao|laga do|chalao|chala do|apply karo|apply kar do)$/.exec(t);
  if (pf && !/^(?:sound|audio|effects?|fx|eq|all|these|those|the)$/.test(pf[1])) return calls(call('applyFilters', { preset: pf[1] }));
  if (/^(?:show |list |what are )?(?:my |the )?(?:saved filters|filter presets)$/.test(t)) return calls(call('applyFilters', {}));
  // "close", "close everything", "sab hatao".
  if (/^(?:close|hide|dismiss)(?: it| that| this| everything| all| all of (?:it|them)| (?:all )?(?:the )?(?:panels?|popups?|popovers?))?(?: please)?$|^(?:sab|sabhi|sab kuch) (?:close|hatao|hata do)(?: karo| kar do)?$|^close karo$/.test(t))
    return calls(call('panel', { panel: 'all', action: 'close' }));
  // Effects on / off / reset (before the panels: "effects off" turns effects off, it does not close the panel).
  if (FX_OFF.test(t)) return calls(call('setEffect', { on: false }));
  if (FX_ON.test(t)) return calls(call('setEffect', { on: true }));
  if (FX_RESET.test(t)) return calls(call('setEffect', { preset: 'Flat' }));
  // Mute / unmute (before the panels: "sound off" mutes, it does not close the Sound card).
  const bare = POLITE.exec(t)![1];
  if (MUTE_RE.test(bare)) return calls(call('mute', { muted: true }));
  if (UNMUTE_RE.test(bare)) return calls(call('mute', { muted: false }));
  // "Next section", "skip this section", "previous section", "this section again".
  const step = sectionStep(t);
  if (step) return calls(call('seek', { step }));
  // "what's next": the queue card answers it (it lists what comes next too).
  if (/^(?:what'?s|what is|whats) (?:up )?next$|^(?:aage|next|agla) kya (?:hai|h|baj raha hai|bajega)$|^up next$/.test(t)) return calls(call('panel', { panel: 'queue', action: 'open' }));
  // Panels.
  const { panels, rest } = panelsIn(t);
  if (panels.length && !leftover(rest, UI_FILLER)) {
    const action = TOGGLE_W.test(t) ? 'toggle' : CLOSE_W.test(rest) ? 'close' : 'open';
    // One sentence opening one panel and closing another is beyond the rules.
    if (panels.length > 1 && CLOSE_W.test(rest) && /\b(open|show|dikhao|kholo)\b/.test(rest)) return null;
    return calls(...panels.map((p) => call('panel', { panel: p, action })));
  }
  // The sliders: "less bass", "pan left", "make it dreamy and far away". (Named presets below keep their own words:
  // "more bass" is Bass boost, "make it sound like a hall" is Big hall.)
  const named = presetIn(t, FX_CUE.test(t));
  // ("make it sound underwater" is built as wired effects; "underwater" by itself is the preset)
  const place = SOUND_ASK.test(t) && scenesIn(bare).found.length > 0;
  const ask = asking(t0.toLowerCase().replace(/[?!]+|\.(?!\d)/g, ', '));
  if (isQuestion(t) ? false : place || !(named && !leftover(named.rest, FX_FILLER) && !/\b(less|kam|reduce|lower|without|no)\b/.test(t))) {
    const tn = tuneIn(bare);
    if (tn && (!(tn.feel || tn.scene) || (SOUND_ASK.test(ask) && ASKED.test(ask)) || (tn.scene && /\b(effects?|mode|filter|voice)\b/.test(t)))) return calls(call('tuneSound', tn as Record<string, unknown>));
  }
  // A place named among words the rules do not know ("I want it to sound like a robot is singing"): it was named, so it is
  // surer than the model. Not when something is said against it, or about a slider too.
  const there = scenesIn(bare);
  // ("find songs that sound like disco", "skip this, it's too harsh", "who sings this? it sounds haunted": not about the sound)
  // (what is left beside the scene's own words: "a live show" is one)
  const other = isQuestion(t) || /\b(?:find|search|show|songs|playlists?|queue|skip|next(?! (?:door|room))|dhundo|dhoondo)\b/.test(there.rest);
  // What people complain about has one cure each.
  const plain = !other && /\b(sounds?|music|song|it|this|is|voice)\b/.test(t) && !has(t, HAS_VERB) && !/\b(not|isn't|less|more|never)\b/.test(t);
  if (plain && /\btoo (?:harsh|sharp|shrill|tinny|bright|piercing)\b/.test(t)) return calls(call('tuneSound', { less: ['treble'] }));
  if (plain && /\btoo (?:boomy|muddy|bassy|heavy)\b/.test(t)) return calls(call('tuneSound', { less: ['bass'] }));
  if (plain && SOUND_WISH.test(t) && /\b(?:next door|next room|other room|neighbou?rs?)\b/.test(t)) return calls(call('tuneSound', { feel: ['next room'] }));
  if (!other && scenesIn(ask).found.length && (SOUND_ASK.test(ask) || SOUND_WISH.test(ask) || /\b(?:sound|music) should\b/.test(ask)) && ASKED.test(ask) && !has(t, HAS_VERB) && !AGAINST.test(t.replace(/\bon and off\b/g, '')) && !NOT.test(t) && !/\b(less|more|extra|boost|instead|undo)\b/.test(t)) {
    const { feels } = feelsIn(there.rest);
    return calls(call('tuneSound', { scene: there.found, ...(feels.length ? { feel: feels } : {}) }));
  }
  // A preset by name.
  const verb = has(t, HAS_VERB);
  const hit = presetIn(t, FX_CUE.test(t));
  if (!hit || (verb && !hit.strong && !FX_STRONG_CUE.test(t))) return null;
  if (/\b(less|kam|reduce|lower|without)\b/.test(t)) return null;
  if (leftover(hit.rest, FX_FILLER)) return null;
  const off = /\b(off|band|bandh|hatao|hata do|remove|disable|turn off)\b/.test(t);
  return calls(call('setEffect', { preset: off ? 'Flat' : hit.preset.name }));
}

/** The rules for sounds act on a request only, never on a remark ("it sounds choppy"), a question or a "get rid of". */
const ASKED = /\b(make|change|get|have (?:it|this)|turn|want|wish|should|could|would|can|give|put|needs?|has to|i'd (?:like|love)|let|isko|ise|gaane ko|sound (?:like|more|less)|sounding|chahiye|karo|kar do|banao|bana do)\b/;
const ASKED_FX = /^with\b|\bon(?: please)?[ ?.!]*$|\b(?:turn|switch) (?:\w+ ){0,3}on\b|\b(enable|put|add|give|want|needs?|i'd (?:like|love)|use|apply|make|try|lagao|laga do|dalo|daalo|karo|kar do|chahiye)\b/;
// ("is gaane ko" = "this song"; "kya aap … sakte ho" and "make it like someone who is drunk" ask for something: no questions)
const QUESTION = /^(?:is(?! (?:(?:gaan[ae]|gan[ae]|song|music|sound|audio|awaaz) (?:ko|pe|par|me|mein|ka|ki|ke)|par|pe|me|mein|ko|awaaz)\b)|are|does|did|was|has|have (?:you|they|we|i)|when|where|how)\b|\b(?:who|what|which|why|kaun|kaunsa|kaise|kya)\b/;
const REQUEST = /^(?:please |can you |could you )?(?:make|turn|change|put|add|give|have|get) (?!me\b)|\b(?:sakt[aei]|doge|karoge|do ge)\b/;
export const isQuestion = (t: string) => QUESTION.test(t) && !REQUEST.test(t);
const AGAINST = /\b(off|disable|get rid|take (?:it |this |that |the )?(?:away|out|off)|remove|stop|kill|without|no|hatao|hata do|band (?:karo|kar do|kardo)|bandh)\b/;
/** "it sounds choppy" tells, it does not ask: what is left when that is taken out. */
const asking = (t: string) => t.replace(/(\b(?:make|change|so|that|sure|want|wish) )?\b\w+ sounds\b[^,.;!]*/g, (all, req?: string) => (req ? all.replace(/ sounds\b/, ' sound') : ' '));
const NOT = /\b(not|don't|dont|doesn't|never|isn't|mat|nahi)\b/;

/** Plain words to calls, or null when the rules do not know (the model, if on, is asked instead). */
export function quickParse(text: string): QuickResult | null {
  const cmd = parseCommand(text);
  if (cmd) return cmd;
  const t = text.trim().toLowerCase().replace(/[’']/g, "'");
  if (!t) return null;
  const ui = uiParse(t);
  if (ui) return ui;
  if (SOUND_WISH.test(t) && !has(t, HAS_VERB)) return null;
  // "Put a nice swirly phaser on this": "put" plays nothing here. (A chorus can be a part of the song.)
  const fx = effectsIn(t).found.filter((x) => x !== 'chorus');
  if (fx.length && has(t, /\b(sound|effects?|it|this|on|off)\b/) && !has(t.replace(/\bis (?:song|gaan[ae]) (?:me|mein|pe|par|ko)\b/, ' '), /\b(play|bajao|chalao|queue|songs?|gaan[ae]|playlist|find|search)\b/)) {
    if (isQuestion(t) || NOT.test(t)) return null;
    if (AGAINST.test(t)) return calls(call('tuneSound', { remove: fx }));
    if (has(t, /\b(too (?:much|many|strong|loud|heavy)|less|reduce|lower|softer|kam|zyada hai)\b/)) return calls(call('tuneSound', { ease: fx }));
    return ASKED_FX.test(t) ? calls(call('tuneSound', { add: fx })) : null;
  }
  // Two requests: "play X, then Y" / "X bajao, uske baad Y".
  const two = /^(.*?)(?:,?\s*\bthen\b|,?\s*\buske baad\b|,?\s*\bphir\b)\s+(.+)$/.exec(t);
  if (two && has(two[1], HAS_VERB)) {
    const a = quickParse(two[1]);
    const b = targetOf(two[2]);
    const q = b && call('queueNext', { ...b, at: 'next' });
    if (a && a.calls.length && q) return { calls: [...a.calls, q] };
  }
  // Questions and looking.
  // (Not when it starts with an order: "clear what's coming up and…" is not a question.)
  if (!/^(clear|empty|replace|queue|add|put|play|skip)\b/.test(t) && has(t, /\b(what'?s playing|what is playing|what'?s on|what song|what'?s this song|which song|kaunsa|kaun sa|konsa|who sings|who is singing|now playing|how long is|kya chal|coming up|up next|what'?s next)\b/)) return calls(call('nowPlaying'));
  if (has(t, /\bplaylists\b/) && !has(t, HAS_VERB)) return calls(call('listPlaylists'));
  const open = /^(?:open|show)\s+(?:my\s+|the\s+)?(.+?)\s*playlist$/.exec(t) ?? /^(.+?)\s*playlist\s+(?:kholo|khol do|dikhao)$/.exec(t);
  if (open) return calls(call('openPlaylist', { playlist: clean(open[1]) }));
  const find = /^(?:find|search(?: for)?|do i have|look for|dhundo|dhoondo)\s+(?:songs?\s+by\s+)?(.+?)\??$/.exec(t);
  if (find) return calls(call('searchLibrary', { query: find[1] }));
  // M11 WP1: "save this queue as Late Night", "save the queue", "save everything this session as a playlist".
  if (/^(?:please |can you |could you )?save\b/.test(t) && has(t, /\b(queue|session)\b/)) {
    const from = has(t, /\b(session|everything)\b/) ? 'session' : 'queue';
    const nm = /\bas\s+(?:an?\s+)?(?:playlist\s*)?(?:(?:called|named)\s+)?(.*)$/i.exec(text.trim());
    const name = nm?.[1]?.replace(/[.!?]+$/, '').trim();
    return calls(call('savePlaylist', name && !/^(?:an?\s+)?playlist$/i.test(name) ? { name, from } : { from }));
  }
  if (has(t, /\b(save)\b.*\bplaylist\b|\bsave (it|that|this)\b/)) {
    const name = /\bas\s+(.+)$/.exec(text.trim());
    return calls(call('savePlaylist', name ? { name: name[1].trim() } : {}));
  }
  if (has(t, /\b(make|create|banao|bana do)\b/) && has(t, /\bplaylist\b/)) {
    const tg = targetOf(t.replace(/\b(make|create|banao|bana do|temporary|temp|ek|of|ki|playlist)\b/g, ' '));
    return tg && calls(call('makePlaylist', tg));
  }
  if (has(t, /\b(show|dikhao)\b/) && has(t, /\b(like this|is jaise|similar)\b/)) return calls(call('similarTo'));
  // Controls.
  if (has(t, /^(skip|next|agla|agla gaana|skip this( song)?|next song|agla gaana (chalao|lagao|bajao))$/)) return calls(call('control', { action: 'next' }));
  if (has(t, /^(previous|prev|back|pichla|go back to the previous song|previous song|pichla gaana.*)$/)) return calls(call('control', { action: 'previous' }));
  if (has(t, /^(pause|stop|ruko|roko|band karo|gaana roko|pause the music|stop the music)$/)) return calls(call('control', { action: 'pause' }));
  if (has(t, /^(resume|continue|play again|chalu karo|wapas chalu karo|unpause)$/)) return calls(call('control', { action: 'resume' }));
  // Seeking.
  const to = /\b(?:jump|go|skip|seek)\s+to\s+(\d+:\d{2}|\d+\s*(?:s|sec|seconds?|m|min|minutes?)?)$/.exec(t);
  if (to) return calls(call('seek', { seconds: parseTime(to[1]) }));
  const fwd = /\b(?:skip ahead|forward|aage(?: karo)?|skip)\s+(\d+(?:\.\d+)?\s*(?:s|sec|seconds?|m|min|minutes?))\b/.exec(t) ?? /(\d+(?:\.\d+)?\s*(?:s|sec|seconds?|second|m|min|minutes?))\s+aage/.exec(t);
  if (fwd) return calls(call('seek', { by: parseTime(fwd[1]) }));
  const back = /\b(?:back|rewind|peeche(?: karo)?)\s+(\d+(?:\.\d+)?\s*(?:s|sec|seconds?|m|min|minutes?))\b/.exec(t) ?? /(\d+(?:\.\d+)?\s*(?:s|sec|seconds?|second|m|min|minutes?))\s+(?:peeche|back)/.exec(t);
  if (back) return calls(call('seek', { by: -(parseTime(back[1]) ?? 0) }));
  // ("instrumental" is also a kind of song: only as a place to go to)
  const at = t.replace(/\bpre[- ]chorus\b/, 'prechorus'), sec = SECTIONS.find((x) => new RegExp(x === 'instrumental' ? '\\b(?:skip|jump|go|take me) to (?:the |next )*instrumental(?: part| section| break)?$' : `\\b${x}\\b`).test(at));
  if (sec && has(t, /\b(skip|jump|go|le chalo|pe|par|to)\b/)) return calls(call('seek', { section: sec }));
  if (has(t, /\bstart of the song\b|\bshuru se\b/)) return calls(call('seek', { seconds: 0 }));
  // Radio.
  if (has(t, /\bradio\b/)) {
    const song = clean(t.replace(/\b(radio|start|from|a|this song|this|jaisa|jaisi|jaise|chalao)\b/g, ' '));
    return calls(call('startRadio', song ? { song } : {}));
  }
  // Queue / replace / play.
  if (has(t, /\b(replace|instead)\b/)) {
    const tg = targetOf(t.replace(/\b(replace the queue with|replace|clear what's coming up and|clear|queue|instead|with)\b/g, ' '));
    return tg && calls(call('replaceQueue', tg));
  }
  const end = has(t, /\b(to the queue|at the end|end of the queue|queue mein daalo)\b/);
  const next = has(t, /\b(next|after this( song| one)?|iske baad|is ke baad|baad mein|later|next mein)\b/);
  if (end || next || /^queue\b/.test(t)) {
    const tg = targetOf(t.replace(/\b(add|to the queue|at the end of the queue|at the end|end of the queue|queue mein daalo|queue|next mein|next|after this song|after this one|after this|iske baad|is ke baad|baad mein|later|put)\b/g, ' '));
    return tg && calls(call('queueNext', { ...tg, at: end ? 'end' : 'next' }));
  }
  if (has(t, HAS_VERB) || has(t, /\bshuffle\b/)) {
    const tg = targetOf(t.replace(/\bshuffle\b/g, ' '));
    return tg && calls(call('playNow', tg));
  }
  return null;
}
