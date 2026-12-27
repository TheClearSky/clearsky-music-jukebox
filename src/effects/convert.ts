import { constructNodeOfType, makeDataTypeWithAutoInfer, standardDataTypes, type State } from '@theclearsky/react-blender-nodes';
import { EFFECTS, EFFECT_IDS, NODES_MAX, STEP, valueOf, type EffectId, type FxGraph, type Knob } from '@/player/graph/effects';

/** Between a song's effects (effects.ts, what is saved and sent) and the node editor's own state (what is drawn). */
const COLOUR = { tone: '#3f5f8a', dirt: '#9a3412', move: '#155e75', space: '#5b3f8a', pitch: '#86198f' } as const;
const MENU = { tone: 'Tone', dirt: 'Dirt', move: 'Movement', space: 'Space', pitch: 'Pitch and width' } as const;
const choice = (t: string, k: string) => `pick_${t}_${k}`;

/** A knob with a list of words gets a data type of its own, so the editor draws a list for it. */
const CHOICES: Record<string, readonly string[]> = Object.fromEntries(EFFECT_IDS.flatMap((t) => (EFFECTS[t].knobs as readonly Knob[]).flatMap((k) => (k.options ? [[choice(t, k.id), k.options] as const] : []))));
const dataTypes = {
  ...standardDataTypes,
  sound: makeDataTypeWithAutoInfer({ name: 'Sound', underlyingType: 'noEquivalent', color: '#e9b949' }),
  knob: makeDataTypeWithAutoInfer({ name: 'Value', underlyingType: 'number', color: '#8f8aa8' }),
  ...Object.fromEntries(Object.entries(CHOICES).map(([id, allowedStrings]) => [id, makeDataTypeWithAutoInfer({ name: 'Choice', underlyingType: 'string', color: '#8f8aa8', allowedStrings })])),
};
/** In the editor `step` is what a drag across the whole field changes (an arrow: a tenth of it): the whole range. Left out
 *  for knobs with fractions: the same range, and their decimals are shown. */
const dragStep = (k: Knob) => (Number.isInteger(k.step) && Number.isInteger(k.max - k.min) ? k.max - k.min : undefined);
const socket = (name: string, many?: number) => ({ name, dataType: 'sound', maxConnections: many });
const typeOfNodes = {
  in: { name: 'In', headerColor: '#8a6a1f', description: 'The song, after the sliders of the Sound card.', inputs: [], outputs: [socket('Song')] },
  out: { name: 'Out', headerColor: '#8a6a1f', description: 'What you hear. A limiter comes after it, so it cannot get too loud.', inputs: [socket('Sound', NODES_MAX + 1)], outputs: [] },
  ...Object.fromEntries(EFFECT_IDS.map((t) => {
    const e = EFFECTS[t];
    return [t, {
      name: e.name, headerColor: COLOUR[e.kind], description: e.hint, locationInContextMenu: [MENU[e.kind]],
      inputs: [socket('In', NODES_MAX + 1), ...(e.knobs as readonly Knob[]).map((k) => ({ name: k.name, dataType: k.options ? choice(t, k.id) : 'knob', allowInput: true, maxConnections: 0, defaultValue: k.options ? k.options[k.def] : k.def, description: k.hint, min: k.min, max: k.max, step: dragStep(k) }))],
      outputs: [socket('Out')],
    }];
  })),
};
export type EditorState = State;

/** The editor's long node ids -> short ones for the saved graph (a node keeps its short id while the page is open). */
export type Ids = Map<string, string>;
type Row = { id: string; name: string; value?: unknown };
const rowsOf = (n: EditorState['nodes'][number], side: 'inputs' | 'outputs'): Row[] => ((n.data[side] ?? []) as unknown as (Row & { inputs?: Row[] })[]).flatMap((x) => x.inputs ?? [x]);

/** One effect (or In / Out) as the editor draws it. In and Out cannot be deleted. */
export function nodeFor(n: { id: string; t: string; x: number; y: number; v: Record<string, number> }): EditorState['nodes'][number] {
  const made = constructNodeOfType(dataTypes as never, n.t as never, typeOfNodes as never, n.id, { x: n.x, y: n.y }) as unknown as EditorState['nodes'][number];
  if (n.t === 'in' || n.t === 'out') return { ...made, deletable: false };
  const x = n as FxGraph['nodes'][number];
  for (const r of rowsOf(made, 'inputs')) {
    const k = (EFFECTS[x.t].knobs as readonly Knob[]).find((q) => q.name === r.name);
    if (k) r.value = k.options ? k.options[Math.round(valueOf(x, k.id))] : valueOf(x, k.id);
  }
  return made;
}

