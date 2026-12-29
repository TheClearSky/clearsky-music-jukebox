import { describe, expect, it } from 'vitest';
import type { ChatDeps } from '@/chat/deps';
import { parseAnswer, soundPrompt } from '@/chat/prompt';
import { isQuestion, quickParse, uiQuick } from '@/chat/quick';
import { validateCall, type ToolCall } from '@/chat/schema';
import { createChat } from '@/chat/engine';
import { createPolicyStore } from '@/chat/gate';
import { plan } from '@/chat/tools';
import { ADD_IDS, SCENE_NAMES, SCENES, scenesIn, wire } from '@/chat/wire';
import { EFFECTS, GraphSchema, NODES_MAX, usedNodes, type FxGraph } from '@/player/graph/effects';
import { appendEffect } from '@/player/graph/edit';
import { EMPTY, READY } from '@/player/graph/ready';
import { FLAT, presetValues, SoundSchema, type Sound } from '@/player/sound';

/* M15 WP5: the chat builds Advanced Effects from words. */
const args = (text: string): Record<string, unknown> | null => { const c = quickParse(text)?.calls; return c?.length === 1 ? { name: c[0].name, ...c[0].args } : null; };
function world(start: Partial<Sound> = {}) {
  let s: Sound = { ...FLAT, ...start };
  const deps = {
    player: () => ({ current: null, upNext: [] }), effect: () => ({ on: s.on, preset: s.preset }), soundNow: () => s, soundSnapshot: () => structuredClone(s),
    restoreSound: (x: Sound) => void (s = x), tuneSound: (x: Sound) => void (s = SoundSchema.parse(x)), log() {}, now: () => 0,
  } as unknown as ChatDeps;
  return {
    get: () => s,
    /** The "Describe a sound" box, without the model. */
    ask: (text: string) => createChat({ deps, policy: createPolicyStore(null, () => 'ask'), model: () => null }).askSound(text),
    async say(text: string) {
      const call = quickParse(text)!.calls[0];
      const p = await plan(call, deps, { temp: null });
      return p.kind === 'change' ? { text: await p.apply(), undo: p.undo! } : { text: p.text, undo: () => {} };
    },
    run: async (call: ToolCall) => { const p = await plan(call, deps, { temp: null }); return p.kind === 'change' ? p.apply() : p.text; },
  };
}
const kinds = (g?: FxGraph) => g?.nodes.map((n) => n.t);

describe('words to wired effects', () => {
  it('every scene, and every two of them together, is a graph the player takes and the music goes through', () => {
    for (const a of SCENE_NAMES)
      for (const b of SCENE_NAMES) {
        const { graph } = wire(undefined, { scene: a === b ? [a] : [a, b] });
        expect(GraphSchema.safeParse(graph).success, `${a} + ${b}`).toBe(true);
        expect(usedNodes(graph!).length, `${a} + ${b}`).toBe(graph!.nodes.length);
      }
  });
  it('knows the words, in English and Hinglish', () => {
    for (const [text, scene] of [
      ['make it sound underwater', ['underwater']], ['make it sound like a robot', ['robot']], ['make this sound like a robot in a cathedral', ['robot', 'cathedral']], ['isko robot jaisa banao', ['robot']],
      ['make it sound like an old video game', ['old game']], ['make it sound like it is under the sea', ['underwater']], ['robot voice effect', ['robot']], ['make it sound like a stadium', ['stadium']], ['make it sound like outer space', ['outer space']],
      ['paani ke andar jaisa effect lagao', null], ['make it sound like a broken radio', ['broken radio']], ['make it sound haunted', ['haunted']],
    ] as const) if (scene) expect(args(text), text).toMatchObject({ name: 'tuneSound', scene });
    expect(args('make it sound underwater and slow')).toMatchObject({ scene: ['underwater'], feel: ['slow'] });
    for (const [text, want] of [['add a phaser', { add: ['phaser'] }], ['add some chorus', { add: ['chorus'] }], ['a bit more chorus', { add: ['chorus'], amount: 0.5 }], ['less phaser', { ease: ['phaser'] }], ['remove the tremolo', { remove: ['tremolo'] }], ['no vibrato', { remove: ['vibrato'] }]] as const) expect(args(text), text).toMatchObject({ name: 'tuneSound', ...want });
  });
  it('an effect named among other words: added or removed, never something to play', () => {
    expect(args('put a nice swirly phaser on this sound')).toEqual({ name: 'tuneSound', add: ['phaser'] });
    expect(args('take that horrible vibrato off this')).toEqual({ name: 'tuneSound', remove: ['vibrato'] });
    expect(args('play the song Phaser')?.name).toBe('playNow');
  });
  it('a place named among other words counts, unless something is said against it', () => {
    expect(args('I want this to sound like a robot is singing it')).toMatchObject({ scene: ['robot'] });
    expect(args('make it sound like the radio is losing its signal')).toMatchObject({ scene: ['broken radio'] });
    for (const text of ['make it sound less like a robot', "it sounds like a robot, I don't want that", 'why does it sound like a robot', 'make it sound like a robot with less bass']) expect(args(text)?.scene, text).toBeUndefined();
  });
  it('a complaint gets its cure', () => {
    expect(args('it sounds too harsh')).toEqual({ name: 'tuneSound', less: ['treble'] });
    expect(args('this song is too boomy')).toEqual({ name: 'tuneSound', less: ['bass'] });
    expect(args('it does not sound too harsh, not at all')).toBeNull();
  });
  it('leaves music, sections and the presets alone', () => {
    for (const text of ['play something underwater', 'play Robot', 'go to the chorus', 'skip to the chorus', 'next chorus', 'play the chorus', 'underwater', 'make it sound like a big hall', 'put on space echo', 'make it sound like an old radio', 'play disco', 'find robot', 'queue funky songs'])
      expect(args(text)?.name, text).not.toBe('tuneSound');
    expect(uiQuick('play some disco')).toBeNull();
    expect(args('underwater')).toMatchObject({ name: 'setEffect', preset: 'Underwater' });
  });
  it('every word of a scene finds that scene first, not another', () => {
    for (const s of SCENE_NAMES) expect(scenesIn(s).found, s).toEqual([s]);
    expect(scenesIn('a broken radio').found).toEqual(['broken radio']);
    expect(Object.keys(SCENES)).toHaveLength(SCENE_NAMES.length);
  });
});

