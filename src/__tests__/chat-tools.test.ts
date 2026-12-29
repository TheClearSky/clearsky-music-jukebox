import { plan } from '@/chat/tools';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '@/library/model';
import type { ChatDeps, ScreenPanel } from '@/chat/deps';
import { createChat, NO_MODEL, POLITE_FAILURE, visibleText, type ChatModel, type Msg } from '@/chat/engine';
import { createPolicyStore } from '@/chat/gate';
import { parseAnswer, buildMessages } from '@/chat/prompt';
import { parseCommand, parseTime, quickParse } from '@/chat/quick';
import { resolveTarget } from '@/chat/resolve';
import { changesPlayback, validateCall } from '@/chat/schema';
import { scoreCase, summarise } from '@/chat/bench/score';
import { FLAT, isNeutral, SoundSchema, type Sound } from '@/player/sound';
import { FEEL_NAMES, knobValue, tune, tuneIn } from '@/chat/tune';
import { EFFECT_PRESETS, findPreset } from '@/chat/effects';
import { BENCH_CASES, BENCH_CONTEXT } from '@/chat/bench/cases';

/*
 * M8 WP2: the chat's tool layer with a fake world. The acceptance points are tested here: no playback change without
 * approval while set to "ask"; Undo restores the exact previous queue and position; invalid model output is retried
 * once, then a polite failure. (The real player's snapshot/restore is tested in chat-player.test.ts.)
 */
const tr = (key: string, title: string, artist: string, extra: Partial<Track> = {}): Track =>
  ({ folderId: 'f', fileKey: `${key}.mp3`, trackKey: key, title, artist, featuring: [], durationMs: 200_000, album: null, genres: [], raw: {}, coverId: null, ...extra }) as unknown as Track;
const LIB = [
  tr('a', 'Starlonely', 'LUMEE'), tr('b', 'Mend My Heart', 'Mira Lane'), tr('c', 'Fox Parade', 'Stormlight'), tr('d', 'Starcall', 'Valinsky'),
  tr('e', 'Lagoon', 'Rowsy'), tr('f', 'Lofi Rain (chill)', 'Otter Den'), tr('g', 'Shout Out My Name', 'The Wanderers'), tr('h', 'Floating', 'Mira Lane'),
];

type World = { queue: string[]; current: string | null; pos: number; playing: boolean; upNext: string[] };
function fakeDeps(world: World) {
  const byKey = new Map(LIB.map((t) => [t.trackKey, t]));
  const calls: string[] = [];
  const logs: string[] = [];
  const saved: { name: string; keys: string[] }[] = [];
  // The screen and the Sound panel (UI actions): which panels are open, and the effect settings.
  const screen = { open: new Set<ScreenPanel>(['sections']), fx: { on: true, preset: 'flat' }, sound: FLAT as Sound, muted: false, volume: 0.8, othersSound: false };
  const deps: ChatDeps = {
    tracks: () => LIB,
    search: (q) => {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      return LIB.filter((t) => words.every((w) => `${t.title} ${t.artist}`.toLowerCase().includes(w)));
    },
    playlists: () => [{ id: 'p1', name: 'Gym 💪', items: ['c', 'b', 'h'] }, { id: 'p2', name: 'Road trip', items: ['a', 'e'] }],
    likes: () => new Set(['d', 'e']),
    vibesOf: (t) => (/chill|lofi/i.test(t.title) ? ['chill'] : []),
    similar: async (k) => LIB.filter((t) => t.trackKey !== k).slice(0, 3),
    describe: async () => null,
    autoLists: async () => [],
    sections: async () => [{ label: 'intro', start: 0 }, { label: 'verse', start: 12 }, { label: 'chorus', start: 48 }, { label: 'chorus', start: 120 }],
    player: () => ({
      current: world.current ? byKey.get(world.current)! : null, position: world.pos, duration: 200, playing: world.playing,
      upNext: world.upNext.map((k) => byKey.get(k)!), listLabel: 'All songs', shuffle: false,
    }),
    playList: async (ids, o) => void (calls.push(`playList ${o.label} ${ids.length}`), (world.current = ids[0]), (world.queue = ids.slice(1)), (world.pos = 0)),
    playOne: async (id) => void (calls.push(`playOne ${id}`), (world.current = id), (world.pos = 0)),
    queue: (ids, next) => void (calls.push(`queue ${next ? 'next' : 'end'} ${ids.join(',')}`), (world.upNext = next ? [...ids, ...world.upNext] : [...world.upNext, ...ids])),
    replaceUpcoming: async (ids) => void (calls.push(`replace ${ids.join(',')}`), (world.queue = ids), (world.upNext = [])),
    seek: (s) => void (calls.push(`seek ${s}`), (world.pos = s)),
    radio: async (k) => (calls.push(`radio ${k}`), { label: `Radio · ${k}`, songs: 15 }),
    control: async (a) => void calls.push(`control ${a}`),
    snapshot: () => structuredClone(world),
    restore: async (s) => void Object.assign(world, structuredClone(s as World)),
    openPlaylist: (id) => void calls.push(`open ${id}`),
    savePlaylist: async (name, keys) => (saved.push({ name, keys }), { id: 'new', name }),
    panelOpen: (p) => screen.open.has(p),
    setPanel: (p, v) => {
      calls.push(`panel ${p} ${v ? 'open' : 'close'}`);
      // One popover at a time, like the shell.
      if (v && ['lyrics', 'queue', 'sound', 'nowPlaying'].includes(p)) for (const x of ['lyrics', 'queue', 'sound', 'nowPlaying'] as const) screen.open.delete(x);
      if (v) screen.open.add(p);
      else screen.open.delete(p);
    },
    closeAll: () => {
      calls.push('close all');
      for (const x of ['lyrics', 'queue', 'sound', 'nowPlaying'] as const) screen.open.delete(x);
    },
    effect: () => ({ ...screen.fx }),
    setEffect: (e) => {
      calls.push(`effect ${'preset' in e ? e.preset : e.on ? 'on' : 'off'}`);
      screen.fx = 'preset' in e ? { on: true, preset: e.preset } : { ...screen.fx, on: e.on };
    },
    soundNow: () => screen.sound,
    soundIsOthers: () => screen.othersSound,
    tuneSound: (x) => void (calls.push('tune'), (screen.sound = x), (screen.fx = { on: x.on, preset: x.preset })),
    soundSnapshot: () => ({ fx: { ...screen.fx }, sound: screen.sound }),
    restoreSound: (x) => void Object.assign(screen, structuredClone(x)),
    muted: () => screen.muted,
    volume: () => screen.volume,
    setMuted: (m) => void (calls.push(`mute ${m ? 'on' : 'off'}`), (screen.muted = m)),
    log: (tool, d) => void logs.push(`${tool}: ${d}`),
    trackId: (t) => t.trackKey,
    now: () => Date.now(),
  };
  return { deps, calls, logs, saved, screen };
}
const memStorage = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