export function toEditor(g: FxGraph, viewport?: EditorState['viewport']): EditorState {
  const ends = g.ends ?? [0, 0, STEP * (g.nodes.length + 1), 0];
  const list = [
    { id: 'in', t: 'in', x: ends[0], y: ends[1], v: {} },
    ...g.nodes,
    { id: 'out', t: 'out', x: ends[2], y: ends[3], v: {} },
  ];
  const nodes = list.map(nodeFor);
  const by = new Map(nodes.map((n) => [n.id, n]));
  const edges = g.wires.flatMap(([a, b]) => {
    const from = by.get(a) && rowsOf(by.get(a)!, 'outputs')[0], to = by.get(b) && rowsOf(by.get(b)!, 'inputs')[0];
    return from && to ? [{ id: `${a}>${b}`, source: a, target: b, sourceHandle: from.id, targetHandle: to.id, type: 'configurableEdge' as const }] : [];
  });
  return {
    dataTypes, typeOfNodes, nodes, edges, viewport,
    enableCycleChecking: true,
    allowedConversionsBetweenDataTypes: {},
    nodeCountConstraints: { in: { minInRoot: 1, maxInRoot: 1 }, out: { minInRoot: 1, maxInRoot: 1 } },
    hiddenNodeTypesInContextMenu: { in: true, out: true },
  } as unknown as EditorState;
}

const clamp = (x: number, k: Knob) => Math.min(k.max, Math.max(k.min, x));
const at = (n: number) => Math.min(20000, Math.max(-20000, Math.round(n)));
export function fromEditor(s: Pick<EditorState, 'nodes' | 'edges'>, ids: Ids, name?: string): FxGraph {
  const typeOf = (n: EditorState['nodes'][number]) => String(n.data.nodeTypeUniqueId);
  for (const n of s.nodes) {
    const t = typeOf(n);
    if (ids.has(n.id)) continue;
    if (t === 'in' || t === 'out') { ids.set(n.id, t); continue; }
    const used = new Set(ids.values());
    let i = 1;
    while (used.has(`n${i}`)) i++;
    ids.set(n.id, /^n\d{1,6}$/.test(n.id) && !used.has(n.id) ? n.id : `n${i}`);
  }
  const nodes = s.nodes.flatMap((n) => {
    const t = typeOf(n) as EffectId;
    if (!Object.hasOwn(EFFECTS, t)) return [];
    const rows = rowsOf(n, 'inputs');
    const v = Object.fromEntries((EFFECTS[t].knobs as readonly Knob[]).map((k) => {
      const raw = rows.find((r) => r.name === k.name)?.value;
      const x = k.options ? k.options.indexOf(String(raw)) : Number(raw);
      return [k.id, raw === undefined || raw === '' || !Number.isFinite(x) || x < 0 && !!k.options ? k.def : +clamp(k.min + Math.round((x - k.min) / k.step) * k.step, k).toFixed(3)];
    }));
    return [{ id: ids.get(n.id)!, t, x: at(n.position.x), y: at(n.position.y), v }];
  });
  const seen = new Set<string>();
  const wires = s.edges.flatMap((e): [string, string][] => {
    const a = ids.get(e.source), b = ids.get(e.target);
    if (!a || !b || seen.has(`${a}>${b}`)) return [];
    seen.add(`${a}>${b}`);
    return [[a, b]];
  });
  const end = (t: string) => s.nodes.find((n) => typeOf(n) === t)?.position ?? { x: 0, y: 0 };
  return { ...(name ? { name } : {}), nodes, wires, ends: [at(end('in').x), at(end('in').y), at(end('out').x), at(end('out').y)] };
}

/** The two dots a wire goes between. */
export function dots(s: Pick<EditorState, 'nodes'>, ids: Ids, [a, b]: [string, string]) {
  const at = (short: string) => s.nodes.find((n) => ids.get(n.id) === short);
  const from = at(a), to = at(b);
  const out = from && rowsOf(from, 'outputs')[0], into = to && rowsOf(to, 'inputs')[0];
  return out && into ? { source: from.id, sourceHandle: out.id, target: to.id, targetHandle: into.id } : null;
}
