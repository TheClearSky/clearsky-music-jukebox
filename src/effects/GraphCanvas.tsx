import { actionTypesMap, FullGraph, GraphThemeProvider, useFullGraph } from '@theclearsky/react-blender-nodes';
import '@theclearsky/react-blender-nodes/style.css';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { EffectId, FxGraph } from '@/player/graph/effects';
import { appendEffect, removeEffect } from '@/player/graph/edit';
import { GRAPH_LOOK } from './looks';
import './looks.css';
import { dots, fromEditor, nodeFor, toEditor, type EditorState, type Ids } from './convert';

const plain = (g: FxGraph) => JSON.stringify({ ...g, name: undefined });
const key = (w: [string, string]) => w.join('>');

/**
 * The node editor (its look: looks.ts).
 * `adder`: puts one more effect before Out as one step of the editor's own undo.
 */
export default function GraphCanvas({ graph, onChange, adder }: { graph: FxGraph; onChange: (g: FxGraph) => void; adder: RefObject<((t: EffectId) => void) | null> }) {
  const box = useRef<HTMLDivElement>(null);
  const ids = useRef<Ids>(new Map());
  const view = (g: FxGraph) => {
    const w = box.current?.clientWidth ?? innerWidth, h = box.current?.clientHeight ?? innerHeight / 2;
    const all = [...g.nodes.map((n) => [n.x, n.y]), ...(g.ends ? [g.ends.slice(0, 2), g.ends.slice(2)] : [])];
    const x0 = Math.min(...all.map((p) => p[0])), x1 = Math.max(...all.map((p) => p[0])) + 400, y0 = Math.min(...all.map((p) => p[1])), y1 = Math.max(...all.map((p) => p[1])) + 480;
    const zoom = Math.min(1, Math.max(0.3, Math.min((w - 80) / (x1 - x0), (h - 60) / (y1 - y0))));
    return { x: (w - (x1 - x0) * zoom) / 2 - x0 * zoom, y: (h - (y1 - y0) * zoom) / 2 - y0 * zoom, zoom };
  };
  const { state, dispatch } = useFullGraph(useState(() => toEditor(graph, view(graph)))[0]);
  const shown = useRef(state as unknown as EditorState);
  shown.current = state as unknown as EditorState;
  /** The last graph both sides agree on. */
  const agreed = useRef(plain(graph));
  const send = useRef(onChange);
  send.current = onChange;
  const name = useRef(graph.name);
  name.current = graph.name;
  const read = () => fromEditor(shown.current, ids.current, name.current);

  /**
   * One step of Undo for one thing done. The editor opens a batch for a node drag and for every press of Delete (also when
   * nothing goes: it then never closes it), and none for a knob drag. So a batch starts here only with its first change.
   * `from`, `state`: before the batch; `gone`: effects deleted in it.
   */
  const batch = useRef<{ from: FxGraph; state: EditorState; gone: string[]; open: boolean } | null>(null);
  const knob = useRef<'up' | 'down' | 'moving'>('up');
  const knobDone = useCallback((to: 'up' | 'down') => {
    if (knob.current === 'moving') dispatch({ type: actionTypesMap.END_BATCH });
    knob.current = to;
  }, [dispatch]);
  useEffect(() => {
    const el = box.current!, down = () => knobDone('down'), up = () => knobDone('up');
    el.addEventListener('pointerdown', down, true);
    for (const e of ['pointerup', 'pointercancel']) window.addEventListener(e, up, true);
    return () => {
      el.removeEventListener('pointerdown', down, true);
      for (const e of ['pointerup', 'pointercancel']) window.removeEventListener(e, up, true);
    };
  }, [knobDone]);
  const act = useCallback<typeof dispatch>((a) => {
    const begin = () => {
      if (!batch.current || batch.current.open) return;
      batch.current.open = true;
      dispatch({ type: actionTypesMap.BEGIN_BATCH });
    };
    switch (a.type) {
      // Loops, switches and groups are not for sound: their keys are hidden (effects.css), and nothing else makes them either.
      case actionTypesMap.ADD_LOOP:
      case actionTypesMap.ADD_SWITCH:
      case actionTypesMap.ADD_NODE_GROUP:
      // (a name given to one effect would not be kept)
      case actionTypesMap.UPDATE_NODE_CUSTOM_NAME:
        return;
      case actionTypesMap.UPDATE_INPUT_VALUE:
        // The chosen word of a list, chosen again: it stays.
        if (a.payload.value === undefined) return;
        if (!batch.current?.open) batch.current = null;
        if (knob.current === 'down' && !batch.current) {
          knob.current = 'moving';
          dispatch({ type: actionTypesMap.BEGIN_BATCH });
        }
        break;
      case actionTypesMap.BEGIN_BATCH:
        if (knob.current === 'moving') knobDone('down');
        batch.current = { from: read(), state: shown.current, gone: [], open: false };
        return;
      case actionTypesMap.UPDATE_NODE_BY_REACT_FLOW:
        for (const c of a.payload.changes) if (c.type === 'remove') batch.current?.gone.push(c.id);
        if (a.payload.changes.some((c) => c.type === 'remove' || (c.type === 'position' && c.dragging))) begin(); // (moved with an arrow key: a step by itself)
        break;
      case actionTypesMap.UPDATE_EDGES_BY_REACT_FLOW: {
        const b = batch.current;
        if (!b || !a.payload.changes.some((c) => c.type === 'remove')) break;
        // A box over In or Out takes their wires with it, though they themselves stay: a wire goes only with an effect that
        // goes, or when it was chosen by itself.
        const at = (id: string) => b.state.nodes.find((n) => n.id === id);
        const keeps = (id: string) => at(id)?.selected && at(id)?.deletable === false;
        const goes = (id: string) => at(id)?.selected && at(id)?.deletable !== false;
        const changes = a.payload.changes.filter((c) => {
          const e = c.type === 'remove' && b.state.edges.find((x) => x.id === c.id);
          return !e || !(keeps(e.source) || keeps(e.target)) || goes(e.source) || goes(e.target);
        });
        if (!changes.length) return;
        begin();
        return dispatch({ ...a, payload: { ...a.payload, changes } });
      }
      case actionTypesMap.END_BATCH: {
        const b = batch.current;
        batch.current = null;
        if (!b?.open) return;
        // Effects deleted: what came into them goes on to where they led, in the same step.
        const healed = b.gone.reduce((g, id) => removeEffect(g, ids.current.get(id) ?? id), b.from);
        const had = new Set(b.from.wires.map(key));
        for (const edge of healed.wires.filter((w) => !had.has(key(w))).flatMap((w) => dots(b.state, ids.current, w) ?? [])) dispatch({ type: actionTypesMap.ADD_EDGE_BY_REACT_FLOW, payload: { edge } });
        break;
      }
      case actionTypesMap.SET_VIEWPORT:
        break;
      default:
        if (!batch.current?.open) batch.current = null;
    }
    dispatch(a);
  }, [dispatch, knobDone]); // eslint-disable-line react-hooks/exhaustive-deps -- `read` only reads refs

  useEffect(() => {
    adder.current = (t) => {
      const was = read(), s = shown.current;
      const next = appendEffect(was, t);
      const made = next.nodes[next.nodes.length - 1];
      const node = nodeFor(made);
      const out = s.nodes.find((n) => ids.current.get(n.id) === 'out')!;
      const all = { nodes: [...s.nodes, node] };
      const names = new Map(ids.current).set(node.id, made.id);
      const [has, wants] = [new Set(was.wires.map(key)), new Set(next.wires.map(key))];
      const off = s.edges.filter((e) => !wants.has(`${ids.current.get(e.source)}>${ids.current.get(e.target)}`)).map((e) => ({ type: 'remove' as const, id: e.id }));
      ids.current = names;
      dispatch({ type: actionTypesMap.BEGIN_BATCH });
      dispatch({ type: actionTypesMap.UPDATE_NODE_BY_REACT_FLOW, payload: { changes: [{ type: 'add', item: node as never }, { type: 'position', id: out.id, position: { x: next.ends![2], y: next.ends![3] } }] } });
      if (off.length) dispatch({ type: actionTypesMap.UPDATE_EDGES_BY_REACT_FLOW, payload: { changes: off } });
      for (const edge of next.wires.filter((w) => !has.has(key(w))).flatMap((w) => dots(all, names, w) ?? [])) dispatch({ type: actionTypesMap.ADD_EDGE_BY_REACT_FLOW, payload: { edge } });
      dispatch({ type: actionTypesMap.END_BATCH });
      // In sight: the new one, and Out after it.
      const v = s.viewport, el = box.current;
      if (v && el && (next.ends![2] + 400) * v.zoom + v.x > el.clientWidth) dispatch({ type: actionTypesMap.SET_VIEWPORT, payload: { viewport: view(next) } });
    };
    return () => void (adder.current = null);
  }, [adder, dispatch]); // eslint-disable-line react-hooks/exhaustive-deps -- `read` only reads refs

  // Changed here: heard a moment later (a dragged knob or node gives many changes), or at once when the page closes.
  const pending = useRef<(() => void) | null>(null);
  useEffect(() => {
    pending.current = () => {
      pending.current = null;
      const g = read(), now = plain(g);
      if (now === agreed.current) return;
      agreed.current = now;
      send.current(g);
    };
    const t = setTimeout(() => pending.current?.(), 60);
    return () => clearTimeout(t);
  }, [state.nodes, state.edges]); // eslint-disable-line react-hooks/exhaustive-deps -- only what is part of the sound
  useEffect(() => () => pending.current?.(), []);
  // Changed elsewhere (a ready-made one, a saved one, a preset, the chat): shown here.
  useEffect(() => {
    const now = plain(graph);
    if (now === agreed.current) return;
    agreed.current = now;
    pending.current = null;
    batch.current = null;
    knobDone(knob.current === 'up' ? 'up' : 'down');
    ids.current = new Map();
    dispatch({ type: actionTypesMap.REPLACE_STATE, payload: { state: toEditor(graph, view(graph)) } });
  }, [graph, dispatch, knobDone]);
  // The same as the keyboard's keys, for a tablet.
  const chosen = { nodes: state.nodes.filter((n) => n.selected && n.deletable !== false), edges: state.edges.filter((e) => e.selected) };
  const remove = () => {
    const ends = new Set(chosen.nodes.map((n) => n.id));
    const edges = state.edges.filter((e) => e.selected || ends.has(e.source) || ends.has(e.target));
    act({ type: actionTypesMap.BEGIN_BATCH });
    if (edges.length) act({ type: actionTypesMap.UPDATE_EDGES_BY_REACT_FLOW, payload: { changes: edges.map((e) => ({ type: 'remove', id: e.id })) } });
    if (ends.size) act({ type: actionTypesMap.UPDATE_NODE_BY_REACT_FLOW, payload: { changes: [...ends].map((id) => ({ type: 'remove', id })) } });
    act({ type: actionTypesMap.END_BATCH });
  };
  return (
    <div className="ae-canvas">
      <div className="ae-tools" role="group" aria-label="Edit">
        <button type="button" disabled={!state.history?.undoStack.length} onClick={() => act({ type: actionTypesMap.UNDO })}>Undo</button>
        <button type="button" disabled={!state.history?.redoStack.length} onClick={() => act({ type: actionTypesMap.REDO })}>Redo</button>
        <button type="button" disabled={!chosen.nodes.length && !chosen.edges.length} onClick={remove}>Remove</button>
      </div>
      <div ref={box} className="ae-graph">
      <GraphThemeProvider theme={GRAPH_LOOK}>
        <FullGraph state={state} dispatch={act} />
      </GraphThemeProvider>
      </div>
    </div>
  );
}