describe('what the chat does with them', () => {
  it('builds the nodes, says which, keeps the sliders, and Undo takes them away again', async () => {
    const w = world({ ...presetValues('bass') });
    const r = await w.say('make it sound underwater');
    expect(r.text).toBe('Sound: underwater (Filter, Chorus, Reverb, Volume). Open Advanced Effects on the Sound card to change it.');
    expect(w.get()).toMatchObject({ preset: 'bass', on: true, graph: { name: 'Underwater' } });
    expect(kinds(w.get().graph)).toEqual(['filter', 'chorus', 'reverb', 'gain']);
    await r.undo();
    expect(w.get().graph).toBeUndefined();
  });
  it('a scene and a feel together: wires and sliders', async () => {
    const w = world();
    const r = await w.say('make it sound underwater and slow');
    expect(r.text).toMatch(/^Sound: underwater \(.*\), slow \(speed 88 %\)\. Open/);
    expect(w.get()).toMatchObject({ speed: 0.88, graph: { name: 'Underwater' } });
  });
  it('adds to what is wired, turns it, and removes it; the rest stays joined', async () => {
    const w = world({ graph: READY[0].graph });
    expect((await w.say('add a phaser')).text).toMatch(/^Sound: Phaser added\./);
    expect(kinds(w.get().graph)).toEqual(['pingPong', 'filter', 'gain', 'phaser']);
    const wet = () => w.get().graph!.nodes.find((n) => n.t === 'phaser')!.v.wet;
    expect(wet()).toBe(0.7);
    expect((await w.say('less phaser')).text).toMatch(/^Sound: less Phaser\./);
    expect(wet()).toBe(0.45);
    expect((await w.say('more phaser')).text).toMatch(/^Sound: more Phaser\./);
    await w.say('remove the phaser');
    expect(kinds(w.get().graph)).toEqual(['pingPong', 'filter', 'gain']);
    expect(usedNodes(w.get().graph!)).toHaveLength(3);
    expect((await w.say('remove the phaser')).text).toMatch(/isn’t wired/);
  });
  it('"remove the echo" takes the wired echo when that slider is at 0, else the slider', async () => {
    const w = world({ graph: READY[0].graph });
    expect((await w.say('no echo')).text).toMatch(/^Sound: Ping Pong Delay removed\./);
    expect(kinds(w.get().graph)).toEqual(['filter', 'gain']);
    const v = world({ graph: READY[0].graph, echo: 0.4 });
    expect((await v.say('no echo')).text).toBe('Sound: echo 0 %.');
    expect(kinds(v.get().graph)).toContain('pingPong');
  });
  it('the last effect gone: nothing is wired, and nothing says "open"', async () => {
    const w = world({ graph: wire(undefined, { add: ['phaser'] }).graph });
    expect((await w.say('remove the phaser')).text).toBe('Sound: Phaser removed.');
    expect(w.get().graph).toBeUndefined();
  });
  it('effects that were off do not come back with a new one', async () => {
    const w = world({ on: false, reverb: 0.8, graph: READY[3].graph });
    await w.say('add a phaser');
    expect(w.get()).toMatchObject({ on: true, reverb: 0 });
    expect(kinds(w.get().graph)).toEqual(['phaser']);
  });
  it('24 effects: no more, and it says so', async () => {
    let g = EMPTY;
    for (let i = 0; i < NODES_MAX; i++) g = appendEffect(g, 'gain');
    const w = world({ graph: g });
    expect((await w.say('add a phaser')).text).toMatch(/^No more effects fit/);
    expect(w.get().graph!.nodes).toHaveLength(NODES_MAX);
  });
});

