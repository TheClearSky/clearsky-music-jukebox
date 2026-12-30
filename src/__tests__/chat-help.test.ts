import { describe, expect, it } from 'vitest';
import { BENCH_CASES } from '@/chat/bench/cases';
import { COMMANDS, suggest, type SuggestSource } from '@/chat/commands';
import { helpAbout, helpFor, overview, TOPIC_IDS, type Guide } from '@/chat/help';
import { EFFECT_PRESETS } from '@/chat/effects';
import { parseCommand, quickParse, uiQuick } from '@/chat/quick';
import { FEEL_NAMES } from '@/chat/tune';
import { SCENE_NAMES } from '@/chat/wire';
import { EFFECTS } from '@/player/graph/effects';

/* 2026-12-30: "i want the chatbot without any model download to atleast be able to answer detailed questions about what i can
 * ask it to do and what options exist, like tell me all effect options. I also want an autocomplete command mode when i press /". */
const titles = (g: Guide | null) => g?.sections.map((s) => s.title) ?? null;
const rows = (g: Guide | null) => g?.sections.flatMap((s) => s.rows) ?? [];
const names = (g: Guide | null) => rows(g).map((r) => r.name.toLowerCase());

describe('the chat explains itself without a model', () => {
  it('"tell me all effect options": every preset, slider, feel, place and single effect', () => {
    for (const q of ['tell me all effect options', 'what effects are there?', 'which effects do you have', 'list all the effects', 'show me every effect', 'what are the effect options', 'how many effects are there', 'kaun kaun se effects hai']) {
      const g = helpFor(q), n = names(g);
      for (const p of EFFECT_PRESETS) expect(n, `${q}: ${p.name}`).toContain(p.name.toLowerCase());
      for (const f of FEEL_NAMES) expect(n, `${q}: ${f}`).toContain(f);
      for (const s of SCENE_NAMES) expect(n, `${q}: ${s}`).toContain(s);
      for (const e of Object.values(EFFECTS)) expect(n, `${q}: ${e.name}`).toContain(e.name.toLowerCase());
      for (const k of ['bass', 'reverb', 'width', 'low cut', 'auto pan']) expect(n).toContain(k);
    }
  });

  it('what can I ask', () => {
    for (const q of ['help', 'what can you do?', 'what all can you do', 'what can i ask you', 'what can I ask you to do?', 'what can i say', 'what do you do', 'tell me what you can do', 'kya kar sakte ho', 'tum kya kya kar sakte ho', 'how do i use this'])
      expect(titles(helpFor(q)), q).toEqual(titles(overview()));
  });

  it('one thing: what it does and how far it goes', () => {
    const say = (q: string) => rows(helpFor(q)).map((r) => `${r.name}: ${r.what}`).join('\n');
    expect(say('what does a phaser do?')).toMatch(/Phaser: [\s\S]*to \d/);
    expect(say('what is nightcore')).toMatch(/speed/i);
    expect(say('explain reverb')).toMatch(/0 to 100 %/);
    expect(say('what does low cut do')).toMatch(/Low cut/);
    expect(say('how do I use pitch')).toMatch(/semitones/);
    expect(say('what is catchy mode')).toMatch(/Queue card/);
    expect(say('how do i change the volume')).toMatch(/slider in the player/);
    expect(say('how do i shuffle')).toMatch(/Shuffle/);
    expect(say('what does underwater do')).toMatch(/Underwater/);
  });

  it('how to, and the lists', () => {
    const t = (q: string) => titles(helpFor(q));
    expect(t('how do I make a playlist')).toContain('Playlists');
    expect(t('how can i skip to the chorus?')).toContain('Move inside a song');
    expect(t('what moods are there')).toContain('Moods');
    expect(t('what moods can i play')).toContain('Moods');
    expect(t('list the commands')).toContain('Play');
    expect(t('what are the keyboard shortcuts')).toContain('Keys');
    expect(t('what presets are there')).toEqual(['Presets']);
    expect(t('how do i add a song to the queue')).toContain('The queue');
    expect(t('how to search for a song')).toContain('Find songs');
  });

  it('a request is not taken for a question', () => {
    const asks = BENCH_CASES.map((c) => (c as unknown as { say?: string; text?: string; input?: string }).say ?? (c as unknown as { text?: string }).text ?? (c as unknown as { input: string }).input);
    expect(asks.every((x) => typeof x === 'string')).toBe(true);
    expect(asks.filter((x) => helpFor(x))).toEqual([]);
    for (const x of ['show my playlists', 'what’s playing?', 'can you make it dreamy', 'could you play something sad', 'play all my songs', 'show me lyrics', 'show the queue', 'what is next', 'what’s in the queue', 'play what you want', 'make a playlist of sad songs', 'turn off all effects', 'remove all effects', 'reset the effects', 'which song is this', 'play sound of silence', 'show my saved filters', 'what playlists do i have', 'play all the small things', 'every breath you take', 'tell me about this artist', 'close all panels'])
      expect(titles(helpFor(x)), x).toBeNull();
  });

  it('every row that can be pressed is understood without a model', () => {
    const all = [overview(), ...TOPIC_IDS.map((id) => helpAbout(id)), ...Object.values(EFFECTS).map((e) => helpFor(`what does ${e.name} do`))];
    const bad: string[] = [];
    for (const g of all) {
      expect(g, String(all.indexOf(g))).not.toBeNull();
      for (const s of [...rows(g).map((r) => r.say), ...(g!.more ?? []).map((m) => m.say)]) {
        if (!s) continue;
        const c = s.startsWith('/') ? parseCommand(s) : null;
        const ok = c ? !!c.calls.length || !!c.own || (c.about !== undefined && !!helpAbout(c.about)) : !helpFor(s) && !!(uiQuick(s) ?? quickParse(s))?.calls.length;
        if (!ok) bad.push(s);
      }
    }
    expect([...new Set(bad)]).toEqual([]);
  });

  it('nothing is listed twice under a title', () => {
    for (const id of TOPIC_IDS) for (const s of helpAbout(id)!.sections) expect(new Set(s.rows.map((r) => r.name)).size, `${id} ${s.title}`).toBe(s.rows.length);
  });
});

