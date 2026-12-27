import { STEP, type EffectId, type FxGraph } from './effects';

/** Ready-made effects to start from (Advanced Effects): each opens as nodes that can be changed. */
const line = (name: string, ...list: [EffectId, Record<string, number>][]): FxGraph => {
  const nodes = list.map(([t, v], i) => ({ id: `n${i + 1}`, t, x: STEP * (i + 1), y: 0, v }));
  const ids = ['in', ...nodes.map((n) => n.id), 'out'];
  return { name, nodes, wires: ids.slice(1).map((b, i) => [ids[i], b]), ends: [0, 0, STEP * (list.length + 1), 0] };
};
export const READY: readonly { hint: string; graph: FxGraph }[] = [
  { hint: 'Repeats that jump left and right and get darker', graph: { name: 'Echo', nodes: [{ id: 'n1', t: 'pingPong', x: 460, y: 260, v: { time: 0.36, feedback: 0.45, wet: 1 } }, { id: 'n2', t: 'filter', x: 920, y: 260, v: { type: 0, hz: 3500, q: 0.7 } }, { id: 'n3', t: 'gain', x: 1380, y: 260, v: { db: -8 } }], wires: [['in', 'out'], ['in', 'n1'], ['n1', 'n2'], ['n2', 'n3'], ['n3', 'out']], ends: [0, 0, 1840, 0] } },
  { hint: 'A huge hall', graph: line('Big Space', ['reverb', { decay: 5, pre: 0.03, damp: 6000, wet: 0.4 }], ['widener', { width: 1.4 }]) },
  { hint: 'A small, crunchy speaker', graph: line('Lo-Fi Radio', ['bitCrusher', { bits: 6, wet: 0.6 }], ['distortion', { amount: 0.25, wet: 1 }], ['filter', { type: 1, hz: 350, q: 0.7 }], ['filter', { type: 0, hz: 3500, q: 0.9 }], ['gain', { db: 4 }]) },
  { hint: 'Dirt with the edge taken off', graph: line('Crunch', ['distortion', { amount: 0.6, wet: 0.8 }], ['eq3', { low: 2, mid: 0, high: -4 }]) },
  { hint: 'The filter opens and closes', graph: line('Wobble', ['autoFilter', { rate: 2, hz: 120, octaves: 5, wet: 1 }], ['distortion', { amount: 0.2, wet: 0.5 }]) },
  { hint: 'On, off, on, off', graph: line('Chopper', ['tremolo', { rate: 8, depth: 0.9, shape: 1 }]) },
  { hint: 'Ducks and swells back, like dance music', graph: line('Pump', ['tremolo', { rate: 2, depth: 0.7, shape: 2 }]) },
  { hint: 'Like under a swooshing sky', graph: line('Dream', ['chorus', { rate: 0.6, delay: 9, depth: 0.7, wet: 0.5 }], ['phaser', { rate: 0.15, hz: 300, octaves: 3, wet: 0.6 }], ['reverb', { decay: 4, pre: 0.02, damp: 5000, wet: 0.35 }]) },
];
/** What the editor opens with when there is nothing yet: a wire from In to Out. */
export const EMPTY: FxGraph = { nodes: [], wires: [['in', 'out']], ends: [0, 0, STEP * 2, 0] };