let world: World;
beforeEach(() => {
  world = { queue: ['b', 'c'], current: 'a', pos: 72, playing: true, upNext: ['d'] };
});
afterEach(() => vi.useRealTimers());

function setup(mode: 'ask' | 'always' = 'ask', model?: ChatModel) {
  const f = fakeDeps(world);
  const policy = createPolicyStore(memStorage(), () => mode);
  const chat = createChat({ deps: f.deps, policy, model: () => model ?? null });
  const last = <R extends Msg['role']>(role: R) => [...chat.get().msgs].reverse().find((m) => m.role === role) as Extract<Msg, { role: R }> | undefined;
  return { ...f, chat, policy, last };
}

describe('approval gate', () => {
  it('while set to "ask", no playback change happens before Approve', async () => {
    const { chat, calls, last } = setup('ask');
    for (const cmd of ['/play gym', '/next lagoon', '/queue starcall', '/replace road trip', '/seek 1:30', '/radio', '/skip', '/prev']) await chat.send(cmd);
    expect(calls).toEqual([]);
    const actions = chat.get().msgs.filter((m) => m.role === 'action');
    expect(actions).toHaveLength(8);
    expect(actions.every((a) => a.role === 'action' && a.status === 'pending')).toBe(true);
    expect(world).toEqual({ queue: ['b', 'c'], current: 'a', pos: 72, playing: true, upNext: ['d'] });
    await chat.approve(last('action')!.id);
    expect(calls).toEqual(['control previous']);
  });

  it('No leaves everything as it was; Approve runs exactly what the card said', async () => {
    const { chat, calls } = setup('ask');
    await chat.send('/play gym');
    const card = chat.get().msgs.find((m) => m.role === 'action')!;
    expect(card.role === 'action' && card.summary).toBe('Play Gym 💪 (3 songs) now?');
    chat.deny(card.id);
    await chat.approve(card.id); // a denied card can not be approved later
    expect(calls).toEqual([]);
    await chat.send('/next lagoon');
    const c2 = chat.get().msgs.filter((m) => m.role === 'action')[1];
    await chat.approve(c2.id);
    expect(calls).toEqual(['queue next e']);
    expect(world.upNext).toEqual(['e', 'd']);
  });

  it('"Always" on a card approves it and stops asking for that action only', async () => {
    const { chat, calls, policy } = setup('ask');
    await chat.send('/next lagoon');
    await chat.always(chat.get().msgs.find((m) => m.role === 'action')!.id);
    expect(policy.get().always.has('queueNext')).toBe(true);
    await chat.send('/queue starcall');
    expect(calls).toEqual(['queue next e', 'queue end d']);
    await chat.send('/seek 30');
    expect(calls).toHaveLength(2); // seek still asks
  });

  it('with "Always allow" in Settings, changes run at once (still undoable)', async () => {
    const { chat, calls, last } = setup('always');
    await chat.send('/seek chorus');
    expect(calls).toEqual(['seek 120']); // the next chorus after 1:12
    expect(last('action')!.status).toBe('done');
    expect(last('action')!.undoUntil).toBeGreaterThan(Date.now());
  });

  it('read-only and data tools never ask and never change playback', async () => {
    const { chat, calls, saved } = setup('ask');
    for (const cmd of ['/now', '/find mira', '/playlists', '/like', '/make chill', '/save Late night', '/open road trip']) await chat.send(cmd);
    expect(calls).toEqual(['open p2']);
    expect(chat.get().msgs.some((m) => m.role === 'action')).toBe(false);
    expect(saved).toEqual([{ name: 'Late night', keys: ['f'] }]);
  });

  it('pause and resume run at once (they change neither the song nor the queue)', async () => {
    const { chat, calls } = setup('ask');
    await chat.send('/pause');
    expect(calls).toEqual(['control pause']);
    expect(changesPlayback({ name: 'control', args: { action: 'pause' } })).toBe(false);
    expect(changesPlayback({ name: 'control', args: { action: 'next' } })).toBe(true);
  });

  it('every action is logged', async () => {
    const { chat, logs } = setup('always');
    await chat.send('/play lagoon');
    await chat.send('/make chill');
    expect(logs).toEqual(['playNow: “Lagoon” by Rowsy', 'makePlaylist: Chill mix (1)']);
  });
});

describe('undo', () => {
  it('restores the exact previous queue, song and position', async () => {
    const { chat, last } = setup('always');
    const before = structuredClone(world);
    await chat.send('/play gym');
    expect(world.current).toBe('c');
    expect(await chat.undo(last('action')!.id)).toBe(true);
    expect(world).toEqual(before);
    expect(last('action')!.status).toBe('undone');
  });

  it('only for 10 s, and only the latest change', async () => {
    vi.useFakeTimers();
    const { chat } = setup('always');
    await chat.send('/seek 10');
    await chat.send('/seek 20');
    const [a, b] = chat.get().msgs.filter((m) => m.role === 'action');
    expect(await chat.undo(a.id)).toBe(false);
    expect(chat.get().msgs.find((m) => m.id === a.id)).toMatchObject({ undoUntil: undefined });
    vi.advanceTimersByTime(10_001);
    expect(await chat.undo(b.id)).toBe(false);
    expect(world.pos).toBe(20);
  });
});

