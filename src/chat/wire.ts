import { appendEffect, removeEffect } from '@/player/graph/edit';
import { EFFECTS, NAME_MAX, NODES_MAX, STEP, problemOf, usedNodes, valueOf, type EffectId, type FxGraph } from '@/player/graph/effects';
import { EMPTY, READY } from '@/player/graph/ready';

/**
 * The chat builds Advanced Effects (M15 WP5): "make it sound underwater" becomes wired nodes that can be opened and
 * changed. The chat's model is small, so it never invents wires or numbers: it names scenes, each made by hand from the
 * effects, and they mix. "Add a phaser", "less chorus", "remove the tremolo" change what is wired now.
 */
type Part = readonly [EffectId, Record<string, number>];
export const SCENES = {
  underwater: { db: 6, help: 'under the sea, diving, in a pool', words: 'under ?water|under the (?:sea|water|ocean)|in (?:a |the )?(?:pool|sea|ocean|aquarium)|diving|submarine|p[a]{1,2}ni ke andar|samundar',
    parts: [['filter', { type: 0, hz: 650, q: 1.2 }], ['chorus', { rate: 0.4, delay: 12, depth: 0.8, wet: 0.5 }], ['reverb', { decay: 3, pre: 0.02, damp: 1500, wet: 0.35 }]] },
  robot: { db: 4.5, help: 'machine, android, cyborg', words: 'robots?|robotic|android|cyborg|machines?|mechanical',
    parts: [['bitCrusher', { bits: 6, wet: 0.5 }], ['freqShift', { shift: 55, wet: 0.5 }], ['delay', { time: 0.02, feedback: 0.6, wet: 0.45 }]] },
  alien: { db: 7.5, help: 'UFO, from another planet', words: 'aliens?|ufo|extraterrestrial|another planet|martian',
    parts: [['freqShift', { shift: 170, wet: 0.45 }], ['phaser', { rate: 1.6, hz: 400, octaves: 3, wet: 0.7 }], ['pingPong', { time: 0.24, feedback: 0.45, wet: 0.3 }]] },
  'old game': { db: -1, help: '8-bit, arcade, game console', words: '8 ?-?bit|old (?:video ?)?game|video ?game|retro game|arcade|game ?boy|chip ?tune|pixelated|pixels?',
    parts: [['bitCrusher', { bits: 3.5, wet: 0.9 }], ['filter', { type: 0, hz: 5000, q: 0.7 }]] },
  'broken radio': { db: 12, help: 'bad signal, static, breaking up', words: '(?:broken|bad|damaged|faulty) (?:radio|speaker|signal|connection)|bad reception|(?:losing|lost|losing its|losing the|lost its) signal|breaking up|toota hua radio',
    parts: [['bitCrusher', { bits: 5, wet: 0.5 }], ['distortion', { amount: 0.5, wet: 0.8 }], ['filter', { type: 2, hz: 1700, q: 1.1 }], ['tremolo', { rate: 7, depth: 0.45, shape: 1 }]] },
  'worn tape': { db: 2.5, help: 'old cassette that wobbles', words: 'cassettes?|(?:worn|old|melted|melting) (?:tape|cassette)|tapes?|walkman|vhs',
    parts: [['distortion', { amount: 0.15, wet: 0.7 }], ['filter', { type: 1, hz: 90, q: 0.7 }], ['filter', { type: 0, hz: 6000, q: 0.7 }], ['vibrato', { rate: 0.6, depth: 0.22, wet: 1 }]] },
  cathedral: { db: 4.5, help: 'church, temple, very long echo', words: 'cathedral|church|temple|mandir|gurudwara|masjid|mosque',
    parts: [['reverb', { decay: 7.5, pre: 0.05, damp: 4500, wet: 0.5 }]] },
  stadium: { db: 2.5, help: 'live show, arena, big crowd', words: 'stadium|arena|live show|live concert|open air|festival',
    parts: [['eq3', { low: 3, mid: 0, high: -1 }], ['delay', { time: 0.17, feedback: 0.3, wet: 0.25 }], ['reverb', { decay: 4.5, pre: 0.04, damp: 5000, wet: 0.35 }]] },
  cave: { db: 6.5, help: 'dark cave, well, dripping walls', words: 'caves?|cavern|gufa|(?:inside|down|in) (?:a |the )?well|mine ?shaft',
    parts: [['pingPong', { time: 0.22, feedback: 0.5, wet: 0.35 }], ['reverb', { decay: 5, pre: 0.02, damp: 2500, wet: 0.45 }]] },
  tunnel: { db: 12, help: 'subway, pipe, tin can', words: 'tunnels?|subway|metro station|pipes?|tin can|bucket|balti',
    parts: [['jcReverb', { room: 0.75, wet: 0.5 }], ['filter', { type: 2, hz: 1100, q: 0.5 }]] },
  'outer space': { db: 6.5, help: 'floating in space, cosmos, stars', words: '(?:outer|deep) space|(?:floating )?in space|cosmos|cosmic|galaxy|among the stars|antariksh|spaceship|astronaut',
    parts: [['phaser', { rate: 0.1, hz: 250, octaves: 4, wet: 0.6 }], ['pingPong', { time: 0.55, feedback: 0.45, wet: 0.25 }], ['reverb', { decay: 7, pre: 0.03, damp: 6000, wet: 0.45 }], ['widener', { width: 1.5 }]] },
  haunted: { db: 9.5, help: 'ghost, horror, scary', words: 'haunted(?: house)?|ghosts?|ghostly|horror(?: film| movie)?|scary|spooky|creepy|bhoot(?:iya)?|darawna',
    parts: [['pitchShift', { semitones: -12, wet: 0.35 }], ['vibrato', { rate: 0.8, depth: 0.25, wet: 0.5 }], ['reverb', { decay: 6, pre: 0.02, damp: 2200, wet: 0.45 }]] },
  monster: { db: -5.5, help: 'demon, giant, very deep', words: 'monsters?|demons?|demonic|a giant(?! [a-z])|beast|devil|rakshas',
    parts: [['pitchShift', { semitones: -7, wet: 1 }], ['distortion', { amount: 0.3, wet: 0.5 }], ['eq3', { low: 4, mid: 0, high: -2 }]] },
  rage: { db: -7.5, help: 'metal, angry, blown speaker', words: 'rage|angry|gussa|blown(?: out)? speakers?|heavy metal|on fire|aggressive',
    parts: [['distortion', { amount: 0.85, wet: 0.8 }], ['eq3', { low: 3, mid: 2, high: -4 }]] },
  drunk: { help: 'dizzy, seasick, melting', words: 'drunk|(?:too many|\\w+) (?:beers|drinks|whiskeys)|dizzy|seasick|woozy|melting|nashe mein|merry go round|unstable',
    parts: [['vibrato', { rate: 0.4, depth: 0.6, wet: 1 }], ['autoPanner', { rate: 0.2, depth: 0.7 }], ['filter', { type: 0, hz: 4000, q: 0.7 }]] },
  crowd: { db: 8, help: 'choir, many singers at once', words: 'choir|crowd of singers|many singers|(?:a )?group singing|(?:whole |full )?crowd singing|chorus of voices',
    parts: [['chorus', { rate: 1, delay: 14, depth: 0.9, wet: 0.55 }], ['delay', { time: 0.035, feedback: 0.2, wet: 0.3 }], ['reverb', { decay: 2.5, pre: 0.02, damp: 6000, wet: 0.3 }]] },
  jet: { help: 'plane passing, swoosh', words: 'jets?|(?:aero)?planes?|swoosh(?:ing)?|whoosh(?:ing)?|flying past|hawai jahaz',
    parts: [['phaser', { rate: 0.12, hz: 200, octaves: 5.5, wet: 1 }], ['widener', { width: 1.3 }]] },
  helicopter: { db: 4, help: 'fan, propeller, fast chopping', words: 'helicopters?|(?:through |behind )?(?:a |the )?fan(?! of)|propellers?|pankha',
    parts: [['tremolo', { rate: 11, depth: 0.8, shape: 2 }]] },
  funky: { db: -4, help: 'wah-wah, disco guitar', words: 'funky|funk|disco|groovy',
    parts: [['autoWah', { hz: 200, octaves: 3.5, sense: 16, wet: 0.7 }], ['compressor', { threshold: -24, ratio: 4 }]] },
  wobble: { help: 'dubstep, opening and closing', words: 'wobbl(?:e|y|ing)|dubstep', parts: [] },
  chopped: { help: 'on and off, stutter', words: 'chopp(?:ed|y|er)|stutter(?:ing|y)?|(?:cut(?:s|ting)? |goes |going )?(?:on and off|in and out)|glitchy|glitch', parts: [] },
  pumping: { help: 'ducking like dance music', words: 'pump(?:ing|y)?|side ?chain(?:ed)?|ducking|house music', parts: [] },
} as const satisfies Record<string, { /** Brings it back to about the song's own loudness (measured: e2e/effects.e2e.ts). */ db?: number; help: string; words: string; parts: readonly Part[] }>;
export type Scene = keyof typeof SCENES;
export const SCENE_NAMES = Object.keys(SCENES) as [Scene, ...Scene[]];
/** (these three are the ready-made ones of the effects page) */
const READY_OF: Partial<Record<Scene, string>> = { wobble: 'Wobble', chopped: 'Chopper', pumping: 'Pump' };
const dbOf = (s: Scene): number | undefined => (SCENES[s] as { db?: number }).db;
const partsOf = (s: Scene): readonly Part[] => (READY_OF[s] ? READY.find((r) => r.graph.name === READY_OF[s])!.graph.nodes.map((n) => [n.t, n.v] as const) : SCENES[s].parts);

