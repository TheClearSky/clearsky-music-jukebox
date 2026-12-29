import { effectsIn, scenesIn, type Wiring } from './wire';
import { EQ_FREQS, EQ_MAX_DB, FLAT, HIGHCUT, LOWCUT, PITCH_MAX, SoundSchema, type Sound } from '@/player/sound';

/**
 * The chat on the Sound sliders ("make it dreamy and far away", "a bit less bass", "pan left"). Two ways in, one result
 * (a whole Sound, applied like a hand on the sliders, so Undo and the panel need nothing new):
 *   feels    ready-made pieces, each a few sliders. They mix: "dreamy" and "far away" together are one sound. The chat's
 *            model is small: it picks pieces by name instead of inventing numbers.
 *   sliders  one slider set to a value, or moved a step ("more" / "less").
 * A feel starts from Flat, as a preset does; sliders alone start from what is set now.
 * What sliders cannot do ("underwater", "like a robot", "add a phaser") is wired as Advanced Effects: wire.ts.
 */
const KNOBS = {
  bass: { name: 'bass', w: [1, 1, 0.8, 0.4, 0, 0, 0, 0, 0, 0], step: 3, unit: 'dB' },
  mids: { name: 'mids', w: [0, 0, 0, 0.4, 1, 1, 0.8, 0.2, 0, 0], step: 3, unit: 'dB' },
  vocals: { name: 'vocals', w: [0, 0, 0, 0, 0.4, 0.9, 1, 0.7, 0, 0], step: 3, unit: 'dB' },
  treble: { name: 'treble', w: [0, 0, 0, 0, 0, 0, 0.3, 0.8, 1, 1], step: 3, unit: 'dB' },
  reverb: { name: 'reverb', key: 'reverb', step: 0.15, unit: '%' },
  room: { name: 'room size', key: 'room', step: 0.2, unit: '%' },
  echo: { name: 'echo', key: 'echo', step: 0.12, unit: '%' },
  grit: { name: 'grit', key: 'drive', step: 0.15, unit: '%' },
  width: { name: 'width', key: 'width', step: 0.3, unit: '%' },
  pan: { name: 'pan', key: 'pan', step: 0.3, unit: 'pan' },
  speed: { name: 'speed', key: 'speed', step: 0.05, unit: '%' },
  pitch: { name: 'pitch', key: 'pitch', step: 1, unit: 'st' },
} as const satisfies Record<string, { name: string; step: number; unit: string } & ({ w: readonly number[] } | { key: keyof Sound })>;
export type Knob = keyof typeof KNOBS;
export const KNOB_NAMES = Object.keys(KNOBS) as Knob[];

type Piece = Partial<Omit<Sound, 'eq' | 'on' | 'preset'>> & { bass?: number; mids?: number; vocals?: number; treble?: number };
/** Made by hand; every value stays well inside what the slider allows, so two or three together still sound right. */
export const FEELS = {
  dreamy: { reverb: 0.45, room: 0.75, echo: 0.18, echoTime: 0.45, width: 1.4, highcut: 11000, treble: -1 },
  'far away': { reverb: 0.5, room: 0.8, lowcut: 180, highcut: 5000, width: 0.7 },
  'next room': { highcut: 650, bass: 2, reverb: 0.15, width: 0.3 },
  close: { reverb: 0, echo: 0, vocals: 2, width: 0.9 },
  warm: { bass: 2, mids: 1, treble: -3, drive: 0.08 },
  dark: { treble: -5, bass: 2, highcut: 7000 },
  bright: { treble: 4 },
  soft: { treble: -3, vocals: -1, reverb: 0.15 },
  punchy: { bass: 4, vocals: 1.5, treble: 2, drive: 0.1 },
  epic: { bass: 4, reverb: 0.35, room: 0.85, width: 1.5, treble: 2 },
  spacious: { width: 1.7, reverb: 0.3, room: 0.7 },
  spinning: { autoPan: true, reverb: 0.2, room: 0.6 },
  dirty: { drive: 0.5, mids: 2 },
  telephone: { lowcut: 500, highcut: 3000, drive: 0.2, width: 0 },
  vintage: { lowcut: 150, highcut: 5500, drive: 0.25, width: 0.4, mids: 1.5 },
  slow: { speed: 0.88, keepPitch: false },
  fast: { speed: 1.15, keepPitch: false },
} as const satisfies Record<string, Piece>;
export type Feel = keyof typeof FEELS;
export const FEEL_NAMES = Object.keys(FEELS) as Feel[];

