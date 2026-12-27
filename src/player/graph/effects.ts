import { z } from 'zod';

/**
 * M15 "Advanced Effects": the effects of a song as a graph, In -> nodes -> Out. This file only describes them (names,
 * knobs, limits, what a valid graph is); build.ts makes the sound, the editor page draws them. Part of `Sound`, so it is
 * saved, sent to a session and used for downloads like the sliders.
 */
export type Knob = {
  id: string;
  name: string;
  min: number;
  max: number;
  step: number;
  def: number;
  hint: string;
  /** A choice: the value is the number of the option. */
  options?: readonly string[];
};
type Kind = 'tone' | 'dirt' | 'move' | 'space' | 'pitch';
export type Effect = { name: string; kind: Kind; hint: string; knobs: readonly Knob[] };

const k = (id: string, name: string, min: number, max: number, step: number, def: number, hint: string): Knob => ({ id, name, min, max, step, def, hint });
const pick = (id: string, name: string, options: readonly string[], hint: string): Knob => ({ id, name, min: 0, max: options.length - 1, step: 1, def: 0, hint, options });
const wet = (def = 1) => k('wet', 'Wet', 0, 1, 0.01, def, 'How much of the effect you hear against the original. 1 is only the effect.');
const rate = (max: number, def: number) => k('rate', 'Rate Hz', 0.05, max, 0.05, def, 'How many times a second it moves.');