describe('what the model may answer', () => {
  it('scenes and feels in one list, effects by name, and nonsense refused', () => {
    expect(validateCall({ name: 'tuneSound', arguments: { feel: 'underwater, slow' } })).toMatchObject({ ok: true, call: { args: { scene: ['underwater'], feel: ['slow'] } } });
    expect(validateCall({ name: 'tuneSound', arguments: { feel: ['robot', 'cathedral'] } })).toMatchObject({ ok: true, call: { args: { scene: ['robot', 'cathedral'] } } });
    expect(validateCall({ name: 'tuneSound', arguments: { add: 'phaser' } })).toMatchObject({ ok: true, call: { args: { add: ['phaser'] } } });
    expect(validateCall({ name: 'tuneSound', arguments: { add: 'banana' } }).ok).toBe(false);
    expect(validateCall({ name: 'tuneSound', arguments: { feel: 'banana' } }).ok).toBe(false);
    expect(parseAnswer('tuneSound {"feel":"haunted"}').calls).toEqual([{ name: 'tuneSound', args: { scene: ['haunted'] } }]);
  });
  it('a call that was read once can be read again (the engine keeps them)', () => {
    const c = quickParse('make it sound like a robot in a cathedral')!.calls[0];
    expect(validateCall({ name: c.name, arguments: c.args })).toMatchObject({ ok: true, call: c });
  });
  it('the question names every scene and effect it may pick', () => {
    for (const s of SCENE_NAMES) expect(soundPrompt()).toContain(`${s} (`);
    for (const t of ADD_IDS) expect(soundPrompt()).toContain(t);
    for (const t of ADD_IDS) expect(EFFECTS[t]).toBeDefined();
  });
});

