import { describe, expect, it } from 'vitest';
import { renderPlan } from '@/download/plan';
import { EFFECTS, EFFECT_IDS, graphActs, GRAPH_CHARS, GraphSchema, graphTail, NODES_MAX, problemOf, usedNodes, type FxGraph } from '@/player/graph/effects';
import { EMPTY, READY } from '@/player/graph/ready';
import { FLAT, isNeutral, presetValues, SoundSchema } from '@/player/sound';

const n = (id: string, t: FxGraph['nodes'][number]['t'] = 'gain', v: Record<string, number> = {}) => ({ id, t, x: 0, y: 0, v });
const g = (nodes: FxGraph['nodes'], ...wires: [string, string][]): FxGraph => ({ nodes, wires });
const ok = (x: unknown) => GraphSchema.safeParse(x).success;

describe('Advanced Effects: what a graph may be (M15)', () => {
  it('every ready-made one is valid, and changes something; the empty one does not', () => {
    for (const r of READY) expect([r.graph.name, problemOf(r.graph), ok(r.graph), graphActs(r.graph)]).toEqual([r.graph.name, null, true, true]);
    expect([ok(EMPTY), graphActs(EMPTY)]).toEqual([true, false]);
  });
  it('every knob starts inside its range; the largest graph still fits in a message', () => {
    for (const t of EFFECT_IDS) for (const q of EFFECTS[t].knobs) expect([t, q.id, q.min <= q.def && q.def <= q.max]).toEqual([t, q.id, true]);
    const many = Array.from({ length: NODES_MAX }, (_, i) => n(`n${i}`, 'phaser', { rate: 0.55, hz: 1234, octaves: 3.4, wet: 0.55 })).map((x) => ({ ...x, x: -12345, y: -12345 }));
    const big = g(many, ['in', 'n0'], ...many.slice(1).map((x, i): [string, string] => [`n${i}`, x.id]), [`n${NODES_MAX - 1}`, 'out']);
    expect(JSON.stringify(big).length).toBeLessThan(GRAPH_CHARS);
    expect(ok(big)).toBe(true);
    expect(ok({ ...big, nodes: [...many, n('x')] })).toBe(false);
  });
  it('refused: a circle, a loose wire, an unknown effect or knob, a value outside its range, a name from Object', () => {
    expect(problemOf(g([n('a'), n('b')], ['in', 'a'], ['a', 'b'], ['b', 'a'], ['b', 'out']))).toMatch(/circle/);
    expect(problemOf(g([n('a')], ['a', 'a']))).toMatch(/circle/);
    expect(ok(g([n('a')], ['in', 'zz']))).toBe(false);
    expect(ok(g([n('a')], ['out', 'a']))).toBe(false);
    expect(ok(g([{ ...n('a'), t: 'constructor' as never }]))).toBe(false);
    expect(ok(g([n('a', 'gain', { db: 99 })]))).toBe(false);
    expect(ok(g([n('a', 'gain', { nope: 1 })]))).toBe(false);
    expect(ok(g([n('a'), n('a')]))).toBe(false);
    expect(ok(g([n('in')]))).toBe(false);
    expect(ok({ ...g([]), more: 1 })).toBe(false);
  });
  it('two ways side by side are fine; only what leads from In to Out counts', () => {
    const x = g([n('a'), n('b'), n('dead'), n('orphan')], ['in', 'a'], ['in', 'b'], ['a', 'out'], ['b', 'out'], ['in', 'dead'], ['orphan', 'out']);
    expect(ok(x)).toBe(true);
    expect(usedNodes(x).map((q) => q.id)).toEqual(['a', 'b']);
  });
});

describe('a song’s sound with effects', () => {
  const echo = READY[0].graph;
  it('is not neutral, survives saving, and a preset takes it away', () => {
    const s = SoundSchema.parse({ ...FLAT, graph: echo });
    expect([isNeutral(FLAT), isNeutral(s), isNeutral({ ...FLAT, graph: EMPTY })]).toEqual([true, false, true]);
    expect(SoundSchema.parse(JSON.parse(JSON.stringify(s))).graph).toEqual(echo);
    expect({ ...s, ...presetValues('bass') }.graph).toBeUndefined();
    expect('graph' in SoundSchema.parse({})).toBe(false); // (sounds from before stay as they were)
  });
  it('a download keeps the echoes after the song', () => {
    const o = { includeSpeedPitch: true, outRate: 48000 };
    expect(renderPlan(FLAT, o).tailSeconds).toBe(0);
    expect(graphTail(echo)).toBeGreaterThan(2);
    expect(renderPlan({ ...FLAT, graph: echo }, o).tailSeconds).toBeGreaterThan(2);
    expect(renderPlan({ ...FLAT, on: false, graph: echo }, o).tailSeconds).toBe(0);
  });
});