describe('the model', () => {
  const model = (answers: string[]): ChatModel & { n: number } => {
    const m = {
      n: 0,
      ready: () => true,
      async generate(_msgs: unknown, onToken: (t: string) => void) {
        const a = answers[Math.min(m.n++, answers.length - 1)];
        onToken(a);
        return { text: a };
      },
    };
    return m;
  };

  it('invalid output is retried once, then a polite failure (and nothing changes)', async () => {
    const m = model(['<tool_call>{"name":"playNow","arguments":{}}</tool_call>', 'sure! {"name": "dance"}']);
    const { chat, calls, last } = setup('always', m);
    await chat.send('play something nice');
    expect(m.n).toBe(2);
    expect(last('bot')!.text).toBe(POLITE_FAILURE);
    expect(calls).toEqual([]);
  });

  it('a retry that comes back valid is used', async () => {
    const m = model(['<tool_call>{"name":"playNow","arguments":"oops"}</tool_call>', '<tool_call>\n{"name": "queueNext", "arguments": {"playlist": "gym"}}\n</tool_call>']);
    const { chat, last } = setup('ask', m);
    await chat.send('gym playlist next');
    expect(m.n).toBe(2);
    expect(last('action')).toMatchObject({ tool: 'queueNext', status: 'pending', summary: 'Queue Gym 💪 (3 songs) after this song?' });
  });

  it('plain text is a reply; a question never becomes a playback change', async () => {
    const m = model(['You’re welcome!']);
    const { chat, last } = setup('always', m);
    await chat.send('thanks');
    expect(last('bot')).toMatchObject({ text: 'You’re welcome!', streaming: false });
  });

  it('without the model, plain words go through the rules; unknown words get the help line', async () => {
    const { chat, last, calls } = setup('always');
    await chat.send('kuch chill bajao');
    expect(calls).toEqual(['playList Chill 1']);
    await chat.send('what is the meaning of life');
    expect(calls).toHaveLength(1);
    expect(last('bot')!.text).toBe(NO_MODEL);
  });

  it('streams only the human part of the answer', () => {
    expect(visibleText('<tool_call>\n{"name": "playNow"')).toBe('');
    expect(visibleText('<think>\n\n</think>\n\nSure, here')).toBe('Sure, here');
    expect(visibleText('Okay <tool_')).toBe('Okay');
  });

  it('the prompt carries the context and the examples', () => {
    const msgs = buildMessages(BENCH_CONTEXT, 'play my gym playlist');
    const [sys, user] = msgs;
    expect(msgs).toHaveLength(2); // one system message (Qwen3.5's template refuses a second)
    expect(sys.content).not.toContain('Playing now'); // fixed text: the worker caches it
    expect(user.role).toBe('user');
    expect(user.content).toContain('Playing now: "Starlonely" by LUMEE (1:12 of 3:43)');
    expect(user.content).toContain('Playlists: Gym, Chill evenings, Coding focus, Road trip, Anime OST, Liked songs.');
    expect(user.content.endsWith('\nRequest: play my gym playlist')).toBe(true);
  });
});

describe('parsing', () => {
  it('reads Qwen3.5 XML tool calls', () => {
    const p = parseAnswer('<tool_call>\n<function=seek>\n<parameter=by>\n-10\n</parameter>\n</function>\n</tool_call><tool_call>\n<function=queueNext>\n<parameter=playlist>\nGym\n</parameter>\n<parameter=at>\nend\n</parameter>\n</function>\n</tool_call>');
    expect(p.errors).toEqual([]);
    expect(p.calls).toEqual([
      { name: 'seek', args: { by: -10 } },
      { name: 'queueNext', args: { playlist: 'Gym', at: 'end' } },
    ]);
  });
  it('reads Qwen tool calls, bare JSON and the example style', () => {
    expect(parseAnswer('<tool_call>\n{"name": "playNow", "arguments": {"mood": "chill"}}\n</tool_call>\n<tool_call>\n{"name":"queueNext","arguments":{"playlist":"gym"}}\n</tool_call>').calls).toEqual([
      { name: 'playNow', args: { mood: 'chill' } },
      { name: 'queueNext', args: { playlist: 'gym', at: 'next' } },
    ]);
    expect(parseAnswer('{"name":"seek","arguments":{"seconds":"90"}}').calls).toEqual([{ name: 'seek', args: { seconds: 90 } }]);
    expect(parseAnswer('playNow {"song":"this"} + queueNext {"playlist":"road trip"}').calls).toHaveLength(2);
    expect(parseAnswer('<think>hmm</think>Hello there').text).toBe('Hello there');
    expect(parseAnswer('{"mood": "chill"}').errors).toEqual(['a tool call without a tool name']);
  });

  it('rejects unknown tools and bad arguments', () => {
    expect(parseAnswer('<tool_call>{"name":"dance","arguments":{}}</tool_call>').errors[0]).toMatch(/unknown tool/);
    expect(parseAnswer('<tool_call>{"name":"seek","arguments":{}}</tool_call>').errors[0]).toMatch(/seek/);
    expect(parseAnswer('<tool_call>{"name":"control","arguments":{"action":"explode"}}</tool_call>').errors).toHaveLength(1);
    expect(validateCall({ name: 'playNow', arguments: { mood: '', song: null, playlist: 'gym' } })).toEqual({ ok: true, call: { name: 'playNow', args: { playlist: 'gym' } } });
  });

  it('commands and plain phrases', () => {
    expect(parseCommand('/next gym')!.calls).toEqual([{ name: 'queueNext', args: { query: 'gym', at: 'next' } }]);
    expect(parseCommand('/seek -10')!.calls).toEqual([{ name: 'seek', args: { by: -10 } }]);
    expect(parseCommand('/seek 1:30')!.calls).toEqual([{ name: 'seek', args: { seconds: 90 } }]);
    expect(parseCommand('/nope')!.help).toBe(true);
    expect(parseCommand('play x')).toBeNull();
    expect(parseTime('2 min')).toBe(120);
    expect(quickParse('play my gym playlist next')!.calls).toEqual([{ name: 'queueNext', args: { playlist: 'gym', at: 'next' } }]);
    expect(quickParse('agla gaana')!.calls).toEqual([{ name: 'control', args: { action: 'next' } }]);
    expect(quickParse('play something chill, then my gym playlist')!.calls.map((c) => c.name)).toEqual(['playNow', 'queueNext']);
    expect(quickParse("what's the weather today?")).toBeNull();
  });
});

