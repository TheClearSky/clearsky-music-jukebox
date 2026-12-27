import { describe, expect, it } from 'vitest';
import { plan } from '@/chat/tools';
import type { ChatDeps } from '@/chat/deps';
import { tune } from '@/chat/tune';
import { soundSummary } from '@/download/DownloadDialog';
import { fadeCutTail, MAX_WIRED_TAIL, renderPlan } from '@/download/plan';
import { fromEditor, toEditor } from '@/effects/convert';
import { isKept } from '@/effects/pick';
import { appendEffect, removeEffect } from '@/player/graph/edit';
import { GraphSchema, type FxGraph } from '@/player/graph/effects';
import { EMPTY, READY } from '@/player/graph/ready';
import { FLAT, type Sound } from '@/player/sound';

/* The first review of M15 (2026-12-27): each finding, as a test. */
const ready = (name: string) => READY.find((r) => r.graph.name === name)!.graph;
const wired: Sound = { ...FLAT, on: true, graph: ready('Lo-Fi Radio') };

describe('wired effects are part of what the chat and the download say', () => {
  const ask = (s: Sound, args: object) => plan({ name: 'setEffect', args } as never, { effect: () => ({ on: s.on, preset: s.preset }), soundNow: () => s, soundSnapshot: () => s, player: () => ({ upNext: [], current: null }) } as unknown as ChatDeps, {} as never) as unknown as Promise<{ kind: string; text?: string; undone?: string }>;
  it('"reset the sound" takes wired effects away instead of saying it is flat already', async () => {
    expect(await ask(wired, { preset: 'flat' })).toMatchObject({ kind: 'change', undone: 'Undone: back to Lo-Fi Radio.' });
    expect(await ask({ ...FLAT, on: true }, { preset: 'flat' })).toMatchObject({ kind: 'reply' });
    expect((await ask(wired, { on: true })).text).toBe('Effects are already on (Lo-Fi Radio).');
  });
  it('Undo of a slider change names them too', async () => {
    const deps = { effect: () => ({ on: true, preset: 'flat' }), soundNow: () => wired, soundSnapshot: () => wired, player: () => ({ upNext: [], current: null }) } as unknown as ChatDeps;
    expect(await plan({ name: 'tuneSound', args: { more: ['bass'] } } as never, deps, {} as never)).toMatchObject({ undone: 'Undone: back to Lo-Fi Radio.' });
  });
  it('a change asked for while the effects are off does not bring wired ones back', () => {
    const off = tune({ ...wired, on: false }, { more: ['bass'] });
    expect('graph' in off && off.graph === undefined).toBe(true); // (said, so that it goes)
    expect(tune(wired, { more: ['bass'] }).graph).toEqual(wired.graph);
  });
  it('the download names them', () => {
    expect(soundSummary(wired, 'your')).toBe('With your sound: Lo-Fi Radio.');
    expect(soundSummary({ ...wired, preset: 'custom', echo: 0.3 }, 'your')).toContain('echo, Lo-Fi Radio');
  });
});

describe('the end of a download', () => {
  it('a delay that repeats for minutes gets a minute, and fades instead of stopping', () => {
    const graph: FxGraph = { nodes: [{ id: 'n1', t: 'delay', x: 0, y: 0, v: { time: 2, feedback: 0.9, wet: 1 } }], wires: [['in', 'n1'], ['n1', 'out']] };
    const p = renderPlan({ ...FLAT, on: true, graph }, { includeSpeedPitch: true, outRate: 100 });
    expect(p.tailSeconds).toBe(MAX_WIRED_TAIL);
    const d = new Float32Array(100 * 70).fill(1);
    fadeCutTail([d], 1000, p);
    expect([d[999], d[6500], d[6999]]).toEqual([1, 1, 0]);
    expect(d[6800]).toBeCloseTo(0.5, 1);
    const short = new Float32Array(200).fill(1);
    fadeCutTail([short], 100, { ...p, tailSeconds: 3 });
    expect(short[199]).toBe(1);
  });
});

describe('the editor', () => {
  it('a drag across a knob covers its whole range, and what comes back is on its steps', () => {
    const g = appendEffect(appendEffect(EMPTY, 'filter'), 'pitchShift');
    const s = toEditor(g);
    const types = s.typeOfNodes as unknown as Record<string, { inputs: { name: string; step?: number; min?: number; max?: number }[] }>;
    for (const t of ['filter', 'pitchShift']) for (const i of types[t].inputs) if (i.max !== undefined && i.step !== undefined) expect(i.step, `${t} ${i.name}`).toBe(i.max - i.min!);
    const rows = s.nodes.find((n) => n.id === 'n2')!.data.inputs as unknown as { name: string; value: number }[];
    rows.find((r) => /semi/i.test(r.name))!.value = 3.4;
    expect(fromEditor(s, new Map()).nodes[1].v.semitones).toBe(3);
  });
  it('In and Out cannot be deleted', () => {
    expect(toEditor(ready('Echo')).nodes.filter((n) => n.deletable === false).map((n) => n.id)).toEqual(['in', 'out']);
  });
  it('adding and removing for ever stays on the page', () => {
    let g: FxGraph = EMPTY;
    for (let i = 0; i < 200; i++) g = removeEffect(appendEffect(g, 'gain'), 'n1');
    expect(GraphSchema.safeParse(appendEffect(g, 'gain')).success).toBe(true);
    for (let i = 0; i < 24; i++) g = appendEffect(g, 'gain');
    expect(GraphSchema.safeParse(g).success).toBe(true);
  });
  it('an edited copy of a saved or ready-made one counts as not kept', () => {
    const e = ready('Echo');
    expect(isKept(e)).toBe(true);
    expect(isKept({ ...e, nodes: e.nodes.map((n, i) => (i ? n : { ...n, v: { ...n.v, time: 0.9 } })) })).toBe(false);
  });
});
