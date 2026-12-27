import { EFFECTS, STEP, type EffectId, type FxGraph } from './effects';

/** Small changes to a graph that keep it whole (used by the keys of the effects page and on a phone, where nothing is wired by hand). */
const free = (g: FxGraph) => {
  const used = new Set(g.nodes.map((n) => n.id));
  let i = 1;
  while (used.has(`n${i}`)) i++;
  return `n${i}`;
};
const once = (w: [string, string][]) => [...new Map(w.map((x) => [x.join('>'), x])).values()];

/** One more effect, last before Out: everything that went into Out goes through it. */
export function appendEffect(g: FxGraph, t: EffectId): FxGraph {
  const id = free(g);
  const ends = g.ends ?? [0, 0, STEP * (g.nodes.length + 1), 0];
  // (after the last one on the page, not after the old Out: adding and removing would move it further each time)
  const x = Math.min(20000, Math.max(ends[0], ...g.nodes.map((n) => n.x)) + STEP);
  const last = g.wires.filter(([, b]) => b === 'out');
  const v = Object.fromEntries(EFFECTS[t].knobs.map((k) => [k.id, k.def]));
  return {
    ...g,
    nodes: [...g.nodes, { id, t, x, y: ends[3], v }],
    wires: [...g.wires.filter(([, b]) => b !== 'out'), ...(last.length ? last.map(([a]): [string, string] => [a, id]) : [['in', id] as [string, string]]), [id, 'out']],
    ends: [ends[0], ends[1], Math.max(ends[2], Math.min(20000, x + STEP)), ends[3]],
  };
}
/** An effect goes; what came into it goes on to where it led. */
export function removeEffect(g: FxGraph, id: string): FxGraph {
  const from = g.wires.filter(([, b]) => b === id).map(([a]) => a), to = g.wires.filter(([a]) => a === id).map(([, b]) => b);
  return { ...g, nodes: g.nodes.filter((n) => n.id !== id), wires: once([...g.wires.filter((w) => !w.includes(id)), ...from.flatMap((a) => to.map((b): [string, string] => [a, b]))]) };
}
/** The same effects, wires and values (a name or a place on the page does not matter). */
export const sameEffects = (a: FxGraph, b: FxGraph) => {
  const of = (g: FxGraph) => JSON.stringify([g.nodes.map((n) => [n.id, n.t, EFFECTS[n.t].knobs.map((k) => n.v[k.id] ?? k.def)]).sort(), [...g.wires].sort()]);
  return of(a) === of(b);
};