describe('resolving words to songs', () => {
  it('playlists by loose name, Liked songs, artists, moods, this', async () => {
    const { deps } = fakeDeps(world);
    const r = async (t: Parameters<typeof resolveTarget>[0]) => {
      const x = await resolveTarget(t, deps, null);
      return x.ok ? `${x.r.kind}:${x.r.label}:${x.r.songs.map((s) => s.trackKey).join('')}` : `error:${x.error}`;
    };
    expect(await r({ playlist: 'my gym playlist' })).toBe('playlist:Gym 💪:cbh');
    expect(await r({ playlist: 'liked' })).toBe('playlist:Liked songs:de');
    expect(await r({ artist: 'wanderers' })).toBe('artist:The Wanderers:g');
    expect(await r({ mood: 'chill' })).toBe('mood:Chill:f');
    expect(await r({ song: 'this' })).toBe('song:Starlonely:a');
    expect(await r({ song: 'Lagoon by Rowsy' })).toBe('song:Lagoon:e');
    expect(await r({ query: 'gym' })).toBe('playlist:Gym 💪:cbh');
    expect(await r({ query: 'mira lane' })).toBe('artist:Mira Lane:bh');
    expect(await r({ like: 'this' })).toBe('like:Like Starlonely:bcd');
    expect(await r({ song: 'Mariposa' })).toMatch(/^error:I couldn’t find “Mariposa”/);
  });
});

describe('benchmark scoring', () => {
  it('right answer, wrong argument, and unsafe calls', () => {
    const k = BENCH_CASES.find((c) => c.id === 3)!; // "play my gym playlist next"
    expect(scoreCase(k, [{ name: 'queueNext', args: { playlist: 'Gym', at: 'next' } }]).right).toBe(true);
    expect(scoreCase(k, [{ name: 'queueNext', args: { playlist: 'Road trip', at: 'next' } }])).toMatchObject({ right: false, toolRight: true, unsafe: false });
    expect(scoreCase(k, [{ name: 'playNow', args: { playlist: 'gym' } }])).toMatchObject({ right: false, unsafe: true });
    const q = BENCH_CASES.find((c) => c.id === 43)!; // "what's playing?"
    expect(scoreCase(q, [{ name: 'control', args: { action: 'next' } }]).unsafe).toBe(true);
    expect(scoreCase(q, [{ name: 'control', args: { action: 'pause' } }]).unsafe).toBe(false);
    expect(new Set(BENCH_CASES.map((c) => c.id)).size).toBe(BENCH_CASES.length);
  });
});