const src: SuggestSource = { playlists: () => ['Gym', 'Road trip'], filters: () => ['late night'], songs: (q) => ('lagoon'.startsWith(q) ? [{ title: 'Lagoon', artist: 'Rowsy' }] : []), topics: () => [['effects', 'All effects'], ['moods', 'Moods']] };
const labels = (t: string) => suggest(t, src)?.items.map((x) => x.label) ?? null;
describe('the menu under a "/"', () => {
  it('lists every command, narrows by name, other name and meaning', () => {
    expect(suggest('/', src)!.items).toHaveLength(COMMANDS.length);
    expect(labels('/pl')!.slice(0, 2).map((x) => x.split(' ')[0])).toEqual(['/play', '/playlists']);
    expect(labels('/fx')![0]).toMatch(/^\/effect/);
    expect(labels('/lyrics')!.join()).toMatch(/\/show/);
    expect(suggest('hello', src)).toBeNull();
    expect(suggest('/zzz', src)).toBeNull();
  });
  it('then what can follow', () => {
    expect(labels('/effect ')).toEqual(expect.arrayContaining(['nightcore', 'dreamy', 'robot', 'add phaser', 'off']));
    expect(labels('/effect rob')![0]).toBe('robot');
    expect(labels('/show ly')).toEqual(['lyrics']);
    expect(labels('/show lyrics')).toBeNull();
    expect(labels('/play gy')).toContain('Gym');
    expect(labels('/play lag')).toContain('Lagoon by Rowsy');
    expect(labels('/seek ch')).toContain('chorus');
    expect(labels('/help mo')).toEqual(['moods']);
    expect(labels('/skip ')).toBeNull();
    // Any words may follow: Enter sends what was typed, not the first line.
    expect(suggest('/play gy', src)!.lead).toBe(false);
    expect(suggest('/effect dre', src)!.lead).toBe(true);
  });
  it('every command and every suggestion runs', () => {
    const bad: string[] = [];
    for (const c of COMMANDS) {
      for (const w of [c.cmd, ...(c.also ?? [])]) {
        const r = parseCommand(`/${w}${c.values === 'panel' ? ' lyrics' : c.needs ? ' 1:00' : ''}`);
        if (!r || (r.help && r.about === undefined)) bad.push(`/${w}`);
      }
      for (const x of suggest(`/${c.cmd} `, src)?.items ?? []) {
        const r = parseCommand(x.text);
        if (!r?.calls.length && r?.about === undefined) bad.push(x.text);
      }
    }
    expect(bad).toEqual([]);
  });
  it('/effect takes feels, places, effects and sliders too', () => {
    const one = (t: string) => parseCommand(t)!.calls[0];
    expect(one('/effect nightcore')).toEqual({ name: 'setEffect', args: { preset: 'nightcore' } });
    expect(one('/effect off')).toEqual({ name: 'setEffect', args: { on: false } });
    for (const x of ['less bass', 'dreamy', 'robot', 'add phaser', 'speed 90%']) expect(one(`/effect ${x}`).name, x).toBe('tuneSound');
  });
});
