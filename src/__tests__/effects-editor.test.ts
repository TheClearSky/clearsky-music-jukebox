import { describe, expect, it } from 'vitest';
import { fromEditor, toEditor } from '@/effects/convert';
import { appendEffect, removeEffect, sameEffects } from '@/player/graph/edit';
import { EFFECTS, EFFECT_IDS, problemOf, type FxGraph } from '@/player/graph/effects';
import { EMPTY, READY } from '@/player/graph/ready';

describe('between the saved effects and the node editor', () => {
  it.each(READY.map((r) => [r.graph.name, r.graph] as const))('%s comes back as it was', (_, g) => {
    const back = fromEditor(toEditor(g), new Map(), g.name);
    expect(sameEffects(back, g)).toBe(true);
    expect(back.nodes.map((n) => [n.id, n.x, n.y])).toEqual(g.nodes.map((n) => [n.id, n.x, n.y]));
    expect(problemOf(back)).toBeNull();
  });
  it('every effect and every knob comes back (options as words in between)', () => {
    for (const t of EFFECT_IDS) {
      const v = Object.fromEntries(EFFECTS[t].knobs.map((k) => [k.id, k.max]));
      const g: FxGraph = { nodes: [{ id: 'n1', t, x: 10, y: 20, v }], wires: [['in', 'n1'], ['n1', 'out']] };
      expect(fromEditor(toEditor(g), new Map()).nodes[0].v, t).toEqual(v);
    }
  });
  it('the empty one is only In to Out', () => {
    const back = fromEditor(toEditor(EMPTY), new Map());
    expect(back.nodes).toEqual([]);
    expect(back.wires).toEqual([['in', 'out']]);
  });
  it('a node the editor made gets a short id and keeps it; values out of range are brought in', () => {
    const s = toEditor(EMPTY), one = toEditor({ nodes: [{ id: 'n9', t: 'gain', x: 0, y: 0, v: {} }], wires: [] }).nodes.find((n) => n.id === 'n9')!;
    const long = { ...one, id: 'Xk2_long-id' } as typeof one;
    ((long.data.inputs ?? []) as { name: string; value?: unknown }[])[1].value = 1e9;
    const ids = new Map<string, string>();
    const g = fromEditor({ nodes: [...s.nodes, long], edges: s.edges }, ids);
    expect(g.nodes[0].id).toBe('n1');
    expect(Object.values(g.nodes[0].v)[0]).toBe(EFFECTS.gain.knobs[0].max);
    expect(problemOf(g)).toBeNull();
    expect(fromEditor({ nodes: [...s.nodes, long], edges: s.edges }, ids).nodes[0].id).toBe('n1');
  });
});

describe('changes without wiring by hand', () => {
  it('a new effect goes last; removing one joins its neighbours', () => {
    const a = appendEffect(appendEffect(EMPTY, 'delay'), 'reverb');
    expect(a.wires).toEqual([['in', 'n1'], ['n1', 'n2'], ['n2', 'out']]);
    expect(problemOf(a)).toBeNull();
    expect(removeEffect(a, 'n1').wires).toEqual([['n2', 'out'], ['in', 'n2']]);
    expect(removeEffect(removeEffect(a, 'n1'), 'n2').wires).toEqual([['in', 'out']]);
  });
  it('every ready-made one stays sound when each of its effects is removed, and with one more', () => {
    for (const { graph } of READY) {
      expect(problemOf(appendEffect(graph, 'gain'))).toBeNull();
      for (const n of graph.nodes) expect(problemOf(removeEffect(graph, n.id)), `${graph.name} without ${n.id}`).toBeNull();
    }
  });
});