export const EFFECTS = {
  gain: { name: 'Volume', kind: 'tone', hint: 'Louder or quieter.', knobs: [k('db', 'Level dB', -40, 12, 0.5, 0, '0 changes nothing.')] },
  filter: {
    name: 'Filter', kind: 'tone', hint: 'Keeps some of the lows or highs and takes the rest away.',
    knobs: [pick('type', 'Type', ['Low-pass', 'High-pass', 'Band-pass', 'Notch'], 'Low-pass keeps the lows, high-pass the highs.'), k('hz', 'Freq Hz', 20, 20000, 1, 1000, 'Where it cuts.'), k('q', 'Q', 0.1, 20, 0.1, 0.7, 'How sharp the edge is. High values ring.')],
  },
  eq3: { name: 'EQ', kind: 'tone', hint: 'Bass, middle and treble.', knobs: [k('low', 'Low dB', -24, 12, 0.5, 0, 'Below about 250 Hz.'), k('mid', 'Mid dB', -24, 12, 0.5, 0, 'Around 1 kHz.'), k('high', 'High dB', -24, 12, 0.5, 0, 'Above about 4 kHz.')] },
  compressor: { name: 'Compressor', kind: 'tone', hint: 'Brings loud and quiet parts closer together.', knobs: [k('threshold', 'Threshold dB', -60, 0, 1, -24, 'Louder than this is turned down.'), k('ratio', 'Ratio', 1, 20, 0.5, 4, 'How strongly.')] },
  pan: { name: 'Pan', kind: 'tone', hint: 'Left or right.', knobs: [k('pan', 'Pan', -1, 1, 0.01, 0, '-1 is left, 1 is right.')] },
  distortion: { name: 'Distortion', kind: 'dirt', hint: 'Grit, from warm to broken.', knobs: [k('amount', 'Amount', 0, 1, 0.01, 0.4, 'How much.'), wet()] },
  chebyshev: { name: 'Chebyshev', kind: 'dirt', hint: 'Bends the sound toward one of its overtones.', knobs: [k('order', 'Order', 1, 12, 1, 3, 'Which overtone. 1 changes nothing.'), wet(0.5)] },
  bitCrusher: { name: 'Bit Crusher', kind: 'dirt', hint: 'Fewer steps of loudness, like an old game.', knobs: [k('bits', 'Bits', 1, 12, 0.5, 5, 'Fewer is rougher.'), wet()] },
  chorus: { name: 'Chorus', kind: 'move', hint: 'Wavering copies, like several players at once.', knobs: [rate(10, 1.5), k('delay', 'Delay ms', 2, 20, 0.5, 6, 'How far behind the copies are.'), k('depth', 'Depth', 0, 1, 0.01, 0.6, 'How far they waver.'), wet(0.5)] },
  phaser: { name: 'Phaser', kind: 'move', hint: 'A swoosh that sweeps through the sound.', knobs: [rate(10, 0.5), k('hz', 'Base Hz', 50, 2000, 1, 350, 'Where the sweep starts.'), k('octaves', 'Octaves', 0, 6, 0.1, 3, 'How far up it goes.'), wet()] },
  tremolo: { name: 'Tremolo', kind: 'move', hint: 'The volume goes up and down.', knobs: [rate(20, 5), k('depth', 'Depth', 0, 1, 0.01, 0.5, '1 goes down to silence.'), pick('shape', 'Shape', ['Smooth', 'Chop', 'Pump'], 'Chop is on and off; Pump ducks and swells back.')] },
  vibrato: { name: 'Vibrato', kind: 'move', hint: 'The pitch wobbles.', knobs: [rate(12, 5), k('depth', 'Depth', 0, 1, 0.01, 0.2, 'How far.'), wet()] },
  autoFilter: { name: 'Auto Filter', kind: 'move', hint: 'A low-pass filter that opens and closes by itself.', knobs: [rate(12, 1), k('hz', 'Base Hz', 40, 2000, 1, 200, 'The lowest point.'), k('octaves', 'Octaves', 0, 7, 0.1, 3, 'How far up it opens.'), wet()] },
  autoWah: { name: 'Auto Wah', kind: 'move', hint: 'A filter that opens when the music gets louder.', knobs: [k('hz', 'Base Hz', 40, 2000, 1, 150, 'Where it stands when it is quiet.'), k('octaves', 'Octaves', 0, 7, 0.1, 4, 'How far it can open.'), k('sense', 'Sensitivity dB', 0, 40, 1, 12, 'Higher: quieter music opens it too.'), wet()] },
  autoPanner: { name: 'Auto Panner', kind: 'move', hint: 'From ear to ear.', knobs: [rate(10, 0.5), k('depth', 'Depth', 0, 1, 0.01, 1, 'How far to the sides.')] },
  delay: { name: 'Delay', kind: 'space', hint: 'Echoes, each quieter than the last.', knobs: [k('time', 'Time s', 0.02, 2, 0.01, 0.3, 'Between two echoes.'), k('feedback', 'Feedback', 0, 0.9, 0.01, 0.4, 'How many come back.'), wet(0.35)] },
  pingPong: { name: 'Ping Pong Delay', kind: 'space', hint: 'Echoes that jump from side to side.', knobs: [k('time', 'Time s', 0.02, 2, 0.01, 0.3, 'Between two echoes.'), k('feedback', 'Feedback', 0, 0.9, 0.01, 0.4, 'How many come back.'), wet(0.35)] },
  reverb: { name: 'Reverb', kind: 'space', hint: 'A room or a hall around the music.', knobs: [k('decay', 'Decay s', 0.2, 8, 0.1, 2.5, 'How long it hangs.'), k('pre', 'PreDelay s', 0, 0.2, 0.005, 0.01, 'A short gap first, so the original stays clear.'), k('damp', 'Dampening Hz', 500, 16000, 100, 7000, 'Lower: a darker room.'), wet(0.3)] },
  jcReverb: { name: 'JC Reverb', kind: 'space', hint: 'An old digital room with a metal ring.', knobs: [k('room', 'Room Size', 0, 0.95, 0.01, 0.5, 'Bigger rings longer.'), wet(0.3)] },
  freqShift: { name: 'Freq Shifter', kind: 'pitch', hint: 'Moves every frequency by the same Hz: bells and robots.', knobs: [k('shift', 'Shift Hz', -1000, 1000, 1, 0, 'Up or down.'), wet()] },
  pitchShift: { name: 'Pitch Shift', kind: 'pitch', hint: 'Higher or lower at the same speed.', knobs: [k('semitones', 'Semitones', -12, 12, 1, 0, '12 is an octave.'), wet()] },
  widener: { name: 'Stereo Widener', kind: 'pitch', hint: 'Narrower or wider.', knobs: [k('width', 'Width', 0, 2, 0.01, 1, '0 is mono, 1 changes nothing.')] },
} as const satisfies Record<string, Effect>;
export type EffectId = keyof typeof EFFECTS;
export const EFFECT_IDS = Object.keys(EFFECTS) as EffectId[];
const effectOf = (t: string): Effect | undefined => (Object.hasOwn(EFFECTS, t) ? EFFECTS[t as EffectId] : undefined);

export const NODES_MAX = 24;
export const WIRES_MAX = 60;
export const GRAPH_CHARS = 4000;
export const NAME_MAX = 40;
const pos = z.number().int().min(-20000).max(20000);
const id = z.string().min(1).max(12);
const Node = z.strictObject({ id, t: z.enum(EFFECT_IDS), x: pos, y: pos, v: z.record(z.string().max(12), z.number()) });
/** `in` and `out` are the ids of the two ends; they are not in `nodes`. */
const Shape = z.strictObject({ name: z.string().max(NAME_MAX).optional(), nodes: z.array(Node).max(NODES_MAX), wires: z.array(z.tuple([id, id])).max(WIRES_MAX), /** Where In and Out stand: x, y, x, y. */ ends: z.tuple([pos, pos, pos, pos]).optional() });
export type FxGraph = z.infer<typeof Shape>;
export const GraphSchema = Shape.refine((g) => problemOf(g) === null);
export type FxNode = FxGraph['nodes'][number];