const FEEL_WORDS: Record<Feel, string> = {
  dreamy: 'dreamy|dreamlike|dream like|like a dream|ethereal|floaty|hazy|sapno jaisa|sapne jaisa',
  'far away': 'far away|faraway|far off|distant|from far|from a distance|door se|dur se|door|dur',
  'next room': '(?:from |in )?(?:the )?(?:next room|next door|neighbou?rs?|another room|other room)|behind (?:a |the )?(?:wall|door)|muffled|outside (?:a |the )?club',
  close: 'close|closer|intimate|up close|in my ear|dry|paas',
  warm: 'warm|warmer|cosy|cozy|analog|analogue',
  dark: 'dark|darker|moody|gloomy',
  bright: 'sparkly|airy|shiny|sparkling',
  soft: 'soft|softer|gentle|gentler|smooth|smoother|mellow|naram',
  punchy: 'punchy|punchier|powerful|energetic|hard hitting|zordaar|zordar|dhamakedaar',
  epic: 'epic|cinematic|huge|massive|grand|like a movie',
  spacious: 'spacious|open|wider|wide|big|bigger|roomy|3d|surround',
  spinning: '8d|8d audio|spinning|rotating|around my head|moving around|ghumta hua|circling',
  dirty: 'dirty|gritty|distorted|crunchy|rough|raw',
  telephone: 'telephone|phone call|over the phone|on the phone|walkie talkie|megaphone',
  vintage: 'vintage|old|old school|retro|vinyl|gramophone|purana',
  slow: 'slow|slower|slowed|dheere|dheema|slow motion',
  fast: 'fast|faster|quick|quicker|tez',
};
const KNOB_WORDS: Record<Knob, string> = {
  bass: 'bass|low end|lows|sub', mids: 'mids|middle|midrange', vocals: 'vocals?|voice|singing|awaaz|singer', treble: 'treble|highs|high end|sharpness|hiss',
  reverb: 'reverb|reverberation|goonj', room: 'room size|room', echo: 'echo(?:es)?|delay', grit: 'grit|distortion|drive|overdrive|saturation',
  width: 'width|stereo width|stereo', pan: 'pan(?:ning)?|balance', speed: 'speed|tempo', pitch: 'pitch|key',
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const LIMIT: Partial<Record<keyof Sound, readonly [number, number]>> = { width: [0, 2], pan: [-1, 1], speed: [0.5, 1.5], pitch: [-PITCH_MAX, PITCH_MAX] };
const r2 = (v: number) => Math.round(v * 100) / 100;

const eqOf = (s: Sound, w: readonly number[]) => s.eq[w.indexOf(Math.max(...w))];
/** The slider's value in the words' own units: dB, percent, semitones, pan -100 to 100. */
export function knobValue(s: Sound, k: Knob): number {
  const d = KNOBS[k];
  if ('w' in d) return eqOf(s, d.w);
  const v = s[d.key] as number;
  return d.unit === 'st' ? v : Math.round(v * 100);
}
/** Move by `by` (dB, or the slider's own 0-1 scale, or semitones). */
function move(s: Sound, k: Knob, by: number): Sound {
  const d = KNOBS[k];
  if ('w' in d) return { ...s, eq: s.eq.map((g, i) => clamp(Math.round((g + by * d.w[i]) * 2) / 2, -EQ_MAX_DB, EQ_MAX_DB)) };
  const [lo, hi] = LIMIT[d.key] ?? [0, 1];
  return { ...s, [d.key]: r2(clamp((s[d.key] as number) + by, lo, hi)) };
}
const setTo = (s: Sound, k: Knob, value: number) => move(s, k, KNOBS[k].unit === 'dB' || KNOBS[k].unit === 'st' ? value - knobValue(s, k) : (value - knobValue(s, k)) / 100);

export type Tune = Wiring & {
  feel?: readonly Feel[];
  more?: readonly Knob[];
  less?: readonly Knob[];
  /** "a bit" 0.5, "a lot" 2. */
  amount?: number;
  autoPan?: boolean;
  /** Hz; 20 and 20000 are off. */
  lowcut?: number;
  highcut?: number;
  /** Seconds. */
  echoTime?: number;
} & Partial<Record<Knob, number>>;

/** Does it move a slider (or only wires)? */
export const slides = ({ scene: _s, add: _a, remove: _r, ease: _e, amount: _n, ...rest }: Tune) => Object.values(rest).some((v) => v !== undefined && !(Array.isArray(v) && !v.length));

/** Several pieces as one sound: tone adds up, effects take the strongest, the narrower cut wins. */
function blend(feels: readonly Feel[]): Sound {
  let s: Sound = { ...FLAT, eq: EQ_FREQS.map(() => 0) };
  for (const f of feels) {
    const p: Piece = FEELS[f];
    for (const k of ['bass', 'mids', 'vocals', 'treble'] as const) if (p[k]) s = move(s, k, p[k]);
    s = {
      ...s,
      reverb: Math.max(s.reverb, p.reverb ?? 0), echo: Math.max(s.echo, p.echo ?? 0), drive: Math.max(s.drive, p.drive ?? 0),
      room: p.room === undefined ? s.room : Math.max(p.room, s.reverb ? s.room : 0), echoTime: p.echoTime ?? s.echoTime,
      width: p.width === undefined ? s.width : s.width === 1 ? p.width : r2((s.width + p.width) / 2),
      lowcut: Math.max(s.lowcut, p.lowcut ?? LOWCUT.min), highcut: Math.min(s.highcut, p.highcut ?? HIGHCUT.max),
      autoPan: s.autoPan || !!p.autoPan, speed: p.speed ?? s.speed, keepPitch: p.keepPitch ?? s.keepPitch,
    };
  }
  return s;
}

export function tune(now: Sound, t: Tune): Sound {
  // (while the effects are off, what is stored is not what is heard)
  let s: Sound = t.feel?.length ? blend(t.feel) : now.on ? now : { ...FLAT };
  for (const k of KNOB_NAMES) if (t[k] !== undefined) s = setTo(s, k, t[k]);
  const by = t.amount ?? 1;
  for (const k of t.more ?? []) s = move(s, k, KNOBS[k].step * by);
  for (const k of t.less ?? []) s = move(s, k, -KNOBS[k].step * by);
  if (t.autoPan !== undefined) s = { ...s, autoPan: t.autoPan };
  if (t.lowcut !== undefined) s = { ...s, lowcut: clamp(t.lowcut, LOWCUT.min, LOWCUT.max) };
  if (t.highcut !== undefined) s = { ...s, highcut: clamp(t.highcut, HIGHCUT.min, HIGHCUT.max) };
  if (t.echoTime !== undefined) s = { ...s, echoTime: clamp(t.echoTime, 0.05, 1), echo: s.echo || 0.25 };
  // (said, also when there is none: wired effects that were off must not come back with it)
  return { ...SoundSchema.parse({ ...s, on: true, preset: 'custom' }), graph: now.on ? now.graph : undefined };
}

const sign = (v: number) => (v > 0 ? `+${v}` : `${v}`.replace('-', '−'));
const show = (s: Sound, k: Knob) => {
  const v = knobValue(s, k), { name, unit } = KNOBS[k];
  if (unit === 'pan') return v === 0 ? 'pan in the middle' : `pan ${Math.abs(v)} % ${v < 0 ? 'left' : 'right'}`;
  return unit === 'dB' ? `${name} ${sign(v)} dB` : unit === 'st' ? `pitch ${sign(v)}` : `${name} ${v} %`;
};
const hz = (v: number) => (v >= 1000 ? `${r2(v / 1000)} kHz` : `${Math.round(v)} Hz`);
/** What changed, for the card: "reverb 45 %, echo 18 %, width 140 %". */
export function changes(a: Sound, b: Sound): string[] {
  const out: string[] = [];
  // (vocals, mids and treble share bands: only the ones asked for by name or moved the most say so)
  for (const k of KNOB_NAMES) if (knobValue(a, k) !== knobValue(b, k) && !(k === 'vocals' && knobValue(a, 'mids') !== knobValue(b, 'mids')) && !(k === 'room' && !b.reverb)) out.push(show(b, k));
  if (a.lowcut !== b.lowcut) out.push(b.lowcut <= LOWCUT.min ? 'low cut off' : `low cut ${hz(b.lowcut)}`);
  if (a.highcut !== b.highcut) out.push(b.highcut >= HIGHCUT.max ? 'high cut off' : `high cut ${hz(b.highcut)}`);
  if (a.echoTime !== b.echoTime && b.echo) out.push(`echo time ${Math.round(b.echoTime * 1000)} ms`);
  if (a.autoPan !== b.autoPan) out.push(b.autoPan ? 'auto pan on' : 'auto pan off');
  return out;
}

/* ---------------- plain words ---------------- */

const POLITE = /\b(please|plz|pls|can you|could you|the|this|song|music|gaana|gaane|sound|sounds|sounding|audio|it|make|made|making|like|as if|feel|as|a|an|some|to|of|for|me|in|with|and|aur|but|put|set|turn|give|add|karo|kar do|kardo|kar|do|de do|lagao|banao|bana do|jaisa|jaise|i want|want|more|very|really|super|effect|now|is|its|it's|coming|playing|at|on)\b/g;
const re = (words: string) => new RegExp(`(^|[^a-z0-9])(?:${words})(?=$|[^a-z0-9])`);
const FEEL_RE = FEEL_NAMES.map((f) => [f, re(FEEL_WORDS[f])] as const);
const KNOB_RE = KNOB_NAMES.map((k) => [k, re(KNOB_WORDS[k])] as const);
const UP = /\b(more|increase|raise|boost|up|higher|louder|add|badhao|badha do|zyada|jyada|extra|turn up)\b/;
const DOWN = /\b(less|decrease|reduce|lower|down|cut|quieter|kam|ghatao|ghata do|remove|no|without|turn down)\b/;
const GONE = /\b(remove|no|without|hatao|hata do|off|turn off|switch off|disable|get rid of|kill|stop|take out|take away|band karo|band kar do|bandh karo|bandh)\b/;
const BIT = /\b(a bit|a little|bit|little|slightly|thoda|thodi|thoda sa)\b/g;
const LOT = /\b(a lot|lots of|much|way|far more|bahut|bohot|heavily)\b/g;
const left = (s: string, ...rs: RegExp[]) => rs.reduce((x, r) => x.replace(new RegExp(r.source, 'g'), ' '), s).replace(POLITE, ' ').replace(/[,.!?+&%]/g, ' ').replace(/\s+/g, ' ').trim();

/** The feels named in a text (the model's argument, or words). `rest` = what was not understood. */
export function feelsIn(text: string): { feels: Feel[]; rest: string } {
  let t = ` ${text.toLowerCase()} `;
  const feels: Feel[] = [];
  for (const [f, r] of FEEL_RE) if (r.test(t) || new RegExp(`\\b${f}\\b`).test(t)) (feels.push(f), (t = t.replace(r, ' ').replace(new RegExp(`\\b${f}\\b`), ' ')));
  return { feels, rest: left(t, BIT, LOT) };
}
export function knobsIn(text: string): Knob[] {
  const t = ` ${text.toLowerCase()} `;
  return KNOB_RE.filter(([k, r]) => r.test(t) || new RegExp(`\\b${k}\\b`).test(t)).map(([k]) => k);
}

/** "Less bass", "pan left", "speed 120%", "make it dreamy and far away" -> a Tune; null = these rules do not know. */
export function tuneIn(text: string): Tune | null {
  const t = text.toLowerCase().trim();
  // (a "bit crusher" is no "bit")
  const fx = effectsIn(t), said = fx.found.length ? fx.rest : t;
  const amount = BIT.test(said) ? 0.5 : LOT.test(said) ? 2 : undefined;
  BIT.lastIndex = LOT.lastIndex = 0;
  const strength = amount === undefined ? {} : { amount };
  if (/^(?:turn |switch )?(?:on |off )?auto ?pan(?:ning)?(?: on| off)?$/.test(t)) return { autoPan: !/\boff\b/.test(t) };
  // The cuts and the echo's time are places too: "low cut 200", "high cut at 5k", "echo time 300 ms", "low cut off".
  const place = /^(?:set |turn |put )?(?:the )?(low ?cut|high ?pass|high ?cut|low ?pass|(?:echo|delay) time)(?: filter)?(?: (?:to|at|on|of))? (off|\d+(?:\.\d+)?) ?(k(?:hz)?|hz|ms|milliseconds?|s|sec|seconds?)?$/.exec(t);
  if (place) {
    const [, what, n, unit = ''] = place;
    const off = n === 'off', v = Number(n);
    if (/time/.test(what)) return off || unit === 'hz' || unit[0] === 'k' ? null : { echoTime: /^s/.test(unit) || (!unit && v <= 1) ? v : v / 1000 };
    if (/^[ms]/.test(unit)) return null;
    const f = unit[0] === 'k' ? v * 1000 : v;
    return /^(low ?cut|high ?pass)$/.test(what) ? { lowcut: off ? LOWCUT.min : f } : { highcut: off ? HIGHCUT.max : f };
  }
  // Pan has places, not more or less.
  if (/\bpan(?:ned|ning)?\b/.test(t)) {
    const n = /(\d{1,3})/.exec(t);
    const side = /\bleft\b/.test(t) ? -1 : /\bright\b/.test(t) ? 1 : /\b(middle|cent(?:er|re)|reset|off)\b/.test(t) ? 0 : null;
    if (side === null || left(t, /\b(pan(?:ned|ning)?|fully|full|hard|left|right|middle|center|centre|reset|off|percent)\b/, /\d+/, BIT, LOT)) return null;
    return { pan: side * (n ? Math.min(100, Number(n[1])) : amount === 0.5 ? 30 : /\b(hard|full|fully)\b/.test(t) || amount === 2 ? 100 : 60) };
  }
  // An effect by its name: "add a phaser", "less chorus", "remove the tremolo".
  if (fx.found.length && !left(fx.rest, UP, DOWN, GONE, BIT, LOT, /\b(use|apply)\b/)) {
    if (GONE.test(t)) return { remove: fx.found };
    if (DOWN.test(t)) return UP.test(t) ? null : { ease: fx.found, ...strength };
    return UP.test(t) || amount || /\b(use|apply|effect|lagao|give|put|with)\b/.test(t) ? { add: fx.found, ...strength } : null;
  }
  // A place or a creature: "make it sound underwater", "like a robot in a cathedral". Feels mix with it ("and slow").
  const places = scenesIn(t);
  if (places.found.length) {
    const { feels, rest } = feelsIn(places.rest);
    return left(rest, /\b(isko|ise|iska|isse|voice|awaaz|mode|filter|sunao|inside|playing|being|i'm|i am|we are|we're|were|was)\b/) ? null : { scene: places.found, ...(feels.length ? { feel: feels } : {}) };
  }
  const knobs = knobsIn(t), down = DOWN.test(t) || GONE.test(t);
  if (knobs.length) {
    const words = KNOB_RE.filter(([k]) => knobs.includes(k)).map(([, r]) => r);
    if (left(t, ...words, UP, DOWN, GONE, BIT, LOT, /[-+−]?\d+(?:\.\d+)?x?/, /\b(percent|db|semitones?|by)\b/)) return null;
    const n = /([-+−]?)(\d+(?:\.\d+)?)(x?)/.exec(t);
    if (n) {
      if (knobs.length > 1) return null;
      const k = knobs[0];
      const v = Number(n[2]) * (n[1] === '-' || n[1] === '−' ? -1 : 1);
      const signed = KNOBS[k].unit === 'dB' || KNOBS[k].unit === 'st' ? (down ? -Math.abs(v) : v) : k === 'speed' && (n[3] || v <= 2) ? v * 100 : v;
      // ("speed up by 10", "raise the reverb by 20": a step, not a place)
      if (/\bby\b/.test(t) && KNOBS[k].unit === '%') return { [down ? 'less' : 'more']: [k], amount: v / 100 / KNOBS[k].step };
      return { [k]: signed };
    }
    const zeroable = knobs.every((k) => ['reverb', 'echo', 'grit'].includes(k));
    if (GONE.test(t) && zeroable && amount === undefined) return Object.fromEntries(knobs.map((k) => [k, 0]));
    if (down) return UP.test(t) ? null : { less: knobs, ...strength };
    return UP.test(t) || amount ? { more: knobs, ...strength } : null;
  }
  const { feels, rest } = feelsIn(t);
  return feels.length && !rest ? { feel: feels } : null;
}

/** How it should sound, in words of its own: never a song to find ("it should feel like it comes from next door"). */
export const SOUND_WISH = /\b(?:it|this|the (?:song|music|sound)|everything)\b.{0,24}\b(?:feels?|sounds?)\b/;

/** Worth asking the model the small sound question (prompt.ts soundPrompt): about the sound, and not about what plays. */
export const soundTopic = (text: string) => {
  const t = text.toLowerCase();
  if (/\b(play|queue|playlist|next song|songs?|gaane|lyrics|section|skip|pause|who|which|kaun|kya)\b/.test(t.replace(/\b(?:the|this) song\b/g, ' '))) return false;
  return SOUND_WISH.test(t) || SOUND_ASK.test(t) || knobsIn(t).length > 0 || effectsIn(t).found.some((x) => x !== 'chorus') || /\b(hear|loud|boomy|muddy|sharp|harsh|hurts?|drums?|singer|headphones?|ears?|sunai)\b/.test(t);
};

/** A sound asked for in words, not a song: "make it …", "sound …" (else "something dreamy" would stop being music). */
export const SOUND_ASK = /\b(make (?:it|this|the (?:song|music|sound))|(?:it|this|song) sounds?|sound (?:like|more|less)|sounding|isko|ise|gaane ko)\b/;