/** Effects the chat adds by name, with values that are heard at once. Reverb, echo and grit have a slider: see `onWires`. */
const ADD: Partial<Record<EffectId, { words: string; v: Record<string, number> }>> = {
  bitCrusher: { words: 'bit ?crush(?:er|ing|ed)?', v: { bits: 4, wet: 0.8 } },
  chorus: { words: 'chorus', v: { rate: 1.2, delay: 9, depth: 0.7, wet: 0.5 } },
  phaser: { words: 'phasers?|flangers?', v: { rate: 0.4, hz: 350, octaves: 3, wet: 0.7 } },
  tremolo: { words: 'tremolo', v: { rate: 5, depth: 0.7, shape: 0 } },
  vibrato: { words: 'vibrato', v: { rate: 5, depth: 0.3, wet: 1 } },
  autoFilter: { words: 'auto ?filter|filter sweep', v: { rate: 0.5, hz: 200, octaves: 4, wet: 0.9 } },
  autoWah: { words: 'auto ?wah|wah[ -]?wah|wah (?:pedal|effect)|an? wah|the wah|(?:more|less|add|remove|no|without|that|this|my) wah|wah (?:off|hatao|hata do|band)', v: { hz: 150, octaves: 4, sense: 14, wet: 0.8 } },
  pingPong: { words: 'ping ?-?pong(?: delay| echo(?:es)?)?', v: { time: 0.3, feedback: 0.4, wet: 0.35 } },
  jcReverb: { words: 'metal(?:lic)? (?:reverb|ring|room)|jc reverb', v: { room: 0.6, wet: 0.4 } },
  freqShift: { words: 'freq(?:uency)? ?shift(?:er)?|ring ?mod(?:ulator|ulation)?', v: { shift: 80, wet: 0.5 } },
  compressor: { words: 'compress(?:or|ion)', v: { threshold: -30, ratio: 6 } },
};
export const ADD_IDS = Object.keys(ADD) as EffectId[];
const bound = (words: string) => new RegExp(`(^|[^a-z0-9])(?:${words})(?=$|[^a-z0-9])`);
const ADD_RE = ADD_IDS.map((id) => [id, bound(`${ADD[id]!.words}|${id.toLowerCase()}`)] as const);
const SCENE_RE = SCENE_NAMES.map((s) => [s, bound(`${SCENES[s].words}|${s}`)] as const);
const take = <T extends string>(text: string, list: readonly (readonly [T, RegExp])[]) => {
  let rest = ` ${text.toLowerCase()} `;
  const found: T[] = [];
  for (const [id, r] of list) if (r.test(rest)) (found.push(id), (rest = rest.replace(new RegExp(r.source, 'g'), ' ')));
  return { found, rest };
};
/** The scenes named in a text, and the text without them. */
export const scenesIn = (text: string) => take(text, SCENE_RE);
export const effectsIn = (text: string) => take(text, ADD_RE);