/** Why this cannot be a song's effects, in words; null when it can. */
/** From one effect to the next on the page of the editor. */
export const STEP = 460;

export function problemOf(g: FxGraph): string | null {
  const ids = new Set(g.nodes.map((n) => n.id));
  if (g.nodes.length > NODES_MAX) return `At most ${NODES_MAX} effects fit.`;
  if (ids.size !== g.nodes.length || ids.has('in') || ids.has('out')) return 'Two effects have the same id.';
  for (const n of g.nodes) {
    const e = effectOf(n.t);
    if (!e) return 'An effect is not known here.';
    for (const [key, x] of Object.entries(n.v)) {
      const knob = e.knobs.find((q) => q.id === key);
      if (!knob || !(x >= knob.min && x <= knob.max)) return `${e.name}: a value is outside its range.`;
    }
  }
  const seen = new Set<string>();
  for (const [a, b] of g.wires) {
    if (!(a === 'in' || ids.has(a)) || !(b === 'out' || ids.has(b))) return 'A wire ends nowhere.';
    if (seen.has(`${a}>${b}`)) return 'Two effects are wired together twice.';
    seen.add(`${a}>${b}`);
  }
  if (loops(g)) return 'The wires go round in a circle. Use the Feedback of a delay instead.';
  if (JSON.stringify(g).length > GRAPH_CHARS) return 'This is too big to keep with a song.';
  return null;
}
function loops(g: Pick<FxGraph, 'nodes' | 'wires'>): boolean {
  const left = new Map(g.nodes.map((n) => [n.id, 0]));
  for (const [, b] of g.wires) if (left.has(b)) left.set(b, left.get(b)! + 1);
  for (const [a, b] of g.wires) if (a === 'in' && left.has(b)) left.set(b, left.get(b)! - 1);
  const free = [...left].filter(([, n]) => n === 0).map(([x]) => x);
  let done = 0;
  for (let x = free.pop(); x !== undefined; x = free.pop()) {
    done++;
    for (const [a, b] of g.wires) if (a === x && left.has(b) && left.set(b, left.get(b)! - 1).get(b) === 0) free.push(b);
  }
  return done < g.nodes.length;
}

/** The effects the music really goes through (from In, and on to Out). */
export function usedNodes(g: FxGraph): FxNode[] {
  const walk = (from: string, at: 0 | 1) => {
    const got = new Set([from]);
    for (const x of got) for (const w of g.wires) if (w[at] === x) got.add(w[1 - at]);
    return got;
  };
  const down = walk('in', 0), up = walk('out', 1);
  return g.nodes.filter((n) => down.has(n.id) && up.has(n.id));
}
/** Does it change anything? (Nothing goes from In to Out: the song plays as it is.) */
export const graphActs = (g: FxGraph | undefined): g is FxGraph => !!g && usedNodes(g).length > 0;
/** The value of a knob (its start value when it was never moved). */
export const valueOf = (n: Pick<FxNode, 't' | 'v'>, key: string): number => n.v[key] ?? effectOf(n.t)?.knobs.find((q) => q.id === key)?.def ?? 0;

/** Seconds until the last echo is 60 dB down (a download keeps that much after the song). */
export function graphTail(g: FxGraph | undefined): number {
  if (!g) return 0;
  return usedNodes(g).reduce((sum, n) => {
    const v = (key: string) => valueOf(n, key);
    if (n.t === 'delay' || n.t === 'pingPong') return v('wet') === 0 ? sum : sum + v('time') * (v('feedback') > 0.001 ? Math.log(0.001) / Math.log(v('feedback')) + 1 : 1);
    if (n.t === 'reverb') return v('wet') === 0 ? sum : sum + v('decay') + v('pre');
    if (n.t === 'jcReverb') return v('wet') === 0 ? sum : sum + (0.05 * Math.log(0.001)) / Math.log(0.6 + 0.38 * v('room'));
    return sum + (n.t === 'pitchShift' ? 0.15 : n.t === 'freqShift' || n.t === 'chorus' || n.t === 'vibrato' ? 0.03 : 0);
  }, 0);
}