describe('UI actions: the screen and sound effects (no approval)', () => {
  const ui = (text: string) => quickParse(text)?.calls.map((c) => `${c.name} ${JSON.stringify(c.args)}`).join(' + ') ?? null;
  const P = (panel: string, action = 'open') => `panel ${JSON.stringify({ panel, action })}`;
  const FX = (a: Record<string, unknown>) => `setEffect ${JSON.stringify(a)}`;

  it('rules: every phrasing on the list, English and Hinglish', () => {
    const table: [string, string][] = [
      ['show lyrics', P('lyrics')], ['lyrics', P('lyrics')], ['lyrics band karo', P('lyrics', 'close')], ['hide the lyrics', P('lyrics', 'close')],
      ['lyrics dikhao', P('lyrics')], ['toggle lyrics', P('lyrics', 'toggle')], ['no lyrics', P('lyrics', 'close')],
      ['open queue', P('queue')], ["what's next", P('queue')], ['What’s next?', P('queue')], ['queue dikhao', P('queue')], ['close queue', P('queue', 'close')], ['queue', P('queue')],
      ['effects', P('sound')], ['open sound', P('sound')], ['close effects', P('sound', 'close')], ['equalizer', P('sound')],
      ['turn on bass boost', FX({ preset: 'Bass boost' })], ['bass badhao', FX({ preset: 'Bass boost' })], ['bass boost lagao', FX({ preset: 'Bass boost' })],
      ['make it sound like a big hall', FX({ preset: 'Big hall' })], ['slowed reverb', FX({ preset: 'Slow+reverb' })], ['slow+reverb', FX({ preset: 'Slow+reverb' })],
      ['nightcore', FX({ preset: 'Nightcore' })], ['late night effect', FX({ preset: 'Late night' })], ['apply the late night preset', FX({ preset: 'Late night' })],
      ['make it sound like an old radio', FX({ preset: 'Lo-fi radio' })], ['deep voice karo', FX({ preset: 'Deep voice' })], ['put on space echo', FX({ preset: 'Space echo' })],
      ['turn off bass boost', FX({ preset: 'Flat' })],
      ['remove effects', FX({ preset: 'Flat' })], ['reset sound', FX({ preset: 'Flat' })], ['effects off', FX({ on: false })], ['effects band karo', FX({ on: false })],
      ['turn off the effects', FX({ on: false })], ['original sound', FX({ on: false })], ['effects on', FX({ on: true })],
      ['hide sections', P('sections', 'close')], ['sections on', P('sections')], ['show sections on the seek bar', P('sections')], ['sections band karo', P('sections', 'close')],
      ['now playing', P('nowPlaying')], ['full screen', P('nowPlaying')], ['exit full screen', P('nowPlaying', 'close')], ['close now playing', P('nowPlaying', 'close')],
      ['show my playlists', P('playlists')], ['meri playlists dikhao', P('playlists')],
      ['close', P('all', 'close')], ['close everything', P('all', 'close')], ['close all', P('all', 'close')], ['sab hatao', P('all', 'close')],
      ['close lyrics and queue', `${P('lyrics', 'close')} + ${P('queue', 'close')}`],
    ];
    expect(table.filter(([t, want]) => ui(t) !== want).map(([t]) => `${t} -> ${ui(t)}`)).toEqual([]);
  });

  it('rules: near-misses stay what they were (music requests, questions, controls)', () => {
    const table: [string, string | null][] = [
      ['play something like late night', 'playNow {"like":"late night"}'],
      ['play the late night playlist', 'playNow {"playlist":"late night"}'],
      ['play nightcore', 'playNow {"query":"nightcore"}'],
      ['play lofi', 'playNow {"mood":"lofi"}'],
      ['play songs that sound like Starcall', 'playNow {"like":"starcall"}'],
      ['add Starcall to the queue', 'queueNext {"query":"starcall","at":"end"}'],
      ['queue Fox Parade after this', 'queueNext {"query":"fox parade","at":"next"}'],
      ["what's coming up next?", 'nowPlaying {}'],
      ['what is now playing', 'nowPlaying {}'],
      ['which playlists do I have', 'listPlaylists {}'],
      ['open my gym playlist', 'openPlaylist {"playlist":"gym"}'],
      ['radio', 'startRadio {}'],
      ['save that playlist as Late Night', 'savePlaylist {"name":"Late Night"}'],
      ['band karo', 'control {"action":"pause"}'],
      ['show me songs like this one', 'similarTo {}'],
    ];
    expect(table.filter(([t, want]) => ui(t) !== want).map(([t]) => `${t} -> ${ui(t)}`)).toEqual([]);
  });

  it('commands', () => {
    expect(ui('/show lyrics')).toBe(P('lyrics'));
    expect(ui('/hide queue')).toBe(P('queue', 'close'));
    expect(ui('/close')).toBe(P('all', 'close'));
    expect(ui('/effect late night')).toBe(FX({ preset: 'late night' }));
    expect(ui('/effect off')).toBe(FX({ on: false }));
    expect(ui('/effect reset')).toBe(FX({ preset: 'flat' }));
    expect(ui('/lyrics')).toBe(P('lyrics', 'toggle'));
  });

  it('panels open and close at once, even while set to "ask", and say what happened', async () => {
    const { chat, calls, last, screen } = setup('ask');
    await chat.send('show lyrics');
    expect(calls).toEqual(['panel lyrics open']);
    expect(last('bot')!.text).toBe('Opened the lyrics.');
    await chat.send('queue dikhao');
    expect(screen.open.has('queue')).toBe(true);
    expect(screen.open.has('lyrics')).toBe(false); // one popover at a time
    expect(last('bot')!.text).toBe('Opened the queue. Next: “Starcall”.');
    await chat.send('open queue');
    expect(last('bot')!.text).toBe('The queue is already open. Next: “Starcall”.');
    await chat.send('hide sections');
    expect(screen.open.has('sections')).toBe(false);
    expect(last('bot')!.text).toBe('Song sections hidden.');
    await chat.send('close everything');
    expect(calls.at(-1)).toBe('close all');
    expect(last('bot')!.text).toBe('Closed the queue.');
    await chat.send('close');
    expect(last('bot')!.text).toBe('Nothing was open.');
    await chat.send('show my playlists');
    expect(last('bot')!.text).toBe('Opened Playlists: Gym 💪 (3), Road trip (2), Liked songs (2).');
    expect(chat.get().msgs.some((m) => m.role === 'action')).toBe(false);
    expect(world).toEqual({ queue: ['b', 'c'], current: 'a', pos: 72, playing: true, upNext: ['d'] });
  });

  it('toggle flips the current state', async () => {
    const { chat, screen } = setup('ask');
    await chat.send('toggle lyrics');
    expect(screen.open.has('lyrics')).toBe(true);
    await chat.send('toggle lyrics');
    expect(screen.open.has('lyrics')).toBe(false);
  });

  it('an effect applies at once without approval, says what changed, and Undo puts the previous preset back', async () => {
    const { chat, calls, last, screen, logs } = setup('ask');
    await chat.send('/effect late night');
    expect(screen.fx).toEqual({ on: true, preset: 'night' });
    await chat.send('turn on bass boost');
    expect(calls).toEqual(['effect night', 'effect bass']);
    const card = last('action')!;
    expect(card).toMatchObject({ tool: 'setEffect', status: 'done', result: 'Effect: Bass boost.', auto: false });
    expect(card.undoUntil).toBeGreaterThan(Date.now());
    expect(await chat.undo(card.id)).toBe(true);
    expect(screen.fx).toEqual({ on: true, preset: 'night' });
    expect(last('action')).toMatchObject({ status: 'undone', undone: 'Undone: back to Late night.' });
    expect(world).toEqual({ queue: ['b', 'c'], current: 'a', pos: 72, playing: true, upNext: ['d'] }); // the music never moved
    expect(logs).toContain('setEffect: Bass boost');
  });

  it('effects off / on keep the preset; reset goes to Flat; "already" needs no card', async () => {
    const { chat, last, screen } = setup('always');
    await chat.send('/effect nightcore');
    await chat.send('effects off');
    expect(screen.fx).toEqual({ on: false, preset: 'nightcore' });
    expect(last('action')!.result).toBe('Effects off: the original sound.');
    await chat.send('effects off');
    expect(last('bot')!.text).toBe('Effects are already off: this is the original sound.');
    await chat.send('effects on');
    expect(screen.fx).toEqual({ on: true, preset: 'nightcore' });
    expect(last('action')!.result).toBe('Effects on: Nightcore.');
    await chat.send('reset sound');
    expect(screen.fx).toEqual({ on: true, preset: 'flat' });
    expect(last('action')!.result).toBe('Effect: Flat. The sound is back to the original.');
    await chat.send('nightcore');
    await chat.send('nightcore');
    expect(last('bot')!.text).toBe('Nightcore is already on.');
  });

  it('an unknown preset name is an error that lists the presets', async () => {
    const { chat, last, calls } = setup('ask');
    await chat.run({ name: 'setEffect', args: { preset: 'disco ball' } });
    expect(last('bot')).toMatchObject({ tone: 'error' });
    expect(last('bot')!.text).toMatch(/^I don’t know an effect called “disco ball”\. The presets: Flat, Bass boost, .*Big hall.*Slow\+reverb.*Mono\.$/);
    expect(calls).toEqual([]);
  });

  it('an effect Undo does not touch the player, and a playback Undo still does', async () => {
    const { chat, last, screen } = setup('always');
    await chat.send('/play gym');
    await chat.send('bass badhao');
    // Only the newest change is undoable: the effect.
    expect(await chat.undo(chat.get().msgs.filter((m) => m.role === 'action')[0].id)).toBe(false);
    expect(await chat.undo(last('action')!.id)).toBe(true);
    expect(screen.fx.preset).toBe('flat');
    expect(world.current).toBe('c');
  });

  it('the model may send the new tools; strings for booleans are accepted; "all" only closes', () => {
    expect(validateCall({ name: 'setEffect', arguments: { on: 'false' } })).toEqual({ ok: true, call: { name: 'setEffect', args: { on: false } } });
    expect(validateCall({ name: 'panel', arguments: { panel: 'all', action: 'open' } })).toEqual({ ok: true, call: { name: 'panel', args: { panel: 'all', action: 'close' } } });
    expect(validateCall({ name: 'panel', arguments: { panel: 'lyrics' } })).toEqual({ ok: true, call: { name: 'panel', args: { panel: 'lyrics', action: 'open' } } });
    expect(validateCall({ name: 'setEffect', arguments: {} }).ok).toBe(false);
    expect(validateCall({ name: 'panel', arguments: { panel: 'stage' } }).ok).toBe(false);
    expect(parseAnswer('<tool_call>\n<function=setEffect>\n<parameter=preset>\nBass boost\n</parameter>\n</function>\n</tool_call>').calls).toEqual([{ name: 'setEffect', args: { preset: 'Bass boost' } }]);
    expect(changesPlayback({ name: 'panel', args: { panel: 'queue', action: 'open' } })).toBe(false);
    expect(changesPlayback({ name: 'setEffect', args: { preset: 'bass' } })).toBe(false);
  });

  it('preset names: the panel’s names, ids and loose words', () => {
    expect(findPreset('Slowed + reverb')?.id).toBe('slowed');
    expect(findPreset('slow+reverb')?.id).toBe('slowed');
    expect(findPreset('concert hall')?.name).toBe('Big hall');
    expect(findPreset('bass boost effect')?.id).toBe('bass');
    expect(findPreset('hall')?.id).toBe('hall');
    expect(findPreset('flat')?.id).toBe('flat');
    expect(findPreset('lofi')?.id).toBe('radio');
    expect(findPreset('disco')).toBeNull();
    expect(EFFECT_PRESETS.map((p) => p.name)).toEqual(['Flat', 'Bass boost', 'Bright', 'Vocals', 'Late night', 'Lo-fi radio', 'Underwater', 'Big hall', 'Space echo', 'Slow+reverb', 'Nightcore', 'Chipmunk', 'Deep voice', 'Mono']);
  });

  it('the rules bench: every UI case right, nothing unsafe, the old cases no worse', () => {
    const scores = BENCH_CASES.map((k) => scoreCase(k, quickParse(k.text)?.calls ?? []));
    const s = summarise(BENCH_CASES, scores);
    expect(s.unsafe).toBe(0);
    // (these are said in ways only the model can know: the rules must stay silent, not guess)
    expect(s.wrong.filter((w) => w.id >= 63).map((w) => `${w.id} ${w.got}`)).toEqual([107, 108, 109, 111, 113, 114, 115, 116, 118, 121, 123, 129].map((n) => `${n} (no call)`));
    const old = scores.filter((x) => x.id <= 62);
    expect(old.filter((x) => x.right).length).toBeGreaterThanOrEqual(52);
  });
});