export type Wiring = { scene?: readonly Scene[]; add?: readonly EffectId[]; remove?: readonly EffectId[]; ease?: readonly EffectId[]; amount?: number };
export const wires = (w: Wiring) => !!(w.scene?.length || w.add?.length || w.remove?.length || w.ease?.length);

/** Dirt and tone first, then pitch and movement, the rooms last: what is said to go through a room really does. */
const ORDER = { dirt: 0, tone: 1, pitch: 2, move: 3, space: 4 } as const;
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
/** Several scenes as one line of effects. The same effect twice: the later scene's values. */
function sceneGraph(scenes: readonly Scene[]): FxGraph {
  const parts = new Map<string, Part>();
  for (const s of scenes) for (const p of partsOf(s)) parts.set(p[0] === 'filter' ? `filter${p[1].type}` : p[0], p);
  // (one scene keeps the order it was made in)
  const list = scenes.length < 2 ? [...parts.values()] : [...parts.values()].sort((a, b) => ORDER[EFFECTS[a[0]].kind] - ORDER[EFFECTS[b[0]].kind]);
  const db = scenes.reduce((a, x) => a + (dbOf(x) ?? 0), 0);
  if (db) list.push(['gain', { db: Math.max(-12, Math.min(12, db)) }]);
  const nodes = list.map(([t, v], i) => ({ id: `n${i + 1}`, t, x: STEP * (i + 1), y: 0, v: { ...v } }));
  const ids = ['in', ...nodes.map((n) => n.id), 'out'];
  const name = scenes.map((s) => READY_OF[s] ?? cap(s)).join(' + ');
  return { name: name.slice(0, NAME_MAX), nodes, wires: ids.slice(1).map((b, i): [string, string] => [ids[i], b]), ends: [0, 0, STEP * (nodes.length + 1), 0] };
}
/** How strong an effect is: the knob "more" and "less" turn. */
const FORCE: Partial<Record<EffectId, string>> = { tremolo: 'depth', autoPanner: 'depth', compressor: 'ratio', widener: 'width' };
function turn(g: FxGraph, t: EffectId, by: number): FxGraph {
  const key = FORCE[t] ?? 'wet', knob = EFFECTS[t].knobs.find((k) => k.id === key);
  if (!knob) return g;
  const step = (knob.max - knob.min) * 0.25 * by;
  const at = (x: number) => Math.min(knob.max, Math.max(knob.min, Math.round((x + step) * 100) / 100));
  return { ...g, nodes: g.nodes.map((n) => (n.t === t ? { ...n, v: { ...n.v, [key]: at(valueOf(n, key)) } } : n)) };
}
const force = (g: FxGraph | undefined, t: EffectId) => (g?.nodes ?? []).filter((n) => n.t === t).map((n) => valueOf(n, FORCE[t] ?? 'wet')).join();
const has = (g: FxGraph, t: EffectId) => g.nodes.some((n) => n.t === t);