describe('found in review', () => {
  it('sentences about finding, skipping and asking do not change the sound', () => {
    for (const t of ['find songs that sound like disco', 'make a playlist of songs that sound like a festival', "who is singing this? it sounds haunted", "skip this song, it's too harsh"]) expect(args(t)?.name, t).not.toBe('tuneSound');
  });
  it('too much of an effect means less of it; against it means nothing; praise is no Wah', () => {
    expect(args('too much phaser on this')).toEqual({ name: 'tuneSound', ease: ['phaser'] });
    expect(args('the phaser on this is too strong, reduce it')).toEqual({ name: 'tuneSound', ease: ['phaser'] });
    expect(args("don't put a phaser on this")?.name).not.toBe('tuneSound');
    expect(args('wah, I love this')?.name).not.toBe('tuneSound');
    expect(args('add a wah')).toEqual({ name: 'tuneSound', add: ['autoWah'] });
  });
  it('the box: slider words turn sliders and leave the wired effects; a ready-made sound does not take them away', async () => {
    const graph = READY[0].graph;
    for (const [t, k] of [['more bass', 'bass'], ['add echo', 'echo'], ['echo', 'echo'], ['add bass', 'bass']] as const) {
      const w = world({ graph });
      const r = await w.ask(t);
      expect(r.id, `${t}: ${r.text}`).toBeDefined();
      expect(w.get().graph, t).toEqual(graph);
      expect(JSON.stringify(w.get()), `${t} ${k}`).not.toBe(JSON.stringify({ ...FLAT, graph }));
    }
    const w = world({ graph });
    const r = await w.ask('big hall');
    expect(w.get().graph, r.text).toEqual(graph);
  });
  it('the box while "Original sound" is on: what is on screen stays, and is switched on', async () => {
    const w = world({ on: false, reverb: 0.3, graph: READY[0].graph });
    await w.ask('add a phaser');
    expect(w.get()).toMatchObject({ on: true, reverb: 0.3 });
    expect(kinds(w.get().graph)).toEqual([...kinds(READY[0].graph)!, 'phaser']);
  });
  it('an effect that is at its end already says so, with nothing to undo', async () => {
    const w = world();
    for (const t of ['add a phaser', 'more phaser', 'more phaser']) await w.say(t);
    expect((await w.say('more phaser')).text).toBe('That effect is already as far as it goes.');
  });
  it('away with it: never adds it', () => {
    for (const t of ['turn off this robot sound', 'get rid of the robot effect, it sounds bad', 'isko robot effect hatao']) expect(args(t)?.name, t).not.toBe('tuneSound');
    for (const t of ['get rid of this phaser', 'disable the phaser effect', 'stop this phaser', 'phaser effect band karo', 'phaser band karo', 'turn off the phaser']) expect(args(t), t).toEqual({ name: 'tuneSound', remove: ['phaser'] });
    for (const t of ['no wah', 'wah off', 'remove that wah', 'wah hatao']) expect(args(t), t).toEqual({ name: 'tuneSound', remove: ['autoWah'] });
    expect(args("don't remove the phaser on this")?.name).not.toBe('tuneSound');
  });
  it('questions and remarks change nothing', () => {
    for (const t of ['is the phaser on?', 'what is a phaser effect?', 'how does the tremolo effect work?', 'this singer has a lovely vibrato', 'it sounds choppy', 'this sounds like a broken speaker', "i'm a big fan of this, it sounds great", 'it sounds dreamy']) expect(args(t)?.name, t).not.toBe('tuneSound');
    expect(args('can you put a phaser on this?')).toEqual({ name: 'tuneSound', add: ['phaser'] });
    expect(args('i want it to sound like a live show in my room')).toEqual({ name: 'tuneSound', scene: ['stadium'] });
    expect(args('make it sound like i am talking through a fan')).toMatchObject({ scene: ['helicopter'] });
  });
  it('a bit crusher is not "a bit"', () => {
    expect(args('less bit crusher')).toEqual({ name: 'tuneSound', ease: ['bitCrusher'] });
    expect(args('a lot more bit crusher')).toEqual({ name: 'tuneSound', add: ['bitCrusher'], amount: 2 });
  });
  it('the box: "effects off" is not a ready-made sound', async () => {
    const w = world({ graph: READY[0].graph });
    expect((await w.ask('effects off')).text).not.toMatch(/ready-made/);
  });
  it('taking some away is less, never more', () => {
    expect(args('take out a little bass')).toEqual({ name: 'tuneSound', less: ['bass'], amount: 0.5 });
    expect(args('take out 3 db of bass')).toEqual({ name: 'tuneSound', bass: -3 });
    expect(args('take away a bit of reverb')).toEqual({ name: 'tuneSound', less: ['reverb'], amount: 0.5 });
    expect(args('kill the reverb')).toEqual({ name: 'tuneSound', reverb: 0 });
  });
  it('more ways to ask, and "is" as Hindi', () => {
    for (const t of ["i'd like it to sound robotic", 'is gaane ko robot jaisa bana do']) expect(args(t), t).toEqual({ name: 'tuneSound', scene: ['robot'] });
    expect(args('it needs to sound haunted')).toEqual({ name: 'tuneSound', scene: ['haunted'] });
    for (const t of ['this needs a phaser', 'is par phaser effect laga do']) expect(args(t), t).toEqual({ name: 'tuneSound', add: ['phaser'] });
  });
  it('a complaint with a request in it, and questions about an effect, change nothing', async () => {
    for (const t of ['can you fix it, it sounds choppy', 'it sounds choppy when i turn it up', "i can't believe this sounds like a robot", 'is the phaser effect on?', 'is the tremolo off?', 'the vibrato on this is lovely', 'i love the phaser on this']) expect(args(t)?.name, t).not.toBe('tuneSound');
    const w = world();
    for (const t of ['is the phaser on?', 'how does the tremolo effect work?']) expect((await w.ask(t)).id, t).toBeUndefined();
    expect(w.get().graph).toBeUndefined();
    expect(args('this sounds dull, make it sound like a robot')).toMatchObject({ scene: ['robot'] });
  });
  it('requests that look like questions or remarks are requests', () => {
    expect(args('is song me bass badhao')).toEqual({ name: 'tuneSound', more: ['bass'] });
    for (const t of ['turn on the phaser', 'can you turn the phaser on?', 'is song me phaser effect laga do', 'kya aap isme phaser effect add kar sakte ho']) expect(args(t), t).toEqual({ name: 'tuneSound', add: ['phaser'] });
    for (const t of ['make it sounds like a robot', 'change it so it sounds like a robot', 'This sounds dull. Make it sound like a robot.', 'have it sound like a robot']) expect(args(t), t).toEqual({ name: 'tuneSound', scene: ['robot'] });
    for (const t of ['get it to sound spooky', 'change this to sound haunted']) expect(args(t), t).toEqual({ name: 'tuneSound', scene: ['haunted'] });
    expect([isQuestion('make it sound like someone who is drunk'), isQuestion('what is a phaser')]).toEqual([false, true]);
  });
});