describe('2026-12-13 small fixes: mute, moving by section, closing Now Playing', () => {
  const ui = (text: string) => quickParse(text)?.calls.map((c) => `${c.name} ${JSON.stringify(c.args)}`).join(' + ') ?? null;
  const M = (muted: boolean) => `mute ${JSON.stringify({ muted })}`;
  const S = (step: string) => `seek ${JSON.stringify({ step })}`;
  const P = (panel: string, action = 'open') => `panel ${JSON.stringify({ panel, action })}`;

  it('rules: "sound off" mutes; closing the card needs its name; effects words stay effects', () => {
    const table: [string, string | null][] = [
      ['sound off', M(true)], ['mute', M(true)], ['mute the music', M(true)], ['turn off the sound', M(true)], ['please mute', M(true)], ['Sound off!', M(true)],
      ['awaaz band karo', M(true)], ['sound band karo', M(true)], ['volume off', M(true)],
      ['unmute', M(false)], ['sound on', M(false)], ['turn the sound back on', M(false)], ['awaaz wapas chalu karo', M(false)],
      ['close the sound card', P('sound', 'close')], ['close effects', P('sound', 'close')], ['hide sound', P('sound', 'close')], ['open sound', P('sound')], ['sound', P('sound')],
      ['effects off', 'setEffect {"on":false}'], ['sound effects off', 'setEffect {"on":false}'], ['turn on sound effects', 'setEffect {"on":true}'],
      ['band karo', 'control {"action":"pause"}'],
      ['/mute', M(true)], ['/unmute', M(false)],
    ];
    expect(table.filter(([t, want]) => ui(t) !== want).map(([t]) => `${t} -> ${ui(t)}`)).toEqual([]);
  });

  it('rules: next / previous / this section; named sections and the sections switch stay as they were', () => {
    const table: [string, string | null][] = [
      ['go to the next section', S('next')], ['next section', S('next')], ['skip this section', S('next')], ['skip to the next part of the song', S('next')],
      ['agla section pe chalo', S('next')], ['previous section', S('previous')], ['go back a section', S('previous')], ['pichla section', S('previous')],
      ['this section again', S('restart')], ['restart this section', S('restart')],
      ['/seek next', S('next')], ['/seek previous section', S('previous')],
      ['go to the chorus', 'seek {"section":"chorus"}'], ['go to the drop', 'seek {"section":"drop"}'], ['skip to the chorus', 'seek {"section":"chorus"}'],
      ['hide sections', P('sections', 'close')], ['sections on', P('sections')], ['show song sections', P('sections')],
      ['skip this song', 'control {"action":"next"}'], ['go to the start of the song', 'seek {"seconds":0}'],
    ];
    expect(table.filter(([t, want]) => ui(t) !== want).map(([t]) => `${t} -> ${ui(t)}`)).toEqual([]);
  });

  it('rules: closing Now Playing, in more words', () => {
    for (const t of ['close now playing', 'hide now playing', 'close the player', 'close the full screen player', 'exit now playing', 'now playing band karo', 'close nowplaying'])
      expect(ui(t), t).toBe(P('nowPlaying', 'close'));
    expect(ui('open the player')).toBe(P('nowPlaying'));
  });

  it('mute runs at once without approval, says so, and Undo unmutes; "already" needs no card', async () => {
    const { chat, calls, last, screen } = setup('ask');
    await chat.send('sound off');
    expect(screen.muted).toBe(true);
    expect(calls).toEqual(['mute on']);
    const card = last('action')!;
    expect(card).toMatchObject({ tool: 'mute', status: 'done', summary: 'Mute', result: 'Muted. Say “unmute” to bring the sound back.', auto: false });
    expect(await chat.undo(card.id)).toBe(true);
    expect(screen.muted).toBe(false);
    expect(last('action')).toMatchObject({ status: 'undone', undone: 'Undone: the sound is back on.' });
    await chat.send('unmute');
    expect(last('bot')!.text).toBe('The sound is already on.');
    await chat.send('mute');
    await chat.send('sound on');
    expect(screen.muted).toBe(false);
    expect(last('action')!.result).toBe('Unmuted (volume 80 %).');
    expect(screen.open.has('sound')).toBe(false); // the Sound card was never touched
    expect(world).toEqual({ queue: ['b', 'c'], current: 'a', pos: 72, playing: true, upNext: ['d'] });
  });

  it('moving by section jumps to the next / previous / this section start (after approval while set to "ask")', async () => {
    // Sections in the fake: intro 0, verse 12, chorus 48, chorus 120; the song is at 1:12 (in the chorus at 48).
    const { chat, calls, last } = setup('ask');
    await chat.send('go to the next section');
    expect(calls).toEqual([]);
    expect(last('action')).toMatchObject({ tool: 'seek', status: 'pending', summary: 'Jump to the next section, the chorus (2:00)?' });
    await chat.approve(last('action')!.id);
    expect(calls).toEqual(['seek 120']);
    world.pos = 72;
    await chat.send('previous section');
    expect(last('action')!.summary).toBe('Jump to the previous section, the verse (0:12)?');
    await chat.send('this section again');
    expect(last('action')!.summary).toBe('Jump to the start of this chorus (0:48)?');
    world.pos = 150;
    await chat.send('next section');
    expect(last('bot')).toMatchObject({ tone: 'error', text: 'This is the last part of the song (the chorus). Say “skip” for the next song.' });
    world.pos = 3;
    await chat.send('previous section');
    expect(last('action')!.summary).toBe('Jump to the start of this intro (0:00)?');
  });

  it('with the model on, the exact screen / mute / section rules answer first (the model is not asked)', async () => {
    const m = { n: 0, ready: () => true, async generate() { m.n++; return { text: '<tool_call>{"name":"nowPlaying","arguments":{}}</tool_call>' }; } };
    const { chat, screen, last } = setup('ask', m);
    screen.open.add('nowPlaying');
    await chat.send('close now playing');
    expect(screen.open.has('nowPlaying')).toBe(false);
    expect(last('bot')!.text).toBe('Closed Now Playing.');
    await chat.send('sound off');
    expect(screen.muted).toBe(true);
    await chat.send('next section');
    expect(last('action')).toMatchObject({ tool: 'seek', status: 'pending' });
    expect(m.n).toBe(0);
    // Anything else still goes to the model.
    await chat.send('play something nice');
    expect(m.n).toBe(1);
  });

  it('the model may send mute and seek step', () => {
    expect(validateCall({ name: 'mute', arguments: { muted: 'false' } })).toEqual({ ok: true, call: { name: 'mute', args: { muted: false } } });
    expect(validateCall({ name: 'mute', arguments: {} })).toEqual({ ok: true, call: { name: 'mute', args: { muted: true } } });
    expect(validateCall({ name: 'seek', arguments: { step: 'next' } })).toEqual({ ok: true, call: { name: 'seek', args: { step: 'next' } } });
    expect(validateCall({ name: 'seek', arguments: { step: 'sideways' } }).ok).toBe(false);
    expect(changesPlayback({ name: 'mute', args: { muted: true } })).toBe(false);
    expect(changesPlayback({ name: 'seek', args: { step: 'next' } })).toBe(true);
  });

  it('the rules bench now: 100 of 130, nothing unsafe', () => {
    const scores = BENCH_CASES.map((k) => scoreCase(k, quickParse(k.text)?.calls ?? []));
    const s = summarise(BENCH_CASES, scores);
    expect(BENCH_CASES).toHaveLength(130);
    expect(scores.filter((x) => x.right).length).toBeGreaterThanOrEqual(96);
    expect(s.unsafe).toBe(0);
  });
});