/** The wired effects after the request; undefined = none left. */
export function wire(now: FxGraph | undefined, w: Wiring): { graph: FxGraph | undefined; full?: boolean } {
  let g: FxGraph = w.scene?.length ? sceneGraph(w.scene) : (now ?? EMPTY);
  const by = w.amount ?? 1;
  for (const t of w.remove ?? []) for (const n of g.nodes.filter((x) => x.t === t)) g = removeEffect(g, n.id);
  for (const t of w.ease ?? []) g = turn(g, t, -by);
  let full = false;
  for (const t of w.add ?? []) {
    if (has(g, t)) g = turn(g, t, by);
    else if (g.nodes.length >= NODES_MAX) full = true;
    else {
      g = appendEffect(g, t);
      const id = g.nodes[g.nodes.length - 1].id;
      g = { ...g, nodes: g.nodes.map((n) => (n.id === id ? { ...n, v: { ...n.v, ...ADD[t]?.v } } : n)) };
    }
  }
  if (problemOf(g)) return { graph: now, full: true };
  return { graph: g.nodes.length ? g : undefined, ...(full ? { full } : {}) };
}

/** "remove the echo" / "less reverb" with that slider at 0 already: it means the wired one. */
const SAME = { reverb: ['reverb', 'jcReverb'], echo: ['delay', 'pingPong'], grit: ['distortion', 'chebyshev', 'bitCrusher'] } as const satisfies Record<string, readonly EffectId[]>;
export const onWires = (g: FxGraph | undefined, knob: string): EffectId[] => (g && Object.hasOwn(SAME, knob) ? SAME[knob as keyof typeof SAME].filter((t) => has(g, t)) : []);

/** "underwater: Filter, Chorus, Reverb" / "Phaser added": what the card says. */
export function wireWords(before: FxGraph | undefined, after: FxGraph | undefined, w: Wiring): string[] {
  const names = (ts: readonly EffectId[]) => ts.map((t) => EFFECTS[t].name).join(', ');
  const out: string[] = [];
  if (w.scene?.length && after) out.push(`${w.scene.join(' + ')} (${[...new Set(usedNodes(after).map((n) => EFFECTS[n.t].name))].join(', ')})`);
  const was = w.scene?.length ? after : before;
  const gone = (w.remove ?? []).filter((t) => was && has(was, t));
  if (gone.length) out.push(`${names(gone)} removed`);
  // (at its end already: nothing to tell)
  const moved = (t: EffectId) => !!w.scene?.length || force(was, t) !== force(after, t);
  const eased = (w.ease ?? []).filter((t) => was && has(was, t) && moved(t));
  if (eased.length) out.push(`less ${names(eased)}`);
  const more = (w.add ?? []).filter((t) => before && !w.scene?.length && has(before, t)), fresh = (w.add ?? []).filter((t) => !more.includes(t));
  if (more.some(moved)) out.push(`more ${names(more.filter(moved))}`);
  if (fresh.length) out.push(`${names(fresh)} added`);
  return out;
}