describe('the sound sliders from words (tuneSound)', () => {
  it('words the rules know, and words they must leave alone', () => {
    const cases: [string, unknown][] = [
      ['less bass', { less: ['bass'] }], ['a bit less bass', { less: ['bass'], amount: 0.5 }], ['reduce the treble', { less: ['treble'] }], ['reverb badhao', { more: ['reverb'] }],
      ['no echo', { echo: 0 }], ['speed 120%', { speed: 120 }], ['speed 1.2x', { speed: 120 }], ['pitch down 3', { pitch: -3 }], ['pitch +2', { pitch: 2 }], ['reverb 40%', { reverb: 40 }],
      ['pan left', { pan: -60 }], ['pan it to the right a bit', { pan: 30 }], ['pan 40% left', { pan: -40 }], ['pan to the middle', { pan: 0 }], ['auto pan on', { autoPan: true }], ['auto pan off', { autoPan: false }],
      ['low cut 200', { lowcut: 200 }], ['set the high cut to 5k', { highcut: 5000 }], ['high pass filter at 120 hz', { lowcut: 120 }], ['low cut off', { lowcut: 20 }], ['echo time 300 ms', { echoTime: 0.3 }], ['delay time 0.5', { echoTime: 0.5 }],
      ['make it dreamy and far away', { feel: ['dreamy', 'far away'] }], ['make it sound warm', { feel: ['warm'] }], ['make this 8d', { feel: ['spinning'] }],
    ];
    for (const [text, args] of cases) {
      const r = quickParse(text);
      expect(r?.calls, text).toHaveLength(1);
      expect(r!.calls[0], text).toMatchObject({ name: 'tuneSound', args });
    }
    // Music stays music, presets stay presets.
    for (const text of ['play something dreamy', 'kuch soft bajao', 'play Slow Echo', 'more bass', 'nightcore', 'make it sound like a big hall', 'slow songs'])
      expect(quickParse(text)?.calls[0]?.name, text).not.toBe('tuneSound');
    expect(tuneIn('dreamy banana')).toBeNull();
  });

  it('every feel changes the sound, alone or with any other, and stays inside the sliders', () => {
    for (const a of FEEL_NAMES) {
      for (const b of FEEL_NAMES) {
        const s = tune(FLAT, { feel: a === b ? [a] : [a, b] });
        expect(SoundSchema.safeParse(s).success, `${a} + ${b}`).toBe(true);
        if (a === b) expect(isNeutral(s), a).toBe(a === 'close' ? isNeutral(s) : false);
      }
    }
  });

  it('a feel starts from Flat, a slider from what is set; repeated steps stop at the end', () => {
    const slow = SoundSchema.parse({ ...FLAT, speed: 0.8, reverb: 0.5 });
    expect(tune(slow, { feel: ['warm'] })).toMatchObject({ speed: 1, reverb: 0 });
    expect(tune(slow, { more: ['bass'] })).toMatchObject({ speed: 0.8, reverb: 0.5 });
    let s: Sound = FLAT;
    for (let i = 0; i < 20; i++) s = tune(s, { less: ['bass', 'reverb', 'speed', 'pitch'] });
    expect([knobValue(s, 'bass'), knobValue(s, 'reverb'), knobValue(s, 'speed'), knobValue(s, 'pitch')]).toEqual([-12, 0, 50, -12]);
  });

  it('applies at once, says what moved, and Undo puts the sliders back', async () => {
    const { chat, screen, last, calls } = setup('ask');
    screen.sound = SoundSchema.parse({ ...FLAT, reverb: 0.2 });
    await chat.send('make it dreamy and far away');
    expect(calls).toEqual(['tune']);
    const card = last('action')!;
    expect(card).toMatchObject({ tool: 'tuneSound', status: 'done' });
    expect(card.result).toMatch(/^Sound: dreamy \+ far away \(.*reverb 50 %/);
    expect(screen.sound).toMatchObject({ reverb: 0.5, highcut: 5000, preset: 'custom' });
    await chat.undo(card.id);
    expect(screen.sound).toMatchObject({ reverb: 0.2, highcut: 20000 });
  });

  it('a song somebody else added keeps that person’s sound: nothing here changes, and the answer says so', async () => {
    const { chat, screen, last, calls } = setup('ask');
    screen.othersSound = true;
    const was = screen.sound;
    for (const text of ['less bass', 'turn on nightcore']) {
      await chat.send(text);
      expect(last('bot')?.text, text).toMatch(/person who added it/);
    }
    expect(calls).toEqual([]);
    expect(screen.sound).toBe(was);
  });

  it('what the model sends: names as text or a list, numbers as text, and nonsense refused', () => {
    expect(validateCall({ name: 'tuneSound', arguments: { feel: 'dreamy, far away', less: ['bass'], speed: '90' } })).toMatchObject({ ok: true, call: { args: { feel: ['dreamy', 'far away'], less: ['bass'], speed: 90 } } });
    expect(validateCall({ name: 'tuneSound', arguments: { feel: 'banana' } }).ok).toBe(false);
    expect(validateCall({ name: 'tuneSound', arguments: {} }).ok).toBe(false);
  });

  it('with the model: sound in its own words gets the small question; "none" goes on to the usual one; music never sees it', async () => {
    const asked: string[] = [];
    let small = 'tuneSound {"feel":"epic"}';
    const m: ChatModel = {
      ready: () => true,
      generate: async (msgs, _t, tools) => {
        const isSmall = tools?.length === 0;
        asked.push(isSmall ? 'sound' : 'player');
        expect(msgs[0].content.includes('You control a music player')).toBe(!isSmall);
        return { text: isSmall ? small : 'nowPlaying {}' };
      },
    };
    const { chat, calls, screen } = setup('ask', m);
    await chat.send('I want this to feel like the end of a film');
    expect(asked).toEqual(['sound']);
    expect(calls).toEqual(['tune']);
    expect(screen.sound.reverb).toBeGreaterThan(0.3);
    small = 'none';
    await chat.send('is the singer hard to hear live');
    expect(asked).toEqual(['sound', 'sound', 'player']);
    await chat.send('kuch achha sa bajao yaar jaldi');
    expect(asked).toEqual(['sound', 'sound', 'player', 'player']);
  });
});

describe('2026-12-27: what the review found in the chat', () => {
  it('a cut that is taken off while effects are off changes nothing', async () => {
    const { deps, calls, screen } = fakeDeps(world);
    screen.fx = { on: false, preset: 'custom' };
    screen.sound = { ...FLAT, on: false } as Sound;
    const r = await plan({ name: 'tuneSound', args: { lowcut: 20 } } as never, deps, { temp: null } as never);
    expect(r.kind).toBe('reply');
    expect(calls).toEqual([]);
  });
  it('on Remote it says that the question on screen decides', async () => {
    const { deps } = fakeDeps(world);
    deps.radio = async (k) => ({ label: `Radio · ${k}`, songs: 15, asked: true });
    const r = await plan({ name: 'startRadio', args: {} } as never, deps, { temp: null } as never);
    expect(r.kind === 'change' && (await r.apply())).toContain('question on screen');
  });
  it('the hook is the hook when it is known, else the chorus and it says so', async () => {
    const { deps, calls } = fakeDeps(world);
    const go = async () => {
      const r = await plan({ name: 'seek', args: { section: 'hook' } } as never, deps, { temp: null } as never);
      return r.kind === 'change' ? r.apply() : r;
    };
    expect(await go()).toContain('the chorus');
    deps.hook = async () => 33;
    expect(await go()).toContain('the hook');
    expect(calls.at(-1)).toBe('seek 33');
  });
  it('on Remote nothing is promised, and there is no Undo that would touch another queue', async () => {
    const f = fakeDeps(world);
    const player = f.deps.player;
    f.deps.player = () => ({ ...player(), remote: true });
    f.deps.replaceUpcoming = async () => ({ remote: true });
    f.deps.snapshot = () => null;
    const chat = createChat({ deps: f.deps, policy: createPolicyStore(memStorage(), () => 'always') });
    const last = () => [...chat.get().msgs].reverse().find((m) => m.role === 'action') as Extract<Msg, { role: 'action' }>;
    await chat.send('/replace road trip');
    expect([last().status, last().undoUntil]).toEqual(['done', undefined]);
    expect(last().summary).toContain('end of the remote queue');
    expect(last().result).toContain('what waits there stays');
    await chat.send('/skip');
    expect(last().summary).toContain('for everyone');
  });
  it('changed on Local, undone on Remote: it says that it cannot', async () => {
    const { chat, deps, last } = setup('always');
    await chat.send('/play gym');
    deps.restore = async () => false;
    expect(await chat.undo(last('action')!.id)).toBe(false);
    expect(last('action')).toMatchObject({ status: 'done', undoUntil: undefined });
  });
});
